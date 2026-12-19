import { createClient } from 'npm:@supabase/supabase-js@2.90.0'
import { env, json, preflight, supabaseKeys, planCreditUsd } from '../_shared/util.ts'
import {
  transcribeAudioTypes,
  transcribeBoundSeconds,
  transcribedSeconds,
  transcribeLanguage,
  transcribeMaxBytes,
  transcribeMillicredits,
  transcribeMinuteLimit,
  transcribeModel
} from '../_shared/transcribe.ts'

Deno.serve(async (req) => {
  const options = preflight(req)
  if (options) return options
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const key = env('PILOT_VOICE_KEY')
  const usdPerHour = Number(env('TRANSCRIBE_USD_PER_HOUR'))
  const model = env('TRANSCRIBE_MODEL', transcribeModel)
  if (!key || !model || !(usdPerHour > 0 && Number.isFinite(usdPerHour))) return json({ error: 'transcribe_unconfigured' }, 503)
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
  if (!(file instanceof File) || file.size <= 0) return json({ error: 'invalid_input' }, 400)
  if (file.size > transcribeMaxBytes) return json({ error: 'too_large' }, 413)
  if (!transcribeAudioTypes.includes(file.type.split(';')[0].trim().toLowerCase())) return json({ error: 'unsupported_audio' }, 415)
  const language = transcribeLanguage(form?.get('language'))
  const { data: profile, error: pe } = await admin
    .from('profiles')
    .select('lifetime_access,plans(credit_usd)')
    .eq('user_id', user.id)
    .single()
  const creditUsd = planCreditUsd(profile?.plans)
  if (pe || !profile || creditUsd === null) return json({ error: 'plan_missing' }, 503)
  const exempt = profile.lifetime_access === true
  const bound = transcribeBoundSeconds(file.size)
  const reserve = exempt ? 0 : Math.ceil(transcribeMillicredits(bound, usdPerHour, creditUsd) / 1000)
  const requestId = crypto.randomUUID()
  const usageModel = 'stt:' + model
  const { data: claim, error: ce } = await admin.rpc('claim_reservation', {
    p_user: user.id,
    p_request_id: requestId,
    p_model: usageModel,
    p_amount: reserve,
    p_apply_daily: false,
    p_minute_limit: transcribeMinuteLimit,
    p_daily_limit: 0
  })
  if (ce) return json({ error: 'credit_service_error' }, 503)
  if (!claim?.ok) {
    if (claim?.error === 'rate_limited') return json({ error: 'rate_limited' }, 429)
    if (claim?.error === 'insufficient_credits')
      return json({ error: 'insufficient_credits', available: claim.available ?? 0, required: claim.required ?? reserve }, 402)
    return json({ error: claim?.error ?? 'reservation_failed' }, 409)
  }
  const release = async (code: string, status: number) => {
    const { error } = await admin.rpc('release_credits', { p_request_id: requestId })
    if (error) console.error('Pilot transcribe release failed:', requestId, error.code ?? 'release_failed')
    return json({ error: code }, status)
  }
  const upstream = new FormData()
  upstream.append('model_id', model)
  upstream.append('file', file, file.name || 'dictation.webm')
  upstream.append('tag_audio_events', 'false')
  upstream.append('diarize', 'false')
  if (language) upstream.append('language_code', language)
  let result: { text?: unknown; audio_duration_secs?: unknown; words?: unknown; transcription_id?: unknown }
  try {
    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': key },
      body: upstream,
      signal: AbortSignal.timeout(60000)
    })
    if (!res.ok) return release('provider_' + res.status, 502)
    result = await res.json()
  } catch {
    return release('provider_unreachable', 502)
  }
  if (typeof result?.text !== 'string') return release('invalid_transcript', 502)
  const seconds = transcribedSeconds(result, bound)
  const millicredits = exempt ? 0 : transcribeMillicredits(seconds, usdPerHour, creditUsd)
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin.rpc('settle_usage', {
      p_request_id: requestId,
      p_input_tokens: 0,
      p_output_tokens: 0,
      p_millicredits: millicredits,
      p_model: usageModel,
      p_provider_cost_usd: (seconds * usdPerHour) / 3600,
      p_generation_id: typeof result.transcription_id === 'string' ? result.transcription_id : null
    })
    if (!error && data?.ok === true)
      return json({ text: result.text.trim(), seconds, credits: millicredits / 1000, charged: data.charged ?? 0, balance: data.balance ?? null })
  }
  return release('credit_settlement_failed', 503)
})
