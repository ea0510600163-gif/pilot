import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.cwd(), 'assets', 'game-stock')
const MANIFEST = join(OUT, 'manifest.json')
const CONCURRENCY = 2

async function fetchRetry(url, opts) {
  let lastStatus = 0
  for (let attempt = 0; attempt < 7; attempt++) {
    const res = await fetch(url, opts)
    if (res.ok) return res
    lastStatus = res.status
    if (res.status !== 429 && res.status < 500) return res
    const retryAfter = Number(res.headers.get('retry-after') ?? '')
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(60000, 1500 * 2 ** attempt)
    console.warn('retry', url.slice(0, 80), res.status, 'waiting', Math.round(wait / 1000), 's')
    await new Promise((r) => setTimeout(r, wait))
  }
  throw new Error(`fetch failed ${lastStatus}: ${url}`)
}
const MAX_MODEL_BYTES = 6 * 1024 * 1024
const UA = { headers: { 'user-agent': 'Mozilla/5.0' } }

const BUNDLES = [
  { slug: 'Ultimate-Food-Pack-h3WC1gyRb4', category: 'food', label: 'Quaternius — Ultimate Food Pack' },
  { slug: 'Ultimate-House-Interior-Pack-2SXnFbwFzm', category: 'furniture', label: 'Quaternius — Ultimate House Interior Pack' },
  { slug: 'Cars-Bundle-FE5IWe6OMk', category: 'vehicle', label: 'Quaternius — Cars Bundle' },
  { slug: 'Ultimate-Space-Kit-YWh743lqGX', category: 'space', label: 'Quaternius — Ultimate Space Kit' },
  { slug: 'City-Kit-0CkvGrBJ0u', category: 'building', label: 'Kenney — City Kit' }
]

function sanitizeIdPart(raw, max = 60) {
  return String(raw ?? '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, max)
    .replace(/-+$/g, '')
}

function glbInfo(buf) {
  try {
    if (buf.subarray(0, 4).toString() !== 'glTF') return null
    const jsonLen = buf.readUInt32LE(12)
    const jsonType = buf.subarray(16, 20).toString('latin1')
    if (jsonType !== 'JSON' || jsonLen <= 0 || 20 + jsonLen > buf.length) return null
    const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
    return {
      animations: Array.isArray(json.animations) ? json.animations.map((a) => String(a?.name ?? '')).filter(Boolean) : [],
      rigged: Array.isArray(json.skins) && json.skins.length > 0
    }
  } catch {
    return null
  }
}

function parseModelPage(html, ppSlug) {
  const h1 = /<h1[^>]*>([^<]+)<\/h1>/.exec(html)?.[1]?.trim()
  const ogTitle = /property="og:title" content="([^"]+)"/.exec(html)?.[1] ?? ''
  const author = /Free Model By (.+)$/.exec(ogTitle)?.[1]?.trim() ?? /Free 3D Model By ([^-]+)- Poly Pizza/.exec(html)?.[1]?.trim() ?? ''
  const name = h1 || ogTitle.replace(/\s*-\s*Free (3D )?Model By.*$/, '').trim() || ppSlug
  const license = /"Licence":"([^"]+)"/.exec(html)?.[1] ?? /Public Domain \(CC0\)/.exec(html)?.[0] ?? ''
  const glbUrl = /(https:\/\/static\.poly\.pizza\/[0-9a-f-]+\.glb)/.exec(html)?.[1] ?? null
  return { name, author, license, glbUrl }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return results
}

const existing = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const seenIds = new Set(existing.map((e) => e.id))
const jobs = []
let failed = 0

for (const bundle of BUNDLES) {
  const res = await fetchRetry(`https://poly.pizza/bundle/${bundle.slug}`, UA)
  if (!res.ok) { console.warn('bundle fetch failed', bundle.slug, res.status); failed++; continue }
  const html = await res.text()
  const slugs = [...new Set([...html.matchAll(/\/m\/([A-Za-z0-9_-]+)/g)].map((m) => m[1]))]
  console.log(bundle.label, '->', slugs.length, 'models')
  for (const ppSlug of slugs) jobs.push({ bundle, ppSlug })
}

const added = await mapLimit(jobs, CONCURRENCY, async (job) => {
  const { bundle, ppSlug } = job
  try {
    const res = await fetchRetry(`https://poly.pizza/m/${ppSlug}`, UA)
    if (!res.ok) { console.warn('model page failed', ppSlug, res.status); failed++; return null }
    const info = parseModelPage(await res.text(), ppSlug)
    if (!info.license.includes('CC0')) { console.warn('non-CC0 model skipped:', ppSlug, info.name, info.license, 'bundle', bundle.slug); failed++; return null }
    if (!info.glbUrl) { console.warn('no glb url for model:', ppSlug, info.name); failed++; return null }
    const base = sanitizeIdPart(info.name) || 'model'
    const id = `${base}-${ppSlug.toLowerCase()}`
    if (seenIds.has(id)) return null
    seenIds.add(id)
    const dir = join(OUT, bundle.category)
    mkdirSync(dir, { recursive: true })
    const file = `${id}.glb`
    const target = join(dir, file)
    let buf
    if (existsSync(target)) {
      buf = readFileSync(target)
      if (buf.subarray(0, 4).toString() !== 'glTF') buf = null
    }
    if (!buf) {
      const r = await fetchRetry(info.glbUrl)
      if (!r.ok) { console.warn('glb download failed', ppSlug, r.status); failed++; return null }
      buf = Buffer.from(await r.arrayBuffer())
      if (buf.subarray(0, 4).toString() !== 'glTF') { console.warn('bad magic', ppSlug); failed++; return null }
      if (buf.length > MAX_MODEL_BYTES) { console.warn('model over size cap skipped:', ppSlug, info.name, buf.length); failed++; return null }
      writeFileSync(target, buf)
    }
    const meta = glbInfo(buf)
    if (!meta) { console.warn('unparseable glb:', ppSlug, info.name); failed++; return null }
    return {
      id,
      name: info.name,
      category: bundle.category,
      file,
      rigged: meta.rigged,
      animations: meta.animations,
      license: 'CC0 1.0',
      source: info.author ? `Poly Pizza — ${info.author} (${bundle.label})` : `Poly Pizza — ${bundle.label}`,
      bytes: buf.length
    }
  } catch (e) {
    console.warn('model error', ppSlug, String(e?.message ?? e))
    failed++
    return null
  }
})

const fresh = added.filter(Boolean)
if (failed > 0) {
  console.error(`polypizza stock incomplete: ${failed} failure(s), ${fresh.length} models ready — manifest NOT updated; rerun to resume`)
  process.exit(1)
}
const merged = [...existing, ...fresh.map(({ bytes, ...rest }) => rest)]
writeFileSync(MANIFEST, JSON.stringify(merged, null, 1), 'utf8')
const byCat = {}
for (const e of merged) byCat[e.category] = (byCat[e.category] ?? 0) + 1
const addedMb = fresh.reduce((a, f) => a + f.bytes, 0) / 1024 / 1024
console.log(`stock now: ${merged.length} models (+${fresh.length}, ${addedMb.toFixed(1)} MB)`, JSON.stringify(byCat))
