import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'game', 'kaykitCatalog.json')
const OWNER = 'KayKit-Game-Assets'
const HEADERS = { 'user-agent': 'pilot-kaykit-catalog', accept: 'application/vnd.github+json' }

async function api(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: HEADERS })
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`)
  return res.json()
}

function packSlug(repo) {
  return repo.replace(/^KayKit-/, '').replace(/-\d+(\.\d+)*$/, '').replace(/^(Character-Pack-|Bits-)/, '').toLowerCase()
}

function words(s) {
  return s.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).map((w) => w.toLowerCase()).filter((w) => w.length > 1)
}

const repos = (await api(`/users/${OWNER}/repos?per_page=100`)).map((r) => r.name).filter((n) => n.startsWith('KayKit-')).sort()
const packs = []
const items = []
for (const repo of repos) {
  const sha = (await api(`/repos/${OWNER}/${repo}/commits/HEAD`)).sha
  const tree = await api(`/repos/${OWNER}/${repo}/git/trees/${sha}?recursive=1`)
  const license = tree.tree.find((t) => /^license/i.test(t.path))
  if (!license) {
    console.warn(`skip ${repo}: no license file`)
    continue
  }
  const files = tree.tree.filter((t) => t.type === 'blob' && /\.(glb|gltf)$/i.test(t.path) && !/\/(fbx|obj|blend)\//i.test(t.path))
  const byBase = new Map()
  for (const f of files) {
    const base = f.path.replace(/\.(glb|gltf)$/i, '')
    const prev = byBase.get(base)
    if (!prev || /\.glb$/i.test(f.path)) byBase.set(base, f)
  }
  const pack = packSlug(repo)
  packs.push({ pack, repo, sha, license: license.path })
  for (const f of byBase.values()) {
    const name = f.path.split('/').pop().replace(/(\.(glb|gltf))+$/i, '')
    const kind = /\/characters?\//i.test(f.path) ? 'character' : /\/animations?\//i.test(f.path) ? 'animation' : 'prop'
    const id = `${pack}/${name.toLowerCase()}`
    if (items.some((i) => i.id === id)) continue
    items.push({ id, pack, name, kind, path: f.path, bytes: f.size ?? 0, tags: [...new Set([...words(name), ...words(pack)])] })
  }
}
writeFileSync(OUT, JSON.stringify({ owner: OWNER, packs, items }) + '\n')
console.log(`wrote ${items.length} items from ${packs.length} packs to ${OUT}`)
