import { inferModel } from '../../shared/models'
import type { ModelInfo } from '../../shared/types'

export const KILO_TOOL_AGENT_ID = 'kilo:tool'
export const KILO_TOOL_PROVIDER_ID = 'local_kilo_tool'
export const KILO_TOOL_NAME = 'Kilo Code'
export const KILO_GATEWAY_BASE_URL = 'https://ai-gateway.kilo.ai/api/v1'
export const KILO_GATEWAY_CATALOG_URL = 'https://ai-gateway.kilo.ai/api/v1/models'

export interface CatalogMeta {
  contextWindow?: number
  maxOutput?: number
  vision?: boolean
  tools?: boolean
}

type Rec = Record<string, unknown>
const MAX_CATALOG_ENTRIES = 2000
const MAX_LIMIT = 16_777_216
const ID_PATTERN = /^~?[A-Za-z0-9][A-Za-z0-9._\-/@:]*$/
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {})
const positive = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_LIMIT) : undefined
}
const clampLimit = (v: number | undefined): number | undefined => (v !== undefined && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_LIMIT) : undefined)
const cleanId = (v: unknown): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s.length >= 1 && s.length <= 200 && ID_PATTERN.test(s) ? s : ''
}

export function kiloShortId(fullId: string): string {
  const s = typeof fullId === 'string' ? fullId.trim() : ''
  return s.startsWith('kilo/') ? s.slice('kilo/'.length) : s
}

export function isFreeKiloModel(id: string): boolean {
  const short = kiloShortId(id)
  const lower = short.toLowerCase()
  return /:free$/i.test(short) || lower === 'kilo-auto/free' || lower === 'kilo-auto/small'
}

export function freeKiloModels(ids: string[]): string[] {
  const seen = new Set<string>()
  const free: string[] = []
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string' || seen.has(id)) continue
    seen.add(id)
    if (isFreeKiloModel(id)) free.push(id)
  }
  const autoIndex = free.findIndex((id) => kiloShortId(id).toLowerCase() === 'kilo-auto/free')
  if (autoIndex > 0) {
    const [auto] = free.splice(autoIndex, 1)
    free.unshift(auto)
  }
  return free
}

export function parseGatewayCatalog(text: string): Map<string, CatalogMeta> {
  const out = new Map<string, CatalogMeta>()
  try {
    const root = rec(JSON.parse(text))
    const list = Array.isArray(root.data) ? root.data : Array.isArray(root.models) ? root.models : []
    for (const item of list) {
      if (out.size >= MAX_CATALOG_ENTRIES) break
      const m = rec(item)
      const id = cleanId(m.id)
      if (!id || out.has(id)) continue
      const top = rec(m.top_provider)
      const arch = rec(m.architecture)
      const mods = rec(m.modalities)
      const pickInputs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 64) : [])
      const inputs = [...pickInputs(arch.input_modalities), ...pickInputs(mods.input)]
      out.set(id, {
        contextWindow: positive(m.context_length) ?? positive(m.contextWindow) ?? positive(rec(m.limit).context),
        maxOutput: positive(top.max_completion_tokens) ?? positive(m.max_tokens) ?? positive(top.max_output_tokens),
        vision: inputs.length ? inputs.some((x) => /image/i.test(x)) : undefined,
        tools: true
      })
    }
  } catch {}
  return out
}

export function kiloModelInfo(id: string, meta?: CatalogMeta): ModelInfo {
  const short = cleanId(kiloShortId(id))
  const inferred = inferModel(short)
  return {
    id: short,
    tools: (meta?.tools ?? true) && inferred.tools,
    vision: meta?.vision ?? inferred.vision,
    contextWindow: clampLimit(meta?.contextWindow) ?? inferred.contextWindow,
    maxOutput: clampLimit(meta?.maxOutput) ?? inferred.maxOutput,
    origin: 'catalog',
    cost: isFreeKiloModel(id) ? { input: 0, output: 0 } : undefined
  }
}
