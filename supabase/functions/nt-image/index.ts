import { createClient } from 'npm:@supabase/supabase-js@2.90.0'
import { env, json, planCreditUsd, preflight, supabaseKeys } from '../_shared/util.ts'

const ALLOWED_ASPECTS = new Set(['auto', '1:1', '3:4', '2:3', '3:2', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'])
const MAX_PROMPT_CHARS = 8_000
const MAX_REFS = 5
const MAX_REF_BYTES = 25 * 1024 * 1024
const MAX_REFS_TOTAL_BYTES = 40 * 1024 * 1024
const MAX_COUNT = 4
const IMAGE_MINUTE_LIMIT = 6
const OWNER_DAILY_CAP = 5_000
const STORAGE_BUCKET = 'generated'
const STORAGE_TTL_SECONDS = 60 * 60 * 24 * 7

interface ImageSettings {
  apiKey: string
  model: string
  baseUrl: string
  imageCostUsd: number
  markup: number
  ownerDailyCap: number
}

function imageSettings(): ImageSettings | null {
  const apiKey = env('IMAGE_API_KEY')
  const upstreamBase = env('IMAGE_BASE_URL', 'https://generativelanguage.googleapis.com/v1beta')
  const model = env('IMAGE_MODEL', 'gemini-2.5-flash-image')
  const costRaw = env('IMAGE_COST_USD_MEASURED')
  const markupRaw = env('IMAGE_MARKUP')
  const capRaw = env('IMAGE_OWNER_DAILY_CAP')
  if (!apiKey || !model || !costRaw) return null
  const imageCostUsd = Number(costRaw)
  const markup = markupRaw ? Number(markupRaw) : 2.5
  const ownerDailyCap = capRaw ? Number(capRaw) : OWNER_DAILY_CAP
  if (!Number.isFinite(imageCostUsd) || imageCostUsd <= 0) return null
  if (!Number.isFinite(markup) || markup <= 0) return null
  if (!Number.isSafeInteger(ownerDailyCap) || ownerDailyCap < 0) return null
  return {
    apiKey,
    model,
    baseUrl: upstreamBase.replace(/\/+$/, ''),
    imageCostUsd,
    markup,
    ownerDailyCap
  }
}

function creditsPerImage(s: ImageSettings, plans: unknown): number | null {
  const creditUsd = planCreditUsd(plans)
  if (creditUsd === null) return null
  return Math.max(1, Math.ceil((s.imageCostUsd * s.markup) / creditUsd))
}

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function bytesOf(base64: string): number {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, '')
  if (!clean) return 0
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((clean.length * 3) / 4) - pad)
}

function extFor(mime: string): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/gif') return 'gif'
  return 'png'
}

async function providerGenerate(s: ImageSettings, prompt: string, aspectRatio: string, refs: Array<{ data: string; mimeType: string }>): Promise<{ data: string; mimeType: string }> {
  const parts: Array<Record<string, unknown>> = [{ text: prompt }]
  for (const r of refs) parts.push({ inlineData: { mimeType: r.mimeType, data: r.data } })
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
  }
  if (aspectRatio !== 'auto') body.generationConfig = { ...(body.generationConfig as Record<string, unknown>), imageConfig: { aspectRatio } }
  const key = encodeURIComponent(s.apiKey)
  const res = await fetch(`${s.baseUrl}/models/${encodeURIComponent(s.model)}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000)
  })
  if (!res.ok) throw new Error(`provider_${res.status}`)
  const data = obj(await res.json().catch(() => null))
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const first = obj(candidates[0])
  const content = obj(first.content)
  const cparts = Array.isArray(content.parts) ? content.parts : []
  for (const p of cparts) {
    const part = obj(p)
    const inline = obj(part.inlineData ?? part.inline_data)
    const b64 = str(inline.data)
    if (b64) return { data: b64, mimeType: str(inline.mimeType ?? inline.mime_type) || 'image/png' }
  }
  throw new Error('provider_no_image')
}

Deno.serve(async (req: Request): Promise<Response> => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const supabaseUrl = env('SUPABASE_URL')
  const { publishable, secret } = supabaseKeys()
  const settings = imageSettings()
  if (!supabaseUrl || !publishable || !secret || !settings) return json({ error: 'server_not_configured' }, 500)

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return json({ error: 'unauthorized' }, 401)

  const admin = createClient(supabaseUrl, secret, { auth: { persistSession: false } })
  const userClient = createClient(supabaseUrl, publishable, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  })
  const { data: userData, error: userError } = await userClient.auth.getUser(token)
  const user = userData?.user
  if (userError || !user) return json({ error: 'unauthorized' }, 401)
  if (!user.email_confirmed_at) return json({ error: 'email_not_verified' }, 403)
  if ((user as { is_anonymous?: boolean }).is_anonymous) return json({ error: 'anonymous_not_allowed' }, 403)

  const rawBody = await req.text().catch(() => '')
  if (rawBody.length > 60_000_000) return json({ error: 'context_too_large' }, 413)
  let body: Record<string, unknown> | null = null
  try { body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null } catch { body = null }
  if (!body || typeof body.action !== 'string') return json({ error: 'bad_request', message: 'action required' }, 400)

  if (body.action === 'quote') {
    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('credits, reserved, lifetime_access, plans(credit_usd)')
      .eq('user_id', user.id)
      .maybeSingle()
    if (profileError) return json({ error: 'usage_service_error' }, 503)
    if (!profile) return json({ error: 'no_profile' }, 403)
    const price = creditsPerImage(settings, profile.plans)
    if (price === null) return json({ error: 'usage_service_error' }, 503)
    const available = Number(profile.credits) - Number(profile.reserved)
    return json({ credits_per_image: price, available, affordable: profile.lifetime_access === true || available >= price })
  }

  if (body.action !== 'generate') return json({ error: 'bad_request', message: 'unknown action' }, 400)

  const prompt = str(body.prompt).trim()
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) return json({ error: 'bad_request', message: 'prompt required' }, 400)
  const aspectRatioRaw = str(body.aspect_ratio ?? '16:9').trim()
  const aspectRatio = ALLOWED_ASPECTS.has(aspectRatioRaw) ? aspectRatioRaw : '16:9'
  const countRaw = Number(body.count ?? 1)
  const count = 1
  const refsRaw = Array.isArray(body.references) ? body.references : []
  if (refsRaw.length > MAX_REFS) return json({ error: 'bad_request', message: 'too many references' }, 400)
  const refs: Array<{ data: string; mimeType: string }> = []
  let totalBytes = 0
  for (const r of refsRaw) {
    const item = obj(r)
    const data = str(item.data_base64)
    const mimeType = str(item.mime_type) || 'image/png'
    if (!data || !/^image\/(png|jpeg|webp|gif)$/.test(mimeType)) return json({ error: 'bad_request', message: 'invalid reference' }, 400)
    const size = bytesOf(data)
    if (size > MAX_REF_BYTES) return json({ error: 'reference_too_large' }, 413)
    totalBytes += size
    if (totalBytes > MAX_REFS_TOTAL_BYTES) return json({ error: 'reference_too_large' }, 413)
    refs.push({ data, mimeType })
  }

  const requestId = str(body.request_id).trim()
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) return json({ error: 'bad_request', message: 'request_id required' }, 400)

  const { data: existing } = await admin
    .from('usage_events')
    .select('status, credits_charged')
    .eq('request_id', requestId)
    .maybeSingle()
  if (existing) {
    if (existing.status === 'settled') return json({ error: 'already_charged', charged: existing.credits_charged }, 409)
    if (existing.status === 'reserved') return json({ error: 'generation_in_progress' }, 409)
  }

  if (settings.ownerDailyCap > 0) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count: ownerCount } = await admin
      .from('usage_events')
      .select('id', { count: 'exact', head: true })
      .like('model', 'image:%')
      .gte('created_at', since)
    if (typeof ownerCount === 'number' && ownerCount >= settings.ownerDailyCap) {
      return json({ error: 'owner_capacity_reached', message: 'Image generation is busy right now. Try again later.' }, 429)
    }
  }

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('lifetime_access, plans(credit_usd)')
    .eq('user_id', user.id)
    .maybeSingle()
  if (profileError) return json({ error: 'usage_service_error' }, 503)
  if (!profile) return json({ error: 'no_profile' }, 403)
  const price = creditsPerImage(settings, profile.plans)
  if (price === null) return json({ error: 'usage_service_error' }, 503)
  const lifetime = profile.lifetime_access === true
  const totalPrice = lifetime ? 0 : price * count

  const { data: reservation, error: reserveError } = await admin.rpc('claim_reservation', {
    p_user: user.id,
    p_request_id: requestId,
    p_model: `image:${settings.model}`,
    p_amount: totalPrice,
    p_apply_daily: false,
    p_minute_limit: IMAGE_MINUTE_LIMIT * count,
    p_daily_limit: 0
  })
  if (reserveError) return json({ error: 'credit_service_error' }, 500)
  if (!reservation?.ok) {
    if (reservation?.error === 'rate_limited') return json({ error: 'rate_limited' }, 429, { 'x-nt-request-id': requestId })
    return json(
      {
        error: reservation?.error === 'insufficient_credits' ? 'insufficient_credits' : (reservation?.error ?? 'reservation_failed'),
        available: reservation?.available ?? 0,
        required: reservation?.required ?? totalPrice,
        message: 'Top up your credits to continue'
      },
      402,
      { 'x-nt-request-id': requestId }
    )
  }

  const images: Array<{ data_base64: string; mime_type: string; file_name: string; url: string | null }> = []
  try {
    for (let i = 0; i < count; i++) {
      const out = await providerGenerate(settings, prompt, aspectRatio, refs)
      const fileName = `${requestId}-${i}.${extFor(out.mimeType)}`
      let url: string | null = null
      try {
        const bytes = Uint8Array.from(atob(out.data.replace(/\s/g, '')), (c) => c.charCodeAt(0))
        const up = await admin.storage.from(STORAGE_BUCKET).upload(`${user.id}/${fileName}`, bytes, { contentType: out.mimeType, upsert: true })
        if (!up.error) {
          const signed = await admin.storage.from(STORAGE_BUCKET).createSignedUrl(`${user.id}/${fileName}`, STORAGE_TTL_SECONDS)
          url = signed.data?.signedUrl ?? null
        }
      } catch (e) {
        console.error('NT Studio image storage failed:', (e as Error).message)
      }
      images.push({ data_base64: out.data, mime_type: out.mimeType, file_name: fileName, url })
    }
  } catch (e) {
    const { error } = await admin.rpc('release_credits', { p_request_id: requestId })
    if (error) console.error('NT Studio image release failed')
    return json({ error: 'generation_failed', message: (e as Error).message }, 502, { 'x-nt-request-id': requestId })
  }

  const { data: settled } = await admin.rpc('settle_credits', {
    p_request_id: requestId,
    p_input_tokens: 0,
    p_output_tokens: 0,
    p_credits: totalPrice,
    p_model: `image:${settings.model}`
  })
  if (!settled?.ok) {
    const { error } = await admin.rpc('release_credits', { p_request_id: requestId })
    if (error) console.error('NT Studio image release after settle failure')
    return json({ error: 'credit_settlement_failed' }, 503, { 'x-nt-request-id': requestId })
  }

  return json({
    ok: true,
    request_id: requestId,
    model_label: 'Pilot Image',
    credits_charged: totalPrice,
    balance: settled.balance ?? null,
    images,
    prompt,
    aspect_ratio: aspectRatio
  }, 200, { 'x-nt-request-id': requestId })
})
