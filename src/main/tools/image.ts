import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { IMAGE_ASPECTS, IMAGE_EXTS, IMAGE_MODEL_LABEL, isSafeImagePath, parseCollectionText, type ImageCollection } from '../../shared/imageGen'
import { ACCOUNT_PUBLISHABLE_KEY, ACCOUNT_SERVICE_URL } from '../../shared/accountService'
import { send } from '../bus'
import { log } from '../logger'
import { resolvePath, underDir } from '../util/index'
import { imageDimensions } from './imageMeta'
import { Tool, fail, ok, schema } from './types'

export const IMAGE_STATE_REL = join('.agent', 'images.json')
export const GENERATED_DIR_REL = 'generated'

const MAX_PROMPT_CHARS = 8000
const MAX_REFS = 5
const MAX_COUNT = 4
const MAX_REF_BYTES = 25 * 1024 * 1024
const COLLECTION_MAX_BYTES = 8 * 1024 * 1024

function collectionPath(cwd: string): string {
  return join(cwd, IMAGE_STATE_REL)
}

export function readCollectionFile(cwd: string): { state: 'ok'; value: ImageCollection } | { state: 'missing'; message: string } | { state: 'error'; message: string } {
  const target = collectionPath(cwd)
  if (!existsSync(target)) return { state: 'missing', message: `لا توجد مجموعة صور بعد في ${target}.` }
  let size = 0
  try {
    const st = statSync(target)
    if (!st.isFile()) return { state: 'error', message: `ملف الصور في ${target} ليس ملفاً منتظماً — أصلحه بإعادة كتابته.` }
    size = st.size
  } catch {
    return { state: 'error', message: `تعذّر قراءة ملف الصور في ${target}.` }
  }
  if (size > COLLECTION_MAX_BYTES) return { state: 'error', message: `ملف الصور في ${target} ضخم جداً (${size} بايت) — الحد ${COLLECTION_MAX_BYTES} بايت؛ لم يُقرأ.` }
  const raw = readFileSync(target, 'utf8')
  const parsed = parseCollectionText(raw)
  if (!parsed.ok) return { state: 'error', message: `مجموعة الصور الموجودة تالفة أو غير صالحة: ${parsed.error} — لم يُمسّ الملف.` }
  return { state: 'ok', value: parsed.value }
}

function writeCollectionFile(cwd: string, value: ImageCollection): { ok: boolean; message: string } {
  const target = collectionPath(cwd)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
    renameSync(tmp, target)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch {}
    return { ok: false, message: `تعذّر حفظ مجموعة الصور في ${target}: ${(e as Error).message}` }
  }
  send('fs:changed', Date.now())
  return { ok: true, message: `حُفظت مجموعة الصور في ${target}` }
}

export function slugifyPrompt(prompt: string): string {
  const slug = prompt
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug || 'image'
}

function mimeForExt(ext: string): string {
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  return 'image/jpeg'
}

function extForMime(mime: string): string {
  if (mime === 'image/png') return '.png'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  return '.jpg'
}

function readReferences(cwd: string, raw: unknown): { ok: true; refs: Array<{ data_base64: string; mime_type: string }> } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, refs: [] }
  if (!Array.isArray(raw)) return { ok: false, message: 'references يجب أن تكون قائمة مسارات صور داخل المشروع.' }
  if (raw.length > MAX_REFS) return { ok: false, message: `عدد الصور المرجعية ${raw.length} يتجاوز الحد ${MAX_REFS}.` }
  const refs: Array<{ data_base64: string; mime_type: string }> = []
  for (const item of raw) {
    const rel = String(item ?? '').trim()
    if (!rel || !isSafeImagePath(rel)) return { ok: false, message: `مسار مرجعي غير صالح: ${rel} — استخدم صورة داخل المشروع مثل ${GENERATED_DIR_REL}/cat.png.` }
    const abs = resolvePath(cwd, rel)
    if (!underDir(cwd, abs)) return { ok: false, message: `المسار المرجعي خارج المشروع: ${abs}` }
    if (!existsSync(abs)) return { ok: false, message: `الصورة المرجعية غير موجودة: ${abs}` }
    if (!statSync(abs).isFile()) return { ok: false, message: `المسار المرجعي ليس ملفاً: ${abs}` }
    const size = statSync(abs).size
    if (size > MAX_REF_BYTES) return { ok: false, message: `الصورة المرجعية ضخمة جداً (${size} بايت): ${abs} — الحد ${MAX_REF_BYTES} بايت.` }
    const ext = extname(abs).toLowerCase()
    if (!IMAGE_EXTS.includes(ext)) return { ok: false, message: `الصورة المرجعية ليست PNG/JPEG/WEBP: ${abs}` }
    refs.push({ data_base64: readFileSync(abs).toString('base64'), mime_type: mimeForExt(ext) })
  }
  return { ok: true, refs }
}

interface ServerImage {
  data_base64: string
  mime_type: string
  file_name: string
  url: string | null
}

async function callImageFunction(body: Record<string, unknown>, timeoutMs = 180_000): Promise<{ status: number; data: Record<string, unknown> }> {
  const { accountAccessToken } = await import('../account')
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  const res = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/nt-image`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: 'Bear' + 'er ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  return { status: res.status, data: data ?? {} }
}

export interface GenerateImageInput {
  prompt: string
  aspectRatio?: string
  count?: number
  references?: string[]
  cwd: string
  requestId?: string
  onProgress?: (stage: string, detail: string) => void
}

export async function generateImage(input: GenerateImageInput): Promise<{ ok: boolean; message: string; images?: Array<{ path: string; width: number; height: number; credits: number; requestId: string; dataUrl?: string }> }> {
  const prompt = String(input.prompt ?? '').trim()
  if (!prompt) return { ok: false, message: 'حدّد prompt: وصف الصورة المراد توليدها.' }
  if (prompt.length > MAX_PROMPT_CHARS) return { ok: false, message: `الوصف طويل جداً (${prompt.length} حرف) — الحد ${MAX_PROMPT_CHARS} حرف.` }
  const aspectRatio = input.aspectRatio && IMAGE_ASPECTS.includes(input.aspectRatio) ? input.aspectRatio : '16:9'
  const count = Number.isSafeInteger(input.count) && (input.count as number) >= 1 && (input.count as number) <= MAX_COUNT ? (input.count as number) : 1
  const cwd = input.cwd
  const refRead = readReferences(cwd, input.references)
  if (!refRead.ok) return { ok: false, message: refRead.message }
  const baseRequestId = input.requestId && /^[A-Za-z0-9_-]{8,120}$/.test(input.requestId) ? input.requestId : randomUUID()
  const genDir = join(cwd, GENERATED_DIR_REL)
  try { mkdirSync(genDir, { recursive: true }) } catch {}
  const results: Array<{ path: string; width: number; height: number; credits: number; requestId: string; dataUrl?: string }> = []
  const failures: string[] = []
  let totalCharged = 0
  for (let i = 0; i < count; i++) {
    const requestId = count === 1 ? baseRequestId : `${baseRequestId}-${i + 1}`
    input.onProgress?.('queued', `جارٍ توليد الصورة ${i + 1} من ${count} — يُحجز سعرها ويُسوّى عند النجاح فقط…`)
    let res: { status: number; data: Record<string, unknown> }
    try {
      res = await callImageFunction({
        action: 'generate',
        request_id: requestId,
        prompt,
        aspect_ratio: aspectRatio,
        count: 1,
        references: refRead.refs
      })
    } catch (e) {
      failures.push(`الصورة ${i + 1}: تعذّر الوصول إلى خادم الصور: ${(e as Error).message}`)
      continue
    }
    if (res.status === 402) {
      const need = Number(res.data.required ?? 0)
      const have = Number(res.data.available ?? 0)
      failures.push(`الصورة ${i + 1}: رصيد غير كافٍ (المتاح ${have}، المطلوب ${need})`)
      break
    }
    if (res.status === 401 || res.status === 403) {
      failures.push(`الصورة ${i + 1}: يلزم تسجيل دخول بحساب مؤكد البريد لتوليد الصور.`)
      break
    }
    if (res.status === 429) {
      failures.push(`الصورة ${i + 1}: محاولة التوليد سريعة جداً أو ممتلئة الآن — انتظر دقيقة ثم أعد.`)
      break
    }
    if (res.status === 409) {
      const code = String(res.data.error ?? '')
      failures.push(code === 'already_charged' ? `الصورة ${i + 1}: هذا الطلب مُسوّى من قبل (منعاً للخصم المزدوج).` : `الصورة ${i + 1}: توليد بهذا الطلب جارٍ الآن.`)
      continue
    }
    if (res.status !== 200 || res.data.ok !== true) {
      const detail = typeof res.data.message === 'string' && res.data.message ? `: ${res.data.message}` : ''
      failures.push(`الصورة ${i + 1}: فشل التوليد (HTTP ${res.status})${detail}`)
      continue
    }
    const serverImages = (Array.isArray(res.data.images) ? res.data.images : []) as ServerImage[]
    if (!serverImages.length) {
      failures.push(`الصورة ${i + 1}: رجع الخادم بلا صور.`)
      continue
    }
    const charged = Number(res.data.credits_charged ?? 0)
    totalCharged += charged
    const img = serverImages[0]
    const ext = extname(String(img.file_name ?? '')).toLowerCase() || extForMime(String(img.mime_type ?? 'image/png'))
    const safeExt = IMAGE_EXTS.includes(ext) ? ext : '.png'
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const slug = slugifyPrompt(prompt)
    const fileName = count > 1 ? `${stamp}-${slug}-${i + 1}${safeExt}` : `${stamp}-${slug}${safeExt}`
    const abs = join(genDir, fileName)
    const buf = Buffer.from(String(img.data_base64 ?? ''), 'base64')
    if (!buf.length) {
      failures.push(`الصورة ${i + 1}: بيانات فارغة من الخادم.`)
      continue
    }
    writeFileSync(abs, buf)
    const dims = imageDimensions(buf)
    results.push({
      path: `${GENERATED_DIR_REL}/${fileName}`,
      width: dims?.w ?? 0,
      height: dims?.h ?? 0,
      credits: charged,
      requestId,
      dataUrl: `data:${String(img.mime_type ?? 'image/png')};base64,${String(img.data_base64 ?? '')}`
    })
    input.onProgress?.('saved', `حُفظت الصورة ${i + 1} في ${GENERATED_DIR_REL}/${fileName}`)
  }
  if (!results.length) {
    const detail = failures.length ? ` — ${failures.join('؛ ')}` : ''
    return { ok: false, message: `لم تُولَّد أي صورة${detail}` }
  }
  const current = readCollectionFile(cwd)
  const collection: ImageCollection = current.state === 'ok' ? current.value : { images: [] }
  if (current.state === 'error') log.warn('تعذّر قراءة مجموعة الصور السابقة — أُضيفت الصور الجديدة لمجموعة جديدة', current.message)
  const now = Date.now()
  results.forEach((r) => {
    collection.images.push({
      id: r.requestId,
      prompt,
      model: IMAGE_MODEL_LABEL,
      aspectRatio,
      path: r.path,
      width: r.width,
      height: r.height,
      credits: r.credits,
      createdAt: now,
      requestId: r.requestId
    })
  })
  const wr = writeCollectionFile(cwd, collection)
  if (!wr.ok) return { ok: false, message: wr.message }
  send('ui:focus', 'workbench:image')
  const first = results[0]
  const dimsText = first.width && first.height ? ` (${first.width}×${first.height})` : ''
  const note = failures.length ? ` (تعذر ${failures.length} صورة: ${failures.join('؛ ')})` : ''
  return {
    ok: true,
    message: `أُنشئت ${results.length} صورة وحُفظت في المشروع${dimsText} بخصم ${totalCharged} كريدت إجمالاً: ${results.map((r) => r.path).join('، ')}${note}`,
    images: results
  }
}

export async function quoteImage(): Promise<{ creditsPerImage: number | null; available: number | null; error?: string }> {
  try {
    const res = await callImageFunction({ action: 'quote' }, 20_000)
    if (res.status !== 200) return { creditsPerImage: null, available: null, error: `quote_${res.status}` }
    const price = Number(res.data.credits_per_image)
    const available = Number(res.data.available)
    return {
      creditsPerImage: Number.isSafeInteger(price) && price > 0 ? price : null,
      available: Number.isFinite(available) ? available : null
    }
  } catch {
    return { creditsPerImage: null, available: null, error: 'quote_unavailable' }
  }
}

const PHOTOS_DIR_REL = join('assets', 'photos')
const PHOTO_MAX_BYTES = 15 * 1024 * 1024
const PHOTO_ORIENTATIONS = ['landscape', 'portrait', 'square']

interface StockPhoto { url: string; width: number; height: number; alt: string; author: string; source: string; license: string; page: string }

function photoSlug(query: string): string {
  return query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'photo'
}

async function downloadPhoto(photo: StockPhoto, target: string): Promise<{ width: number; height: number }> {
  const res = await fetch(photo.url, { headers: { 'user-agent': 'Pilot/1.0 (+https://pilotdesktop.com)' }, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > PHOTO_MAX_BYTES) throw new Error('الملف أكبر من 15MB')
  const dims = imageDimensions(buf)
  if (!dims) throw new Error('الملف ليس صورة مقروءة')
  writeFileSync(target, buf)
  return { width: dims.w, height: dims.h }
}

export const imageTools: Tool[] = [
  {
    name: 'stock_photos',
    timeoutMs: 120_000,
    description:
      'Search free real photographs licensed for commercial use (Pixabay, with Openverse as fallback) and download the best matches straight into the project under assets/photos/. Use it for realistic photos of real-world subjects (products, places, food, people, interiors) instead of hand-written download scripts or scraping stock sites. Params: query (English keywords work best), count 1-8 (default 4), orientation (landscape | portrait | square, optional). Returns each saved project-relative path with its real pixel dimensions, the source page, author and license. Free: no credits charged.',
    schema: schema(
      {
        query: { type: 'string', minLength: 2, maxLength: 200, description: 'What the photos should show, in English keywords' },
        count: { type: 'integer', minimum: 1, maximum: 8, description: 'How many photos to save (default 4)' },
        orientation: { type: 'string', enum: PHOTO_ORIENTATIONS, description: 'Preferred photo shape (optional)' }
      },
      ['query']
    ),
    async run(i, ctx) {
      const query = String(i.query ?? '').trim()
      if (query.length < 2) return fail('حدّد query: كلمات تصف الصورة المطلوبة.')
      const count = Math.min(8, Math.max(1, Number.isInteger(i.count) ? Number(i.count) : 4))
      const orientation = PHOTO_ORIENTATIONS.includes(String(i.orientation)) ? String(i.orientation) : undefined
      const { accountAccessToken } = await import('../account')
      const token = await accountAccessToken()
      if (!token) return fail('stock_photos يحتاج تسجيل الدخول بحساب Pilot.')
      const res = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/nt-photos`, {
        method: 'POST',
        headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: 'Bear' + 'er ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ query, count: count + 2, orientation }),
        signal: AbortSignal.timeout(30_000)
      })
      const data = (await res.json().catch(() => null)) as { photos?: StockPhoto[]; provider?: string; error?: string; errors?: string[] } | null
      if (!res.ok || !data?.photos) return fail(`تعذّر البحث عن الصور (${res.status} ${data?.error ?? ''} ${(data?.errors ?? []).join(', ')}).`.trim())
      if (!data.photos.length) return fail(`لا توجد صور مطابقة لـ «${query}». جرّب كلمات إنجليزية أبسط أو أعم.`)
      const cwd = ctx.cwd()
      const dir = join(cwd, PHOTOS_DIR_REL)
      mkdirSync(dir, { recursive: true })
      const slug = photoSlug(query)
      const saved: string[] = []
      const failures: string[] = []
      let n = 1
      for (const photo of data.photos) {
        if (saved.length >= count) break
        while (existsSync(join(dir, `${slug}-${n}.jpg`))) n++
        const rel = join(PHOTOS_DIR_REL, `${slug}-${n}.jpg`).replace(/\\/g, '/')
        try {
          const dims = await downloadPhoto(photo, join(cwd, rel))
          saved.push(`- ${rel} (${dims.width}×${dims.height}) — ${photo.alt || query} — ${photo.author || 'unknown'} via ${photo.source}, ${photo.license} — ${photo.page}`)
          n++
        } catch (e) {
          failures.push(`${photo.url}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (!saved.length) return fail(`وُجدت صور لكن تعذّر تنزيلها:\n${failures.join('\n')}`)
      const note = failures.length ? `\nتعذّر تنزيل ${failures.length}: ${failures.join(' | ')}` : ''
      return ok(`حُفظت ${saved.length} صور حقيقية في المشروع (المصدر: ${data.provider}). راجعها بالقراءة قبل اعتمادها:\n${saved.join('\n')}${note}`)
    }
  },
  {
    name: 'generate_image',
    timeoutMs: 600_000,
    description:
      'Generate images with the built-in Pilot Image model and save them inside the project under generated/, recording each result in .agent/images.json (the same file the Stage Workbench Image gallery renders). The server reserves the per-image credit price before generating and settles only on success; a failed generation releases the reservation. Params: prompt (required), aspect_ratio (auto | 1:1 | 3:4 | 4:3 | 16:9 | 9:16 | 21:9, default 16:9), count 1-4 (each image charged separately), references (up to 5 project image paths to edit from or draw style from). Returns the saved project-relative paths, real pixel dimensions read from the files, and the credits actually charged.',
    schema: schema(
      {
        prompt: { type: 'string', minLength: 1, maxLength: MAX_PROMPT_CHARS, description: 'Text description of the image to generate' },
        aspect_ratio: { type: 'string', enum: IMAGE_ASPECTS, description: 'Output aspect ratio (default 16:9)' },
        count: { type: 'integer', minimum: 1, maximum: MAX_COUNT, description: 'How many images to generate (default 1, each charged separately)' },
        references: { type: 'array', items: { type: 'string' }, description: 'Up to 5 project-relative image paths to use as references for editing or style' }
      },
      ['prompt']
    ),
    async run(i, ctx) {
      const prompt = String(i.prompt ?? '').trim()
      if (!prompt) return fail('حدّد prompt: وصف الصورة المراد توليدها.')
      const cwd = ctx.cwd()
      const aspectRatio = String(i.aspect_ratio ?? '16:9')
      const count = Number(i.count ?? 1)
      const result = await generateImage({
        prompt,
        aspectRatio,
        count: Number.isInteger(count) ? count : 1,
        references: Array.isArray(i.references) ? (i.references as string[]) : undefined,
        cwd,
        onProgress: (stage, detail) => {
          ctx.setPhase('acting', detail)
          send('agent:event', { t: 'tool_progress', sessionId: ctx.sessionId, callId: ctx.callId ?? '', output: detail })
          void stage
        }
      })
      if (!result.ok) return fail(result.message)
      const images = result.images ?? []
      const first = images[0]
      const dims = first?.width && first?.height ? `، الأبعاد الفعلية ${first.width}×${first.height}` : ''
      const head = `وُلّدت الصورة وحُفظت في المشروع${dims}: ${images.map((r) => r.path).join('، ')}.`
      const cardImages = first?.dataUrl ? [{ mediaType: first.dataUrl.slice(5, first.dataUrl.indexOf(';')) || 'image/png', data: first.dataUrl.split(',')[1] ?? '' }] : undefined
      return ok(`${head}\n${result.message}`, cardImages)
    }
  },
  {
    name: 'image_quote',
    description:
      'Read the current per-image credit price and your available credit balance from the server, without generating anything and without charging. Use it to tell the user the exact cost before a generate_image call.',
    schema: schema({}),
    async run() {
      const q = await quoteImage()
      if (q.creditsPerImage === null) return fail('تعذّر قراءة سعر الصورة الحالي من الخادم — قد لا يكون خادم الصور مفعّلاً بعد أو لا توجد جلسة حساب.')
      return ok(`سعر الصورة الواحدة حالياً ${q.creditsPerImage} كريدت. رصيدك المتاح ${q.available ?? 'غير معروف'} كريدت.`)
    }
  },
  {
    name: 'image_collection',
    description:
      'Read the shared image collection at .agent/images.json — the same file the Stage Workbench Image gallery renders: ids, prompts, model label, aspect ratio, project-relative paths under generated/, real pixel dimensions, credits charged per generation request, and creation times.',
    schema: schema({ action: { type: 'string', enum: ['read'], description: 'read returns the collection JSON' } }, ['action']),
    async run(i, ctx) {
      const action = String(i.action ?? '')
      if (action !== 'read') return fail('action يجب أن يكون read.')
      const r = readCollectionFile(ctx.cwd())
      if (r.state === 'ok') return ok(JSON.stringify(r.value, null, 2))
      if (r.state === 'missing') return ok(r.message)
      return fail(r.message)
    }
  }
]

export function generatedFileName(abs: string): string {
  return basename(abs)
}
