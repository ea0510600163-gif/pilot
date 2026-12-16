import { createHash } from 'node:crypto'
import type { LocalAgentModel, ModelInfo } from '../../shared/types'

export const DEEPAI_AGENT_ID = 'deepai_code'
export const DEEPAI_PROVIDER_ID = 'local_deepai_code'
export const DEEPAI_BASE_URL = 'https://api.deepai.org/deepai_code'
export const DEEPAI_LANE_VERSION = '9'
export const DEEPAI_KEY_PLACEHOLDER = '{apiKey}'

export interface DeepAiAccount {
  apiKey: string
  username: string
  isPro: boolean
}

export interface DeepAiEntry {
  id: string
  name: string
  reasoning: boolean
  vision: boolean
  contextWindow: number
  maxOutput: number
  free: boolean
}

const MAX_ENTRIES = 2000
const MAX_LIMIT = 16_777_216
const MAX_KEY_LENGTH = 4096
const ID_PATTERN = /^~?[A-Za-z0-9][A-Za-z0-9._\-/@:]*$/
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const positive = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_LIMIT) : 0
}
const cleanText = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('') : '')
const cleanId = (v: unknown): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s.length >= 1 && s.length <= 200 && ID_PATTERN.test(s) ? s : ''
}

export function parseDeepAiAccount(text: string): DeepAiAccount | null {
  try {
    const raw = record(JSON.parse(text))
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
    if (!apiKey || apiKey.length > MAX_KEY_LENGTH || /[\s\u0000-\u001f\u007f]/.test(apiKey)) return null
    return {
      apiKey,
      username: cleanText(raw.username, 128),
      isPro: raw.isPro === true
    }
  } catch {
    return null
  }
}

export function parseDeepAiEntries(text: string): DeepAiEntry[] {
  try {
    const raw = record(JSON.parse(text))
    const list = Array.isArray(raw.models) ? raw.models : Array.isArray(raw.data) ? raw.data : []
    const out: DeepAiEntry[] = []
    const seen = new Set<string>()
    for (const item of list) {
      if (out.length >= MAX_ENTRIES) break
      const m = record(item)
      const id = cleanId(m.id)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const modalities = Array.isArray(m.input) ? m.input.filter((x): x is string => typeof x === 'string' && x.length <= 64) : []
      const rawTheos = m.theosPerRequest
      const theos = typeof rawTheos === 'number' ? rawTheos : typeof rawTheos === 'string' && rawTheos.trim() ? Number(rawTheos) : NaN
      out.push({
        id,
        name: cleanText(m.name, 200) || id,
        reasoning: m.reasoning === true,
        vision: modalities.some((x) => /image/i.test(x)),
        contextWindow: positive(m.contextWindow),
        maxOutput: positive(m.maxTokens),
        free: m.premier === false || theos === 0
      })
    }
    return out
  } catch {
    return []
  }
}

export function deepAiModel(entry: DeepAiEntry): LocalAgentModel {
  return {
    id: entry.id,
    name: entry.name,
    free: entry.free,
    vision: entry.vision,
    contextWindow: entry.contextWindow,
    maxOutput: entry.maxOutput || undefined
  }
}

export function deepAiModelInfo(entry: DeepAiEntry): ModelInfo {
  return {
    id: entry.id,
    tools: true,
    vision: entry.vision,
    contextWindow: Math.min(entry.contextWindow > 0 ? entry.contextWindow : 128000, MAX_LIMIT),
    maxOutput: entry.maxOutput > 0 ? Math.min(entry.maxOutput, MAX_LIMIT) : undefined,
    apiStyle: 'openai',
    origin: 'catalog',
    cost: entry.free ? { input: 0, output: 0 } : undefined
  }
}

export function machineDigest(raw: string): string {
  return createHash('sha256').update(raw.trim().toLowerCase(), 'utf8').digest('hex')
}

export function buildDeepAiHeaders(opts: { machine: string; instance: string; lane?: string }): Record<string, string> {
  const cleanHeader = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '')
  return {
    'Api-Key': DEEPAI_KEY_PLACEHOLDER,
    'X-DeepAI-Code-Theos': cleanHeader(opts.lane ?? DEEPAI_LANE_VERSION),
    'X-DeepAI-Code-Instance': cleanHeader(opts.instance),
    'X-DeepAI-Code-Machine': cleanHeader(opts.machine)
  }
}
