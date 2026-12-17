import { authHeaders, endpointUrl, isMadarEndpoint, resolveHeaderTemplates } from '@shared/endpoint'
import { getKey, getProvider, getSettings } from './store/providers'

const AUDIO_MODEL_RE = /whisper|transcri|speech/i
const MAX_AUDIO_BASE64 = 32_000_000

function pickAudioModel(provider: NonNullable<ReturnType<typeof getProvider>>): string {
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

export async function transcribeAudio(audioBase64: string, mimeType: string, lang: string): Promise<string> {
  if (!audioBase64) throw new Error('تسجيل صوتي فارغ — لم يصل أي صوت إلى الخادم')
  if (audioBase64.length > MAX_AUDIO_BASE64) throw new Error('التسجيل الصوتي كبير جداً')
  const settings = getSettings()
  const providerId = settings.defaultModel?.providerId
  const provider = providerId ? getProvider(providerId) : undefined
  if (!provider) throw new Error('لا يوجد مزوّد نماذج افتراضي — عيّن نموذجاً أولاً ثم حاول')
  if (provider.apiStyle === 'anthropic') throw new Error('المزوّد الحالي لا يدعم تحويل الصوت إلى نص — اختر مزوّداً متوافقاً مع OpenAI (مثل OpenRouter أو OpenAI)')
  if (isMadarEndpoint(provider.baseUrl)) throw new Error('المزوّد الحالي (Pilot) لا يحوّل الصوت إلى نص — اختر مزوّداً متوافقاً مع OpenAI (مثل OpenRouter أو OpenAI)')
  const url = endpointUrl(provider.baseUrl, provider.apiStyle, 'transcriptions', provider.barePath)
  if (!url) throw new Error('عنوان المزوّد غير صالح')
  const buf = Buffer.from(audioBase64, 'base64')
  if (!buf.length) throw new Error('تسجيل صوتي فارغ — لم يصل أي صوت إلى الخادم')
  if (buf.toString('base64') !== audioBase64) throw new Error('بيانات التسجيل الصوتي غير صالحة — أعد المحاولة')
  const sniffed = sniffAudio(buf)
  const mime = sniffed?.type ?? declaredMime(mimeType)
  const form = new FormData()
  form.append('file', new Blob([buf], { type: mime }), `dictation.${sniffed?.ext ?? extForMime(mime)}`)
  form.append('model', pickAudioModel(provider))
  const language = lang === 'en' ? 'en' : lang === 'ar' ? 'ar' : null
  if (language) form.append('language', language)
  const apiKey = provider.keyless ? '' : getKey(provider.id)
  if (!provider.keyless && !apiKey) throw new Error('لا توجد مفاتيح للمزوّد الحالي — أضف مفتاح المزوّد ثم حاول')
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
