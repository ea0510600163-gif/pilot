import { randomUUID } from 'crypto'
import { authHeaders, endpointUrl, isMadarEndpoint, resolveHeaderTemplates } from '@shared/endpoint'
import { ACCOUNT_SERVICE_URL } from '@shared/accountService'
import type { ProviderPublic } from '@shared/types'
import { transcribeMaxBytes } from '../../supabase/functions/_shared/transcribe'
import { accountMadarHeaders, accountUserId, scheduleAccountWalletRefresh } from './account'
import { getKey, listProviders, getSettings } from './store/providers'
import { log } from './logger'

const AUDIO_MODEL_RE = /whisper|transcri|speech/i
const MAX_AUDIO_BASE64 = 32_000_000
const DICTATION_UNAVAILABLE = 'dictation_unavailable'
const PILOT_TRANSCRIBE_URL = `${ACCOUNT_SERVICE_URL}/functions/v1/nt-transcribe`

function canTranscribe(provider: ProviderPublic): boolean {
  return provider.apiStyle !== 'anthropic' && !isMadarEndpoint(provider.baseUrl) && (provider.keyless === true || !!getKey(provider.id))
}

function transcriptionProvider(): ProviderPublic | undefined {
  const preferred = getSettings().defaultModel?.providerId
  const providers = listProviders()
  return [...providers.filter((p) => p.id === preferred), ...providers.filter((p) => p.id !== preferred)].find(canTranscribe)
}

export async function dictationAvailable(): Promise<boolean> {
  return !!transcriptionProvider() || !!(await accountUserId())
}

function pickAudioModel(provider: ProviderPublic): string {
  const found = provider.models.find((m) => AUDIO_MODEL_RE.test(m.id))?.id
  if (found) return found
  try {
    if (new URL(provider.baseUrl).hostname.toLowerCase() === 'openrouter.ai') return 'openai/whisper-large-v3'
  } catch {}
  return 'whisper-1'
}

function extForMime(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a'
  if (mimeType.includes('ogg')) return 'ogg'
  if (mimeType.includes('mpeg')) return 'mp3'
  return 'webm'
}

function declaredMime(mimeType: string): string {
  const cut = mimeType.split(';')[0].trim().toLowerCase()
  return /^audio\/[a-z0-9][a-z0-9.+-]*$/.test(cut) ? cut : 'audio/webm'
}

function sniffAudio(buf: Buffer): { ext: string; type: string } | null {
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { ext: 'webm', type: 'audio/webm' }
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'OggS') return { ext: 'ogg', type: 'audio/ogg' }
  if (buf.length >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') return { ext: 'm4a', type: 'audio/mp4' }
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return { ext: 'wav', type: 'audio/wav' }
  if (buf.length >= 3 && buf.toString('latin1', 0, 3) === 'ID3') return { ext: 'mp3', type: 'audio/mpeg' }
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { ext: 'mp3', type: 'audio/mpeg' }
  return null
}

async function providerErrorDetail(res: Response, apiKey: string): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return ''
  let message = ''
  try {
    const data = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown }
    if (typeof data?.error === 'string') message = data.error
    else if (data?.error && typeof data.error.message === 'string') message = data.error.message
    else if (typeof data?.message === 'string') message = data.message
  } catch {}
  if (!message) return ''
  const cleaned = (apiKey ? message.split(apiKey).join('[redacted]') : message).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200)
  return cleaned
}

type Audio = { file: Blob; name: string; language: 'ar' | 'en' | null }

async function transcribeWithProvider(provider: ProviderPublic, audio: Audio): Promise<string> {
  const url = endpointUrl(provider.baseUrl, provider.apiStyle, 'transcriptions', provider.barePath)
  if (!url) throw new Error('عنوان المزوّد غير صالح')
  const form = new FormData()
  form.append('file', audio.file, audio.name)
  form.append('model', pickAudioModel(provider))
  if (audio.language) form.append('language', audio.language)
  const apiKey = provider.keyless ? '' : getKey(provider.id)
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...authHeaders(provider.apiStyle, provider.baseUrl, apiKey), ...resolveHeaderTemplates(provider.headers, apiKey) },
    body: form,
    signal: AbortSignal.timeout(120_000)
  })
  if (!res.ok) {
    const detail = await providerErrorDetail(res, apiKey)
    throw new Error(detail ? `فشل تحويل الصوت إلى نص عند المزوّد (HTTP ${res.status}): ${detail}` : `فشل تحويل الصوت إلى نص عند المزوّد (HTTP ${res.status})`)
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown } | null
  if (!data || typeof data.text !== 'string') throw new Error('استجابة المزوّد لتحويل الصوت غير صالحة')
  return data.text.trim()
}

async function postToPilot(audio: Audio, requestId: string): Promise<Response> {
  const form = new FormData()
  form.append('file', audio.file, audio.name)
  form.append('request_id', requestId)
  if (audio.language) form.append('language', audio.language)
  return fetch(PILOT_TRANSCRIBE_URL, { method: 'POST', headers: await accountMadarHeaders(), body: form, signal: AbortSignal.timeout(90_000) })
}

async function transcribeWithPilot(audio: Audio): Promise<string> {
  if (audio.file.size > transcribeMaxBytes) throw new Error('التسجيل الصوتي كبير جداً')
  const requestId = randomUUID()
  const res = await postToPilot(audio, requestId).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'account_required') throw error
    return postToPilot(audio, requestId)
  })
  if (res.status === 401) throw new Error('account_required')
  if (res.status === 402) throw new Error('dictation_credits')
  if (!res.ok) {
    const detail = await providerErrorDetail(res, '')
    if (res.status === 429 && (detail === 'daily_limit' || detail === 'rate_limited')) throw new Error('dictation_' + detail)
    log.warn('رفضت خدمة الإملاء في Pilot الطلب', `HTTP ${res.status} ${detail}`)
    throw new Error(res.status >= 500 ? 'dictation_service' : detail ? `فشل تحويل الصوت إلى نص في Pilot (HTTP ${res.status}): ${detail}` : `فشل تحويل الصوت إلى نص في Pilot (HTTP ${res.status})`)
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown; charged?: unknown } | null
  if (!data || typeof data.text !== 'string') throw new Error('استجابة Pilot لتحويل الصوت غير صالحة')
  if (Number(data.charged) > 0) scheduleAccountWalletRefresh()
  return data.text.trim()
}

export async function transcribeAudio(audioBase64: string, mimeType: string, lang: string): Promise<string> {
  if (!audioBase64) throw new Error('تسجيل صوتي فارغ — لم يصل أي صوت إلى الخادم')
  if (audioBase64.length > MAX_AUDIO_BASE64) throw new Error('التسجيل الصوتي كبير جداً')
  const provider = transcriptionProvider()
  if (!provider && !(await accountUserId())) throw new Error(DICTATION_UNAVAILABLE)
  const buf = Buffer.from(audioBase64, 'base64')
  if (!buf.length) throw new Error('تسجيل صوتي فارغ — لم يصل أي صوت إلى الخادم')
  if (buf.toString('base64') !== audioBase64) throw new Error('بيانات التسجيل الصوتي غير صالحة — أعد المحاولة')
  const sniffed = sniffAudio(buf)
  const mime = sniffed?.type ?? declaredMime(mimeType)
  const audio: Audio = {
    file: new Blob([buf], { type: mime }),
    name: `dictation.${sniffed?.ext ?? extForMime(mime)}`,
    language: lang === 'en' ? 'en' : lang === 'ar' ? 'ar' : null
  }
  return provider ? transcribeWithProvider(provider, audio) : transcribeWithPilot(audio)
}
