import type { ImageAttachment, Localized } from './types'

export const MAX_IMAGES = 6
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export type ImageErrorCode = 'invalid-list' | 'too-many' | 'corrupt' | 'unsupported-type' | 'too-large' | 'signature-mismatch'

export const IMAGE_ERROR_MESSAGES: Record<ImageErrorCode, Localized> = {
  'invalid-list': { ar: 'قائمة الصور غير صالحة.', en: 'Invalid image list.' },
  'too-many': { ar: 'الحد الأقصى {max} صور في الرسالة الواحدة.', en: 'Maximum {max} images per message.' },
  corrupt: { ar: 'بيانات الصورة تالفة (base64 غير صالح).', en: 'Corrupt image data (invalid base64).' },
  'unsupported-type': { ar: 'نوع غير مدعوم: {type}. المدعوم: PNG و JPEG و WebP و GIF.', en: 'Unsupported type: {type}. Supported: PNG, JPEG, WebP and GIF.' },
  'too-large': { ar: 'صورة أضخ من الحد ({size}MB > 4MB).', en: 'Image larger than the limit ({size}MB > 4MB).' },
  'signature-mismatch': { ar: 'بيانات الصورة لا تطابق نوعها المعلن (توقيع الملف غير صالح).', en: 'Image data does not match its declared type (invalid file signature).' }
}

export interface ValidateResult {
  ok: ImageAttachment[]
  error?: string
  code?: ImageErrorCode
  message?: Localized
}

function fail(code: ImageErrorCode, params: Record<string, string> = {}): ValidateResult {
  const t = IMAGE_ERROR_MESSAGES[code]
  const fill = (s: string): string => Object.entries(params).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, v), s)
  const message: Localized = { ar: fill(t.ar), en: fill(t.en) }
  return { ok: [], error: message.ar, code, message }
}

function base64Bytes(b64: string): number {
  if (!b64) return 0
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding)
}

function isBase64(s: string): boolean {
  return /^[A-Za-z0-9+/]*={0,2}$/.test(s) && s.length % 4 === 0
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function decodedPrefix(data: string, count: number): number[] {
  const out: number[] = []
  let acc = 0
  let bits = 0
  for (let i = 0; i < data.length && out.length < count; i++) {
    const ch = data[i]
    if (ch === '=') break
    const v = B64_ALPHABET.indexOf(ch)
    if (v < 0) break
    acc = (acc << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((acc >> bits) & 255)
      acc &= (1 << bits) - 1
    }
  }
  return out
}

function hasImageSignature(mediaType: string, bytes: number[]): boolean {
  const startsWith = (sig: readonly number[]): boolean => sig.every((b, i) => bytes[i] === b)
  if (mediaType === 'image/png') return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (mediaType === 'image/jpeg') return startsWith([0xff, 0xd8, 0xff])
  if (mediaType === 'image/gif')
    return bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  if (mediaType === 'image/webp')
    return bytes.length >= 12 && startsWith([0x52, 0x49, 0x46, 0x46]) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  return false
}

export function validateImages(list: readonly { mediaType: string; data: string }[]): ValidateResult {
  if (!Array.isArray(list)) return fail('invalid-list')
  if (!list.length) return { ok: [] }
  if (list.length > MAX_IMAGES) return fail('too-many', { max: String(MAX_IMAGES) })
  const out: ImageAttachment[] = []
  for (const a of list) {
    if (!a || typeof a.mediaType !== 'string' || typeof a.data !== 'string') return fail('corrupt')
    if (!ALLOWED_IMAGE_TYPES.includes(a.mediaType as (typeof ALLOWED_IMAGE_TYPES)[number]))
      return fail('unsupported-type', { type: a.mediaType })
    if (!a.data || !isBase64(a.data)) return fail('corrupt')
    const bytes = base64Bytes(a.data)
    if (bytes > MAX_IMAGE_BYTES) return fail('too-large', { size: (bytes / 1048576).toFixed(1) })
    if (!hasImageSignature(a.mediaType, decodedPrefix(a.data, 12))) return fail('signature-mismatch')
    out.push({ mediaType: a.mediaType, data: a.data })
  }
  return { ok: out }
}
