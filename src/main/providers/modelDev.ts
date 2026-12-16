import { OPENCODE_GO_BASE_URL } from '../../shared/catalogs'
import { metaFromItem } from '../../shared/modelMeta'
import type { ModelInfo } from '../../shared/types'

const DEV_URL = 'https://models.dev/api.json'
const TTL = 10 * 60_000
const MAX_BODY_CHARS = 32_000_000
const PATCH_WAIT_MS = 5_000
const MAX_SANE_TOKENS = 10_000_000
const MAX_SANE_PRICE = 1_000_000

const normBase = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, '').toLowerCase()

let cache: { at: number; items: Map<string, Map<string, unknown>> } | null = null
let inflight: Promise<Map<string, Map<string, unknown>>> | null = null

async function devItems(): Promise<Map<string, Map<string, unknown>>> {
  if (cache && Date.now() - cache.at < TTL) return cache.items
  if (inflight) return inflight
  inflight = fetchDevItems()
    .catch((e) => {
      if (cache) return cache.items
      throw e
    })
    .finally(() => { inflight = null })
  return inflight
}

async function readCatalogJson(res: Response): Promise<unknown> {
  if (!res.body) throw new Error('بنية غير متوقعة من models.dev')
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += dec.decode(value, { stream: true })
      if (text.length > MAX_BODY_CHARS) throw new Error('تجاوز كتالوج models.dev الحد الأقصى للحجم')
    }
    text += dec.decode()
  } finally {
    try { await reader.cancel() } catch {}
    try { reader.releaseLock() } catch {}
  }
  return JSON.parse(text) as unknown
}

async function fetchDevItems(): Promise<Map<string, Map<string, unknown>>> {
  const res = await fetch(DEV_URL, { headers: { 'user-agent': 'NT-Studio/1.0' }, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j = await readCatalogJson(res)
  const top = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null
  if (!top) throw new Error('بنية غير متوقعة من models.dev')
  const items = new Map<string, Map<string, unknown>>()
  for (const [pid, pv] of Object.entries(top)) {
    const prov = pv && typeof pv === 'object' && !Array.isArray(pv) ? (pv as Record<string, unknown>) : null
    if (!prov) continue
    const list = prov['models'] && typeof prov['models'] === 'object' && !Array.isArray(prov['models']) ? (prov['models'] as Record<string, unknown>) : null
    if (!list) continue
    const byId = new Map<string, unknown>()
    for (const [mid, item] of Object.entries(list)) if (item && typeof item === 'object') byId.set(mid, item)
    if (byId.size) items.set(pid, byId)
  }
  cache = { at: Date.now(), items }
  return items
}

function clampPatch(patch: Partial<ModelInfo>): void {
  if (typeof patch.contextWindow === 'number') patch.contextWindow = Math.min(patch.contextWindow, MAX_SANE_TOKENS)
  if (typeof patch.maxOutput === 'number') patch.maxOutput = Math.min(patch.maxOutput, MAX_SANE_TOKENS)
  if (patch.cost) {
    patch.cost = {
      input: Math.min(patch.cost.input, MAX_SANE_PRICE),
      output: Math.min(patch.cost.output, MAX_SANE_PRICE),
      ...(patch.cost.cacheRead !== undefined ? { cacheRead: Math.min(patch.cost.cacheRead, MAX_SANE_PRICE) } : {}),
      ...(patch.cost.cacheWrite !== undefined ? { cacheWrite: Math.min(patch.cost.cacheWrite, MAX_SANE_PRICE) } : {})
    }
  }
}

export async function devPatches(baseUrl: string): Promise<Map<string, Partial<ModelInfo>>> {
  const key = normBase(baseUrl) === OPENCODE_GO_BASE_URL ? 'opencode-go' : undefined
  const out = new Map<string, Partial<ModelInfo>>()
  if (!key) return out
  let items: Map<string, Map<string, unknown>> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    items = await Promise.race([
      devItems(),
      new Promise<null>((res) => { timer = setTimeout(() => res(null), PATCH_WAIT_MS) })
    ])
  } catch {
    return out
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (!items) return out
  const byId = items.get(key)
  if (!byId) return out
  for (const [id, item] of byId) {
    const patch = metaFromItem(item)
    if (Object.keys(patch).length) {
      clampPatch(patch)
      out.set(id, patch)
    }
  }
  return out
}
