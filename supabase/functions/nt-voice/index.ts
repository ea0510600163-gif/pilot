import { createClient } from 'npm:@supabase/supabase-js@2.90.0'
import { env, json, preflight, supabaseKeys, planCreditUsd } from '../_shared/util.ts'
import { voices, voiceModel, validateVoice, voiceCost, voicePriceBasisPoints } from '../_shared/voices.ts'

const bytes = new TextEncoder()
async function hash(value: unknown) {
  const buf = await crypto.subtle.digest('SHA-256', bytes.encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

function encode(data: Uint8Array) {
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(binary)
}

function duration(data: Uint8Array) {
  let frames = 0
  for (let i = 0; i + 4 < data.length;) {
    if (data[i] !== 255 || (data[i + 1] & 254) !== 250 || (data[i + 2] & 252) !== 144) {
      if (frames) break
      i++
      continue
    }
    const size = 417 + ((data[i + 2] >> 1) & 1)
    if (i + size > data.length) return 0
    frames++
    i += size
  }
  return frames > 1 ? Math.round((frames * 1152000) / 44100) : 0
}

Deno.serve(async (req) => {
  const options = preflight(req)
  if (options) return options
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const { secret } = supabaseKeys()
  const admin = createClient(env('SUPABASE_URL'), secret, { auth: { persistSession: false } })
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'unauthorized' }, 401)
  const {
    data: { user },
    error
  } = await admin.auth.getUser(token)
  if (error || !user) return json({ error: 'unauthorized' }, 401)
  const raw = await req.text()
  if (raw.length > 20000) return json({ error: 'too_large' }, 413)
  const rpc = await new Response(raw).json().catch(() => null)
  if (!rpc || rpc.jsonrpc !== '2.0')
    return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, 400)
  const reply = (result: unknown) => json({ jsonrpc: '2.0', id: rpc.id, result })
  if (rpc.method === 'initialize')
    return reply({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'pilot-voice', version: '1.0.0' }
    })
  if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
  if (rpc.method === 'ping') return reply({})
  const names = ['voice_quote', 'voice_generate']
  if (rpc.method === 'tools/list')
    return reply({
      tools: names.map((name) => ({
        name,
        description: name === 'voice_quote' ? 'Estimate recording cost' : 'Record a quoted segment',
        inputSchema: {
          type: 'object',
          properties: {
            voice: { type: 'string', enum: voices.map((v) => v.id) },
            text: { type: 'string', maxLength: 2500 },
            speed: { type: 'number', minimum: 0.7, maximum: 1.2 },
            take: { type: 'string' },
            quote: { type: 'string' }
          },
          required: name === 'voice_quote' ? ['voice', 'text'] : ['voice', 'text', 'quote'],
          additionalProperties: false
        }
      }))
    })
  if (rpc.method !== 'tools/call' || !names.includes(rpc.params?.name))
    return json({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Unknown tool or method' } })
  const body = { ...rpc.params.arguments, action: rpc.params.name.slice(6) }
  async function processVoice() {
    const mode = env('VOICE_MODE', 'test')
    const production = mode === 'production'
    const tariff = env('VOICE_TARIFF')
    const rate = Number(env('VOICE_UNIT_NANO_USD'))
    const budget = Number(env('VOICE_TRIAL_UNITS', '0'))
    const key = env('PILOT_VOICE_KEY')
    if (
      !['production', 'test', 'calibration'].includes(mode) ||
      !tariff ||
      !key ||
      !(rate > 0 && Number.isSafeInteger(rate)) ||
      (production && env('VOICE_VERIFIED_TARIFF') !== tariff + ':' + rate)
    )
      return json({ error: 'voice_unconfigured' }, 503)
    if (!production && user!.id !== env('VOICE_TEST_USER')) return json({ error: 'private_trial' }, 403)
    let input
    try {
      input = validateVoice(body)
    } catch {
      return json({ error: 'invalid_input' }, 400)
    }
    const v = voices.find((x) => x.id === input.voice)!
    const { data: profile, error: pe } = await admin
      .from('profiles')
      .select('credits,reserved,lifetime_access,plans(credit_usd)')
      .eq('user_id', user!.id)
      .single()
    const credit = Math.round((planCreditUsd(profile?.plans) ?? 0) * 1e9)
    if (pe || !profile || credit <= 0) return json({ error: 'plan_missing' }, 503)
    const characters = Array.from(input.text).length
    const format = 'mp3_44100_128'
    const id = await hash([user!.id, mode, voiceModel, v.provider, format, input])
    const jobs = () => admin.from('voice_jobs')
    const { data: job, error: readError } = await jobs()
      .select('state,units,provider_request,history_id')
      .eq('id', id)
      .eq('user_id', user!.id)
      .maybeSingle()
    if (readError) return json({ error: 'read_failed' }, 503)
    const cached = job?.state === 'ready'
    const units = Math.ceil(characters / 2)
    const cost = voiceCost(units, rate, credit)
    const exempt = profile.lifetime_access === true
    const quote = await hash([id, tariff, rate, credit, voicePriceBasisPoints, exempt])
    const price = {
      quote,
      mode,
      credits: cached || exempt ? 0 : cost.milli / 1000,
      available: profile.credits - profile.reserved,
      cached,
      units: cached ? 0 : units
    }
    const provider = (path: string, payload?: unknown) =>
      fetch('https://api.elevenlabs.io/v1/' + path, {
        method: payload ? 'POST' : 'GET',
        headers: { 'xi-api-key': key, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(payload ? 95000 : 10000),
        body: payload ? JSON.stringify(payload) : undefined
      })
    async function deliver(reuse: boolean) {
      const { data, error } = await jobs()
        .select('audio,duration_ms,charged,units,millicredits')
        .eq('id', id)
        .eq('user_id', user!.id)
        .eq('state', 'ready')
        .single()
      if (error || !data?.audio) return json({ error: 'recoverable_download', id }, 503)
      return json({
        id,
        mode,
        voice: v.id,
        audio: data.audio,
        duration: data.duration_ms / 1000,
        cached: reuse,
        charged: reuse ? 0 : data.charged,
        units: reuse ? 0 : data.units,
        credits: reuse || exempt ? 0 : data.millicredits / 1000
      })
    }
    async function settle() {
      const { data, error } = await admin.rpc('voice_finish', { job: id })
      if (error || !data?.ok) return json({ error: 'settlement_pending', id }, 503)
      return deliver(false)
    }
    if (cached) return body.action === 'quote' ? json(price) : deliver(true)
    if (job?.state === 'pending') {
      if (body.action === 'quote') return json(price)
      if (!job.units && job.history_id) {
        const res = await provider('history/' + encodeURIComponent(job.history_id))
        if (res.ok) {
          const h = await res.json()
          const used = h.character_count_change_to - h.character_count_change_from
          if (h.request_id === job.provider_request && Number.isSafeInteger(used) && used > 0 && used <= units) {
            const { error } = await jobs().update({ units: used }).eq('id', id).eq('state', 'pending')
            if (error) return json({ error: 'usage_pending', id }, 503)
          }
        }
      }
      return settle()
    }
    if (job) return json({ error: 'voice_' + job.state, id }, 409)
    if (body.action === 'quote') return json(price)
    if (body.quote !== quote) return json({ error: 'quote_changed' }, 409)
    if (!production && !(budget > 0 && Number.isSafeInteger(budget))) return json({ error: 'test_budget_exhausted' }, 403)
    const checks = await Promise.all(['user/subscription', 'voices/' + v.provider, 'models'].map((path) => provider(path)))
    const shared = [400, 404].includes(checks[1].status)
    if (shared) checks[1] = await provider('shared-voices?search=' + encodeURIComponent(v.provider))
    const unavailable = checks.findIndex((r) => !r.ok)
    if (unavailable >= 0)
      return json(
        { error: 'provider_' + ['subscription', 'voice', 'models'][unavailable] + '_' + checks[unavailable].status },
        503
      )
    const [sub, details, models] = await Promise.all(checks.map((r) => r.json()))
    const voice = shared ? details.voices?.find((row: { voice_id: string }) => row.voice_id === v.provider) : details
    if (!voice) return json({ error: 'voice_unavailable' }, 409)
    const model = models.find((m: { model_id: string }) => m.model_id === voiceModel)
    if (mode === 'test' && sub.tier !== 'free') return json({ error: 'calibration_required' }, 403)
    if (mode !== 'test' && (sub.tier === 'free' || sub.status !== 'active')) return json({ error: 'paid_plan_required' }, 403)
    if (sub.character_limit - sub.character_count < units || sub.can_extend_character_limit)
      return json({ error: 'provider_limit' }, 409)
    if (
      voice.voice_id !== v.provider ||
      (shared ? voice.rate !== 1 : voice.category !== 'premade' && voice.sharing?.rate !== 1) ||
      model?.model_rates?.character_cost_multiplier !== 0.5 ||
      model?.model_rates?.cost_discount_multiplier !== 1
    )
      return json({ error: 'rate_changed' }, 409)
    const { data: claim, error: ce } = await admin.rpc('voice_claim', {
      p: {
        id,
        user_id: user!.id,
        voice: v.id,
        mode,
        model: voiceModel,
        estimate: units,
        characters,
        bytes: bytes.encode(input.text).length,
        unit_nano_usd: rate,
        credit_nano_usd: credit,
        tariff
      },
      amount: exempt ? 0 : cost.reserve,
      budget,
      p_price_basis_points: voicePriceBasisPoints
    })
    if (ce || !claim?.ok) return json({ error: claim?.error ?? 'reservation_failed', id }, 409)
    const fail = async (code: string, uncertain: boolean) => {
      const { error } = await jobs()
        .update({ state: uncertain ? 'unknown' : 'failed', error: code, finished_at: new Date().toISOString() })
        .eq('id', id)
        .eq('state', 'working')
        .select('id')
        .single()
      if (error) return json({ error: 'reconciliation_required', id }, 503)
      if (production) {
        const release = await admin.rpc('release_credits', { p_request_id: id })
        if (release.error) return json({ error: 'release_pending', id }, 503)
      }
      return json({ error: code, id }, 502)
    }
    try {
      const result = await provider('text-to-speech/' + v.provider + '?output_format=' + format, {
        model_id: voiceModel,
        text: input.text,
        language_code: v.language,
        voice_settings: { speed: input.speed }
      })
      if (!result.ok) {
        const detail = (await result.json().catch(() => null))?.detail?.status
        const reason = typeof detail === 'string' && /^[a-z_]{1,48}$/.test(detail) ? '_' + detail : ''
        return fail('provider_' + result.status + reason, result.status >= 500)
      }
      const data = new Uint8Array(await result.arrayBuffer())
      const ms = duration(data)
      if (!ms || data.length > 12000000) return fail('invalid_audio', true)
      const used = Number(result.headers.get('character-cost'))
      const { error } = await jobs()
        .update({
          audio: encode(data),
          state: 'pending',
          duration_ms: ms,
          provider_request: result.headers.get('request-id'),
          history_id: result.headers.get('history-item-id'),
          units: Number.isSafeInteger(used) && used > 0 && used <= units ? used : null
        })
        .eq('id', id)
        .eq('state', 'working')
        .select('id')
        .single()
      if (error) return json({ error: 'reconciliation_required', id }, 503)
      return settle()
    } catch {
      return fail('provider_unknown', true)
    }
  }
  const response = await processVoice()
  const text = response.ok ? await response.text() : String((await response.json()).error)
  return reply({ isError: !response.ok, content: [{ type: 'text', text }] })
})
