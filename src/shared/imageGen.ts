export interface GeneratedImage {
  id: string
  prompt: string
  model: string
  aspectRatio: string
  path: string
  width: number
  height: number
  credits: number
  createdAt: number
  requestId?: string
  [key: string]: unknown
}

export interface ImageCollection {
  title?: string
  images: GeneratedImage[]
  [key: string]: unknown
}

export const IMAGE_ASPECTS = ['auto', '1:1', '3:4', '4:3', '16:9', '9:16', '21:9']
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp']
export const IMAGE_MODEL_LABEL = 'Pilot Image'

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function isSafeImagePath(v: unknown): boolean {
  if (typeof v !== 'string' || !v.trim() || v.trim() !== v) return false
  const s = v.replace(/\\/g, '/')
  if (s.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return false
  if (!IMAGE_EXTS.some((ext) => s.toLowerCase().endsWith(ext))) return false
  return s.split('/').every((seg) => {
    let d = seg
    try { d = decodeURIComponent(seg) } catch {}
    if (/[\u0000-\u001f\u007f]/.test(d) || d.includes('/') || d.includes('\\')) return false
    const t = d.trim()
    if (t === '..') return false
    if (/^\.+$/.test(t) && t.length > 2) return false
    return true
  })
}

export function validateCollection(value: unknown): string[] {
  const errors: string[] = []
  if (!isObj(value)) return ['مجموعة الصور يجب أن تكون كائناً JSON']
  const o = value as Record<string, unknown>
  if (o.title !== undefined && typeof o.title !== 'string') errors.push('title يجب أن يكون نصاً')
  if (!Array.isArray(o.images)) {
    errors.push('الخاصية images مفقودة أو ليست قائمة')
    return errors
  }
  if (o.images.length > 2000) errors.push(`عدد الصور ${o.images.length} يتجاوز الحد 2000`)
  const ids = new Set<string>()
  ;(o.images as unknown[]).forEach((raw, idx) => {
    const at = `الصورة ${idx + 1}`
    if (!isObj(raw)) { errors.push(`${at}: يجب أن تكون كائناً`); return }
    const im = raw as Record<string, unknown>
    if (typeof im.id !== 'string' || !im.id.trim()) errors.push(`${at}: id يجب أن يكون نصاً غير فارغ`)
    else if (ids.has(im.id)) errors.push(`${at}: id مكرر (${im.id})`)
    else ids.add(im.id)
    if (typeof im.prompt !== 'string' || !im.prompt.trim()) errors.push(`${at}: prompt يجب أن يكون نصاً غير فارغ`)
    else if (im.prompt.length > 8000) errors.push(`${at}: prompt يتجاوز 8000 حرف`)
    if (im.model !== undefined && (typeof im.model !== 'string' || !im.model.trim() || im.model.length > 120)) errors.push(`${at}: model يجب أن يكون نصاً قصيراً غير فارغ`)
    if (im.aspectRatio !== undefined && (typeof im.aspectRatio !== 'string' || !IMAGE_ASPECTS.includes(im.aspectRatio))) errors.push(`${at}: aspectRatio غير معروف (${String(im.aspectRatio)}) — المسموح: ${IMAGE_ASPECTS.join(' | ')}`)
    if (!isSafeImagePath(im.path)) errors.push(`${at}: path يجب أن يكون مسار صورة داخل المشروع بلا ".." (مثل generated/cat.png)`)
    for (const k of ['width', 'height'] as const) {
      const n = num(im[k])
      if (im[k] !== undefined && (!Number.isInteger(n) || n <= 0 || n > 16384)) errors.push(`${at}: ${k} يجب أن يكون عدداً صحيحاً موجباً حتى 16384`)
    }
    if (im.credits !== undefined) {
      const n = num(im.credits)
      if (!Number.isSafeInteger(n) || n < 0 || n > 1_000_000_000) errors.push(`${at}: credits يجب أن يكون عدداً صحيحاً بين 0 و1000000000`)
    }
    if (im.createdAt !== undefined) {
      const n = num(im.createdAt)
      if (!Number.isFinite(n) || n < 0) errors.push(`${at}: createdAt يجب أن يكون رقماً ≥ 0`)
    }
    if (im.requestId !== undefined && (typeof im.requestId !== 'string' || !im.requestId.trim() || im.requestId.length > 128)) errors.push(`${at}: requestId يجب أن يكون نصاً غير فارغ حتى 128 حرفاً`)
  })
  return errors
}

export function normalizeCollection(value: unknown): ImageCollection | null {
  if (!isObj(value)) return null
  const o = value as Record<string, unknown>
  const rawImages = Array.isArray(o.images) ? o.images : []
  const seen = new Set<string>()
  const images: GeneratedImage[] = []
  for (const [idx, item] of rawImages.entries()) {
    if (!isObj(item)) continue
    const im = item as Record<string, unknown>
    let id = typeof im.id === 'string' && im.id.trim() ? im.id : `img-${idx + 1}`
    if (seen.has(id)) id = `${id}-${idx + 1}`
    seen.add(id)
    const w = num(im.width)
    const h = num(im.height)
    const credits = num(im.credits)
    const createdAt = num(im.createdAt)
    images.push({
      ...im,
      id,
      prompt: typeof im.prompt === 'string' ? im.prompt : '',
      model: typeof im.model === 'string' && im.model.trim() ? im.model : IMAGE_MODEL_LABEL,
      aspectRatio: typeof im.aspectRatio === 'string' && IMAGE_ASPECTS.includes(im.aspectRatio) ? im.aspectRatio : '16:9',
      path: typeof im.path === 'string' ? im.path.replace(/\\/g, '/') : '',
      width: Number.isInteger(w) && w > 0 ? w : 0,
      height: Number.isInteger(h) && h > 0 ? h : 0,
      credits: Number.isSafeInteger(credits) && credits >= 0 ? credits : 0,
      createdAt: Number.isFinite(createdAt) && createdAt >= 0 ? createdAt : 0,
      requestId: typeof im.requestId === 'string' && im.requestId.trim() ? im.requestId : undefined
    })
  }
  return {
    title: typeof o.title === 'string' ? o.title : undefined,
    images
  }
}

const MAX_COLLECTION_CHARS = 4_000_000

export function parseCollectionText(content: string): { ok: true; value: ImageCollection } | { ok: false; error: string } {
  if (typeof content !== 'string') return { ok: false, error: 'مجموعة الصور يجب أن تكون نصاً' }
  if (content.length > MAX_COLLECTION_CHARS) return { ok: false, error: `مجموعة الصور ضخمة جداً (${content.length} حرف) — الحد الأقصى ${MAX_COLLECTION_CHARS} حرف` }
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    return { ok: false, error: `JSON غير صالح: ${(e as Error).message}` }
  }
  const errors = validateCollection(parsed)
  if (errors.length) return { ok: false, error: errors.join('؛ ') }
  const value = normalizeCollection(parsed)
  if (!value) return { ok: false, error: 'مجموعة الصور يجب أن تكون كائناً JSON' }
  return { ok: true, value }
}
