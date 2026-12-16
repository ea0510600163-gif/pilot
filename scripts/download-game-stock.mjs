import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.cwd(), 'assets', 'game-stock')
const CONCURRENCY = 8
const MAX_MODEL_BYTES = 8 * 1024 * 1024

function categoryFor(pack) {
  const name = String(pack.name ?? '')
  if (/insect/i.test(name)) return 'insect'
  if (/nature kit/i.test(name)) return 'nature'
  if (/minion|character pack/i.test(name)) return 'character'
  if (/animal|bird|dinosaur/i.test(name)) return 'animal'
  return null
}

function safeModelId(raw) {
  const id = String(raw ?? '')
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  if (!id || id.length > 100 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) return null
  return id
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

const res = await fetch('https://gobkit.com/api/free')
if (!res.ok) throw new Error(`api/free HTTP ${res.status}`)
const data = await res.json()
const packs = data.packs ?? []
if (!packs.length) throw new Error('api/free returned no packs')

const jobs = []
const seenIds = new Set()
let totalBytes = 0
let failed = 0

for (const pack of packs) {
  const category = categoryFor(pack)
  if (!category) {
    console.warn('no category mapping for pack (aborting so nothing is silently dropped):', pack.id, pack.name)
    failed++
    continue
  }
  for (const m of pack.models ?? []) {
    const safeId = safeModelId(m.id)
    if (!safeId) { console.warn('unsafe model id skipped:', m.id); failed++; continue }
    if (seenIds.has(safeId)) { console.warn('duplicate model id across packs (aborting this model):', safeId, 'in', pack.id); failed++; continue }
    seenIds.add(safeId)
    let modelUrl
    try { modelUrl = new URL(String(m.url ?? '')) } catch { console.warn('unsafe model url skipped:', m.id); failed++; continue }
    if (modelUrl.protocol !== 'https:') { console.warn('non-https model url skipped:', m.id); failed++; continue }
    if (typeof m.license !== 'string' || !m.license.includes('CC0')) { console.warn('non-CC0 model skipped:', m.id, m.license); failed++; continue }
    if (String(m.format ?? 'glb').toLowerCase() !== 'glb') { console.warn('non-glb model skipped:', m.id, m.format); failed++; continue }
    jobs.push({ pack, category, m, safeId, modelUrl })
  }
}

const manifest = await mapLimit(jobs, CONCURRENCY, async (job) => {
  const { pack, category, m, safeId, modelUrl } = job
  const dir = join(OUT, category)
  mkdirSync(dir, { recursive: true })
  const file = `${safeId}.glb`
  const target = join(dir, file)
  const validOnDisk = existsSync(target) && readFileSync(target).subarray(0, 4).toString() === 'glTF'
  if (!validOnDisk) {
    try {
      const r = await fetch(modelUrl.href)
      if (!r.ok) { console.warn('download failed', m.id, r.status); failed++; return null }
      const buf = Buffer.from(await r.arrayBuffer())
      if (buf.subarray(0, 4).toString() !== 'glTF') { console.warn('bad magic', m.id); failed++; return null }
      if (buf.length > MAX_MODEL_BYTES) { console.warn('model over size cap skipped:', m.id, buf.length); failed++; return null }
      writeFileSync(target, buf)
    } catch (e) {
      console.warn('download error', m.id, String(e?.message ?? e))
      failed++
      return null
    }
  }
  totalBytes += readFileSync(target).length
  return {
    id: safeId,
    name: m.name,
    category,
    file,
    rigged: !!m.rigged,
    animations: (m.animations ?? []).map((a) => String(a?.name ?? '')).filter(Boolean),
    license: 'CC0 1.0',
    source: `Gobkit — ${pack.name}`
  }
})

const clean = manifest.filter(Boolean)
if (failed > 0) {
  console.error(`stock download incomplete: ${failed} failure(s), ${clean.length} models ready — refusing to publish partial manifest as complete`)
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })
const MANIFEST = join(OUT, 'manifest.json')
let preserved = []
const prevById = new Map()
try {
  for (const e of JSON.parse(readFileSync(MANIFEST, 'utf8'))) {
    if (String(e?.source ?? '').startsWith('Gobkit')) prevById.set(e.id, e)
    else preserved.push(e)
  }
} catch {}
const merged = [
  ...clean.map((e) => ({ ...e, description: prevById.get(e.id)?.description, tags: prevById.get(e.id)?.tags })),
  ...preserved
]
writeFileSync(MANIFEST, JSON.stringify(merged, null, 1), 'utf8')
const byCat = {}
for (const e of merged) byCat[e.category] = (byCat[e.category] ?? 0) + 1
console.log(`stock: ${clean.length} Gobkit models across ${packs.length} packs (+${preserved.length} preserved)`, JSON.stringify(byCat), `${(totalBytes / 1024 / 1024).toFixed(1)} MB`)
