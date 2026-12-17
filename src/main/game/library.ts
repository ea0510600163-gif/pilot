import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, posix, relative, resolve, sep } from 'path'
import { send } from '../bus'
import { inspectGlb, packGltf, type GlbReport } from './glb'
import catalog from './kaykitCatalog.json' with { type: 'json' }

export type LibrarySource = 'polyhaven' | 'kaykit'
export type LibraryKind = 'model' | 'character' | 'hdri' | 'texture'

export interface LibraryHit {
  id: string
  source: LibrarySource
  kind: LibraryKind
  name: string
  tags: string[]
  detail: string
}

export interface LedgerEntry {
  id: string
  source: LibrarySource
  kind: LibraryKind
  name: string
  path: string
  license: 'CC0-1.0'
  author: string
  url: string
  bytes: number
  addedAt: string
}

interface KayKitItem {
  id: string
  pack: string
  name: string
  kind: 'character' | 'animation' | 'prop'
  path: string
  bytes: number
  tags: string[]
}

interface KayKitPack {
  pack: string
  repo: string
  sha: string
  license: string
}

const KAYKIT = catalog as { owner: string; packs: KayKitPack[]; items: KayKitItem[] }
const PH_API = 'https://api.polyhaven.com'
const ALLOWED_HOSTS = new Set(['api.polyhaven.com', 'dl.polyhaven.org', 'raw.githubusercontent.com'])
const USER_AGENT = 'Pilot-GameStudio/1.0'
const INDEX_TTL_MS = 6 * 60 * 60 * 1000
const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024
const LEDGER_REL = join('.agent', 'assets.json')
export const RESOLUTIONS = ['1k', '2k', '4k'] as const
export type Resolution = (typeof RESOLUTIONS)[number]

const PH_TYPE: Record<'model' | 'hdri' | 'texture', string> = { model: 'models', hdri: 'hdris', texture: 'textures' }

type PhAsset = { name?: string; categories?: string[]; tags?: string[]; authors?: Record<string, string>; polycount?: number; dimensions?: number[] }
const phIndexCache = new Map<string, { at: number; data: Record<string, PhAsset> }>()

async function getBytes(url: string, signal: AbortSignal): Promise<Buffer> {
  const host = new URL(url).hostname
  if (!ALLOWED_HOSTS.has(host)) throw new Error(`refused download host ${host}`)
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_DOWNLOAD_BYTES) throw new Error(`${url} is ${declared} bytes, above the ${MAX_DOWNLOAD_BYTES} byte limit`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error(`${url} is above the ${MAX_DOWNLOAD_BYTES} byte limit`)
  return buf
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  return JSON.parse((await getBytes(url, signal)).toString('utf8')) as T
}

async function phIndex(kind: 'model' | 'hdri' | 'texture', signal: AbortSignal): Promise<Record<string, PhAsset>> {
  const hit = phIndexCache.get(kind)
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.data
  const data = await getJson<Record<string, PhAsset>>(`${PH_API}/assets?type=${PH_TYPE[kind]}`, signal)
  phIndexCache.set(kind, { at: Date.now(), data })
  return data
}

function tokens(s: string): string[] {
  return s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1)
}

function match(q: string, words: string[]): number {
  let best = 0
  for (const h of words) {
    if (h === q) return 3
    if (h.startsWith(q) || q.startsWith(h)) best = Math.max(best, 2)
    else if (h.includes(q)) best = Math.max(best, 1)
  }
  return best
}

function score(query: string[], name: string[], tags: string[]): number {
  let total = 0
  for (const q of query) {
    const best = Math.max(match(q, name) * 2, match(q, tags))
    if (!best) return 0
    total += best
  }
  return total
}

export async function searchLibrary(opts: { query: string; source?: LibrarySource; kind?: LibraryKind; limit: number; signal: AbortSignal }): Promise<LibraryHit[]> {
  const q = tokens(opts.query)
  const scored: Array<{ s: number; hit: LibraryHit }> = []
  if (opts.source !== 'polyhaven' && (!opts.kind || opts.kind === 'model' || opts.kind === 'character')) {
    for (const item of KAYKIT.items) {
      if (item.kind === 'animation') continue
      const kind: LibraryKind = item.kind === 'character' ? 'character' : 'model'
      if (opts.kind && opts.kind !== kind) continue
      const s = q.length ? score(q, tokens(item.name), [...item.tags, item.pack]) : 1
      if (s) scored.push({ s, hit: { id: `kaykit/${item.id}`, source: 'kaykit', kind, name: item.name, tags: item.tags, detail: `KayKit ${item.pack}, stylized low-poly${kind === 'character' ? ', rigged with ~76 animation clips' : ''}` } })
    }
  }
  if (opts.source !== 'kaykit') {
    const kinds = (opts.kind ? [opts.kind] : ['model', 'hdri', 'texture']).filter((k): k is 'model' | 'hdri' | 'texture' => k !== 'character')
    for (const kind of kinds) {
      const index = await phIndex(kind, opts.signal)
      for (const [slug, a] of Object.entries(index)) {
        const s = q.length ? score(q, [...tokens(slug), ...tokens(a.name ?? '')], [...(a.tags ?? []), ...(a.categories ?? [])].flatMap(tokens)) : 1
        if (!s) continue
        const dims = Array.isArray(a.dimensions) && a.dimensions.length === 3 ? ` ${a.dimensions.map((d) => (d / 1000).toFixed(2)).join('×')}m` : ''
        const poly = typeof a.polycount === 'number' ? ` ${a.polycount} polys` : ''
        scored.push({ s, hit: { id: `polyhaven/${slug}`, source: 'polyhaven', kind, name: a.name ?? slug, tags: [...(a.categories ?? []), ...(a.tags ?? [])].slice(0, 8), detail: `Poly Haven ${kind}, photoreal${poly}${dims}` } })
      }
    }
  }
  return scored.sort((a, b) => b.s - a.s || a.hit.name.localeCompare(b.hit.name)).slice(0, opts.limit).map((x) => x.hit)
}

export function insideRoot(root: string, rel: string): string {
  const abs = resolve(root, rel)
  const r = relative(root, abs)
  if (r === '..' || r.startsWith(`..${sep}`) || resolve(r) === r) throw new Error(`path escapes the game folder: ${rel}`)
  return abs
}

function writeFileAtomic(abs: string, data: Buffer | string): void {
  mkdirSync(dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, data)
    renameSync(tmp, abs)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

export function readLedger(cwd: string): LedgerEntry[] {
  const file = join(cwd, LEDGER_REL)
  if (!existsSync(file)) return []
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { assets?: unknown }
  if (!Array.isArray(parsed.assets)) throw new Error(`${file} has no assets array`)
  return parsed.assets as LedgerEntry[]
}

function recordLedger(cwd: string, entry: LedgerEntry): void {
  const assets = readLedger(cwd).filter((a) => a.id !== entry.id || a.path !== entry.path)
  assets.push(entry)
  writeFileAtomic(join(cwd, LEDGER_REL), JSON.stringify({ assets }, null, 2))
}

export interface FetchedAsset {
  entry: LedgerEntry
  gamePath: string
  files: string[]
  report: GlbReport | null
}

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

export async function fetchAsset(opts: { cwd: string; gameDir: string; id: string; resolution: Resolution; signal: AbortSignal }): Promise<FetchedAsset> {
  const cwd = resolve(opts.cwd)
  const gameRoot = insideRoot(cwd, opts.gameDir || '.')
  const [source, ...rest] = opts.id.split('/')
  const now = new Date().toISOString()
  const finish = (kind: LibraryKind, name: string, gameRel: string, files: string[], bytes: number, author: string, url: string, report: GlbReport | null): FetchedAsset => {
    const projectRel = toPosix(relative(cwd, join(gameRoot, gameRel)))
    const entry: LedgerEntry = { id: opts.id, source: source as LibrarySource, kind, name, path: projectRel, license: 'CC0-1.0', author, url, bytes, addedAt: now }
    recordLedger(cwd, entry)
    send('fs:changed', Date.now())
    return { entry, gamePath: toPosix(gameRel), files, report }
  }
  if (source === 'kaykit') {
    const itemId = rest.join('/')
    const item = KAYKIT.items.find((i) => i.id === itemId)
    if (!item) throw new Error(`unknown KayKit asset ${opts.id}; search with game_library action=search source=kaykit`)
    const pack = KAYKIT.packs.find((p) => p.pack === item.pack)
    if (!pack) throw new Error(`catalog is missing pack ${item.pack}`)
    const base = `https://raw.githubusercontent.com/${KAYKIT.owner}/${pack.repo}/${pack.sha}/`
    const fileUrl = base + item.path.split('/').map(encodeURIComponent).join('/')
    const glb = item.path.toLowerCase().endsWith('.glb')
      ? await getBytes(fileUrl, opts.signal)
      : await packGltf(JSON.parse((await getBytes(fileUrl, opts.signal)).toString('utf8')), (uri) => getBytes(base + posix.join(posix.dirname(item.path), uri).split('/').map(encodeURIComponent).join('/'), opts.signal))
    const report = inspectGlb(glb)
    const gameRel = join('assets', 'models', 'kaykit', item.pack, `${item.name.toLowerCase()}.glb`)
    writeFileAtomic(insideRoot(gameRoot, gameRel), glb)
    return finish(item.kind === 'character' ? 'character' : 'model', item.name, gameRel, [toPosix(gameRel)], glb.length, 'Kay Lousberg (KayKit)', `https://github.com/${KAYKIT.owner}/${pack.repo}`, report)
  }
  if (source === 'polyhaven') {
    const slug = rest.join('/')
    if (!/^[A-Za-z0-9_-]+$/.test(slug)) throw new Error(`invalid Poly Haven id ${opts.id}`)
    const files = await getJson<Record<string, Record<string, Record<string, { url: string; size?: number; include?: Record<string, { url: string }> }>>>>(`${PH_API}/files/${slug}`, opts.signal)
    const info = await getJson<{ name?: string; type?: number; authors?: Record<string, string> }>(`${PH_API}/info/${slug}`, opts.signal)
    const author = Object.keys(info.authors ?? {}).join(', ') || 'Poly Haven'
    const name = info.name ?? slug
    const page = `https://polyhaven.com/a/${slug}`
    const pick = <T>(byRes: Record<string, T> | undefined): T => {
      const r = byRes?.[opts.resolution] ?? byRes?.['1k']
      if (!r) throw new Error(`${slug} has no ${opts.resolution} files`)
      return r
    }
    if (info.type === 0) {
      const hdr = pick(files.hdri)['hdr']
      if (!hdr) throw new Error(`${slug} has no .hdr file`)
      const data = await getBytes(hdr.url, opts.signal)
      const gameRel = join('assets', 'hdri', `${slug}_${opts.resolution}.hdr`)
      writeFileAtomic(insideRoot(gameRoot, gameRel), data)
      return finish('hdri', name, gameRel, [toPosix(gameRel)], data.length, author, page, null)
    }
    if (info.type === 1) {
      const maps: Array<[string, string]> = [['Diffuse', 'color'], ['nor_gl', 'normal'], ['arm', 'arm'], ['Rough', 'roughness'], ['AO', 'ao']]
      const written: string[] = []
      let bytes = 0
      for (const [key, label] of maps) {
        const jpg = files[key]?.[opts.resolution]?.['jpg'] ?? files[key]?.['1k']?.['jpg']
        if (!jpg) continue
        if ((label === 'roughness' || label === 'ao') && written.some((w) => w.endsWith('_arm.jpg'))) continue
        const data = await getBytes(jpg.url, opts.signal)
        const gameRel = join('assets', 'textures', slug, `${slug}_${label}.jpg`)
        writeFileAtomic(insideRoot(gameRoot, gameRel), data)
        written.push(toPosix(gameRel))
        bytes += data.length
      }
      if (!written.length) throw new Error(`${slug} has no texture maps`)
      return finish('texture', name, join('assets', 'textures', slug), written, bytes, author, page, null)
    }
    const gltf = pick(files.gltf)['gltf']
    if (!gltf?.include) throw new Error(`${slug} has no glTF download`)
    const include = gltf.include
    const json = await getJson<Record<string, unknown>>(gltf.url, opts.signal)
    const glb = await packGltf(json, (uri) => {
      const ref = include[uri]
      if (!ref) throw new Error(`${slug} references ${uri} which Poly Haven does not list`)
      return getBytes(ref.url, opts.signal)
    })
    const report = inspectGlb(glb)
    const gameRel = join('assets', 'models', 'polyhaven', `${slug}.glb`)
    writeFileAtomic(insideRoot(gameRoot, gameRel), glb)
    return finish('model', name, gameRel, [toPosix(gameRel)], glb.length, author, page, report)
  }
  throw new Error(`unknown source in ${opts.id}; ids look like polyhaven/<slug> or kaykit/<pack>/<name>`)
}

export function describeReport(r: GlbReport): string {
  const kb = (b: number): string => (b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`)
  const lines = [
    `size ${kb(r.bytes)}, ${r.triangles} triangles, ${r.vertices} vertices, ${r.meshInstances} mesh instances, ${r.materials} materials, ${r.textures} textures (${r.images.map((i) => `${i.mime} ${kb(i.bytes)}`).join(', ') || 'none'})`,
    r.bounds ? `bounds in model units: size ${r.bounds.size.join(' × ')} (x × y × z), min [${r.bounds.min.join(', ')}], max [${r.bounds.max.join(', ')}]` : 'bounds: no position data',
    `skinned: ${r.skinned ? 'yes' : 'no'}; animations: ${r.animations.length}${r.animations.length ? ` — ${r.animations.map((a) => `${a.name} (${a.seconds}s)`).join(', ')}` : ''}`
  ]
  if (r.extensionsRequired.length) lines.push(`extensionsRequired: ${r.extensionsRequired.join(', ')}`)
  return lines.join('\n')
}
