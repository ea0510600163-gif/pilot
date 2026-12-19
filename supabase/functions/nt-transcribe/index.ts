import { createClient } from 'npm:@supabase/supabase-js@2.90.0'
import { env, json, preflight, supabaseKeys, planCreditUsd } from '../_shared/util.ts'
import {
  billedMs,
  opusDurationMs,
  transcribeDailyMs,
  transcribeMaxBytes,
  transcribeMaxMs,
  transcribeMinuteLimit,
  transcribePriceBasisPoints,
  transcribeTariff,
  transcribeToleranceMs
} from '../_shared/transcribe.ts'

const bytes = new TextEncoder()
async function hash(value: Uint8Array<ArrayBuffer> | string) {
  const buf = await crypto.subtle.digest('SHA-256', typeof value === 'string' ? bytes.encode(value) : value)
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

let planCheck: { at: number; error: string | null } = { at: 0, error: null }
async function providerPlan(key: string): Promise<string | null> {
  if (Date.now() - planCheck.at < 300000) return planCheck.error
  const res = await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) return 'provider_subscription_' + res.status
  const sub = await res.json()
  const error = sub.tier === 'free' || sub.status !== 'active' ? 'paid_plan_required' : sub.can_extend_character_limit ? 'provider_overage_enabled' : null
  planCheck = { at: Date.now(), error }
  return error
}

Deno.serve(async (req) => {
  const options = preflight(req)
  if (options) return options
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const key = env('PILOT_VOICE_KEY')
  const tariff = transcribeTariff((name) => Deno.env.get(name))
  if (!key || !tariff) return json({ error: 'transcribe_unconfigured' }, 503)
  const { secret } = supabaseKeys()
  const admin = createClient(env('SUPABASE_URL'), secret, { auth: { persistSession: false } })
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'unauthorized' }, 401)
  const {
    data: { user },
    error
  } = await admin.auth.getUser(token)
  if (error || !user) return json({ error: 'unauthorized' }, 401)
  if (Number(req.headers.get('content-length') ?? 0) > transcribeMaxBytes + 65536) return json({ error: 'too_large' }, 413)
  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  const requestId = form?.get('request_id')
  const language = form?.get('language')
  if (!(file instanceof File) || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) return json({ error: 'invalid_input' }, 400)
  if (file.size <= 0 || file.size > transcribeMaxBytes) return json({ error: 'too_large' }, 413)
  const audio = new Uint8Array(await file.arrayBuffer())
  const measured = opusDurationMs(audio)
  if (!measured) return json({ error: 'unsupported_audio' }, 415)
  if (measured > transcribeMaxMs) return json({ error: 'too_long', limit_ms: transcribeMaxMs }, 413)
  const planError = await providerPlan(key)
  if (planError) return json({ error: planError }, 503)
  const { data: profile, error: pe } = await admin.from('profiles').select('plans(credit_usd)').eq('user_id', user.id).single()
  const creditUsd = planCreditUsd(profile?.plans)
  if (pe || creditUsd === null) return json({ error: 'plan_missing' }, 503)
  const id = await hash(user.id + ':' + requestId)
  const { data: claim, error: ce } = await admin.rpc('transcribe_claim', {
    p: {
      id,
      user_id: user.id,
      audio_hash: await hash(audio),
      model: 'stt:' + tariff.model,
      tariff: tariff.tariff,
      hour_nano_usd: tariff.hourNanoUsd,
      credit_nano_usd: Math.round(creditUsd * 1e9),
      price_basis_points: transcribePriceBasisPoints,
      measured_ms: measured,
      bound_ms: billedMs(measured + transcribeToleranceMs, tariff)
    },
    daily_ms: transcribeDailyMs,
    minute_limit: transcribeMinuteLimit
  })
  if (ce) return json({ error: 'credit_service_error' }, 503)
  if (!claim?.ok) {
    if (claim?.error === 'already_requested' && claim.state === 'ready' && typeof claim.transcript === 'string')
      return json({ text: claim.transcript, seconds: claim.billed_ms / 1000, charged: 0, cached: true })
    if (claim?.error === 'already_requested') return json({ error: claim.state === 'working' ? 'in_progress' : 'request_' + claim.state }, 409)
    if (claim?.error === 'rate_limited' || claim?.error === 'daily_limit') return json({ error: claim.error, limit_ms: claim.limit_ms }, 429)
    if (claim?.error === 'insufficient_credits') return json({ error: 'insufficient_credits', available: claim.available ?? 0, required: claim.required }, 402)
    return json({ error: claim?.error ?? 'reservation_failed' }, 409)
  }
  const fail = async (code: string, uncertain: boolean) => {
    const { data, error } = await admin.rpc('transcribe_fail', { job: id, code, uncertain })
    if (error || !data?.ok) return json({ error: 'reconciliation_required' }, 503)
    return json({ error: code }, 502)
  }
  const upstream = new FormData()
  upstream.append('model_id', tariff.model)
  upstream.append('file', new Blob([audio], { type: file.type || 'audio/webm' }), file.name || 'dictation.webm')
  upstream.append('tag_audio_events', 'false')
  upstream.append('diarize', 'false')
  if (language === 'ar' || language === 'en') upstream.append('language_code', language)
  if (language === 'ar' && tariff.model === 'scribe_v3') upstream.append('secondary_language_codes', 'en')
  let result: { text?: unknown; audio_duration_secs?: unknown; transcription_id?: unknown }
  try {
    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': key },
      body: upstream,
      signal: AbortSignal.timeout(60000)
    })
    if (!res.ok) {
      const detail = (await res.json().catch(() => null))?.detail?.status
      return fail('provider_' + res.status + (typeof detail === 'string' && /^[a-z_]{1,48}$/.test(detail) ? '_' + detail : ''), res.status >= 500)
    }
    result = await res.json()
  } catch {
    return fail('provider_unknown', true)
  }
  if (typeof result?.text !== 'string') return fail('invalid_transcript', true)
  const reported = Number(result.audio_duration_secs) * 1000
  const billed = billedMs(Math.max(measured, Number.isFinite(reported) ? reported : 0), tariff)
  const text = result.text.trim()
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin.rpc('transcribe_finish', {
      job: id,
      p_billed_ms: billed,
      p_transcript: text,
      p_provider_request: typeof result.transcription_id === 'string' ? result.transcription_id : null
    })
    if (!error && data?.ok) return json({ text, seconds: billed / 1000, credits: data.millicredits / 1000, charged: data.charged })
  }
  return json({ error: 'settlement_pending' }, 503)
})
