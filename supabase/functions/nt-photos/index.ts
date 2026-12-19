import { env, json, preflight } from '../_shared/util.ts'
import { verifiedUser } from '../_shared/billing.ts'

type Orientation = 'landscape' | 'portrait' | 'square'

interface Photo {
  url: string
  width: number
  height: number
  alt: string
  author: string
  source: 'pixabay' | 'openverse'
  license: string
  page: string
}

interface Video extends Photo {
  id: number
  duration: number
  size: number
}

const UA = 'Pilot/1.0 (+https://pilotdesktop.com)'
const MAX_RESULTS = 12
const PIXABAY_LICENSE = 'Pixabay Content License'
const VIDEO_CACHE_MS = 24 * 60 * 60 * 1000
const VIDEO_SIZE_LIMIT = 80 * 1024 * 1024
const videoCache = new Map<string, { expires: number; result: Promise<Video[]> }>()

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function fitsOrientation(p: Pick<Photo, 'width' | 'height'>, orientation: Orientation | ''): boolean {
  if (!orientation || !p.width || !p.height) return true
  const r = p.width / p.height
  return orientation === 'landscape' ? r > 1.15 : orientation === 'portrait' ? r < 0.87 : r >= 0.87 && r <= 1.15
}

async function pixabayVideos(key: string, query: string): Promise<Video[]> {
  const url = new URL('https://pixabay.com/api/videos/')
  url.searchParams.set('key', key)
  url.searchParams.set('q', query)
  url.searchParams.set('video_type', 'film')
  url.searchParams.set('safesearch', 'true')
  url.searchParams.set('per_page', '30')
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`pixabay_${res.status}`)
  const data = (await res.json()) as { hits?: Array<Record<string, unknown> & { videos?: Record<string, Record<string, unknown>> }> }
  return (data.hits ?? []).flatMap((hit) => {
    const id = num(hit.id)
    const duration = num(hit.duration)
    const page = str(hit.pageURL)
    const renditions = hit.videos ?? {}
    const stream = ['medium', 'large', 'small', 'tiny'].map((quality) => renditions[quality]).find((item) =>
      item && str(item.url) && num(item.width) > 0 && num(item.height) > 0 && num(item.size) > 0 && num(item.size) <= VIDEO_SIZE_LIMIT)
    if (!id || !duration || !page || !stream) return []
    return [{
      id, duration, page, url: str(stream.url), width: num(stream.width), height: num(stream.height), size: num(stream.size),
      alt: str(hit.tags), author: str(hit.user), source: 'pixabay', license: PIXABAY_LICENSE
    }]
  })
}

async function cachedVideos(key: string, query: string): Promise<Video[]> {
  const now = Date.now()
  const cached = videoCache.get(query)
  if (cached && cached.expires > now) return cached.result
  for (const [id, value] of videoCache) if (value.expires <= now) videoCache.delete(id)
  if (videoCache.size >= 512) throw new Error('search_capacity_reached')
  const result = pixabayVideos(key, query)
  videoCache.set(query, { expires: now + VIDEO_CACHE_MS, result })
  try {
    return await result
  } catch (error) {
    videoCache.delete(query)
    throw error
  }
}

async function pixabay(key: string, query: string, orientation: Orientation | '', count: number): Promise<Photo[]> {
  const url = new URL('https://pixabay.com/api/')
  url.searchParams.set('key', key)
  url.searchParams.set('q', query.slice(0, 100))
  url.searchParams.set('image_type', 'photo')
  url.searchParams.set('safesearch', 'true')
  url.searchParams.set('per_page', String(Math.max(3, count)))
  if (orientation === 'landscape') url.searchParams.set('orientation', 'horizontal')
  if (orientation === 'portrait') url.searchParams.set('orientation', 'vertical')
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`pixabay_${res.status}`)
  const data = (await res.json()) as { hits?: Record<string, unknown>[] }
  return (data.hits ?? []).map((h) => ({
    url: str(h.largeImageURL) || str(h.webformatURL),
    width: num(h.imageWidth),
    height: num(h.imageHeight),
    alt: str(h.tags),
    author: str(h.user),
    source: 'pixabay' as const,
    license: 'Pixabay Content License (free for commercial use, no attribution required)',
    page: str(h.pageURL)
  })).filter((p) => p.url)
}

async function openverse(query: string, orientation: Orientation | '', count: number): Promise<Photo[]> {
  const url = new URL('https://api.openverse.org/v1/images/')
  url.searchParams.set('q', query.slice(0, 200))
  url.searchParams.set('license_type', 'commercial')
  url.searchParams.set('mature', 'false')
  url.searchParams.set('page_size', String(Math.min(20, Math.max(6, count * 3))))
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`openverse_${res.status}`)
  const data = (await res.json()) as { results?: Record<string, unknown>[] }
  return (data.results ?? []).map((r) => ({
    url: str(r.url),
    width: num(r.width),
    height: num(r.height),
    alt: str(r.title),
    author: str(r.creator),
    source: 'openverse' as const,
    license: `CC ${str(r.license).toUpperCase()} ${str(r.license_version)}`.trim(),
    page: str(r.foreign_landing_url)
  })).filter((p) => p.url && p.width >= 700 && fitsOrientation(p, orientation))
}

Deno.serve(async (req: Request): Promise<Response> => {
  const pre = preflight(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  let body: Record<string, unknown> = {}
  try { body = (await req.json()) as Record<string, unknown> } catch { return json({ error: 'bad_request', message: 'JSON body required' }, 400) }
  const query = str(body.query).trim()
  if (!query) return json({ error: 'bad_request', message: 'query required' }, 400)
  const rawOrientation = str(body.orientation)
  const orientation: Orientation | '' = rawOrientation === 'landscape' || rawOrientation === 'portrait' || rawOrientation === 'square' ? rawOrientation : ''
  const count = Math.min(MAX_RESULTS, Math.max(1, Math.trunc(num(body.count)) || 6))

  const key = env('PIXABAY_API_KEY')
  if (body.kind === 'video') {
    try {
      if (!await verifiedUser(req)) return json({ error: 'unauthorized' }, 401)
      if (!key) return json({ error: 'pixabay_not_configured' }, 503)
      const videos = (await cachedVideos(key, query.slice(0, 100).replace(/\s+/g, ' ').toLowerCase()))
        .filter((video) => fitsOrientation(video, orientation))
      return json({ videos: videos.slice(0, count), provider: 'pixabay' })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      return json({ error: /^(?:pixabay_\d{3}|search_capacity_reached|auth_service_unavailable)$/.test(code) ? code : 'video_search_failed' }, 502)
    }
  }
  const errors: string[] = []
  if (key) {
    try {
      const photos = await pixabay(key, query, orientation, count)
      if (photos.length) return json({ photos: photos.slice(0, count), provider: 'pixabay' })
    } catch (e) {
      errors.push(String(e instanceof Error ? e.message : e))
    }
  }
  try {
    const photos = await openverse(query, orientation, count)
    return json({ photos: photos.slice(0, count), provider: 'openverse', errors })
  } catch (e) {
    errors.push(String(e instanceof Error ? e.message : e))
    return json({ error: 'providers_unavailable', errors }, 502)
  }
})
