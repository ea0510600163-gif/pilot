import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir, hostname, platform } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { LocalAgentInfo, ProviderPublic } from '../../shared/types'
import { resolveHeaderTemplates } from '../../shared/endpoint'
import { inferModel } from '../../shared/models'
import { getProvider, saveProvider } from '../store/providers'
import { log } from '../logger'
import {
  DEEPAI_AGENT_ID,
  DEEPAI_BASE_URL,
  DEEPAI_PROVIDER_ID,
  buildDeepAiHeaders,
  deepAiModel,
  deepAiModelInfo,
  machineDigest,
  parseDeepAiAccount,
  parseDeepAiEntries,
  type DeepAiAccount,
  type DeepAiEntry
} from './deepaiLink'
import { KILO_GATEWAY_BASE_URL, KILO_GATEWAY_CATALOG_URL, KILO_TOOL_AGENT_ID, KILO_TOOL_NAME, KILO_TOOL_PROVIDER_ID, freeKiloModels, kiloModelInfo, kiloShortId, parseGatewayCatalog, type CatalogMeta } from './kiloToolLink'

const SCAN_TIMEOUT_MS = 3500
const MAX_FETCH_BYTES = 5 * 1024 * 1024
const MAX_TEXT_BYTES = 8 * 1024 * 1024

async function fetchTextCapped(url: string, init: { headers?: Record<string, string>; timeoutMs: number }): Promise<string | null> {
  const res = await fetch(url, { headers: init.headers, signal: AbortSignal.timeout(init.timeoutMs) })
  if (!res.ok) return null
  if (!res.body) return null
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let out = ''
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_FETCH_BYTES) {
        try { await reader.cancel() } catch {}
        return null
      }
      out += dec.decode(value, { stream: true })
    }
    out += dec.decode()
    return out
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

async function fetchCatalog(url: string, parse: (text: string) => Map<string, CatalogMeta>, timeoutMs = 15000): Promise<Map<string, CatalogMeta>> {
  try {
    const text = await fetchTextCapped(url, { timeoutMs })
    return text === null ? new Map() : parse(text)
  } catch {
    return new Map()
  }
}

const readText = (path: string): string | null => {
  try {
    const st = statSync(path)
    return st.isFile() && st.size <= MAX_TEXT_BYTES ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

const deepAiRoot = () => join(homedir(), '.deepai-code')
const accountPath = () => join(deepAiRoot(), 'userdata', 'secrets', 'deepai-account.bin')
const catalogPath = () => join(deepAiRoot(), 'userdata', 'secrets', 'deepai-model-catalog.bin')
const installedDir = () => (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'deepai-code-desktop') : '')

let machineIdCache: Promise<string> | null = null

async function resolveMachineId(): Promise<{ id: string; definitive: boolean }> {
  try {
    if (platform() === 'win32') {
      const out = await new Promise<string>((resolve, reject) => {
        execFile('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', timeout: 5000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
      })
      const value = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/i)?.[1]
      if (value) return { id: value, definitive: true }
    } else if (platform() === 'linux') {
      const id = readText('/etc/machine-id')?.trim()
      if (id && !/\s/.test(id)) return { id, definitive: true }
    }
  } catch {}
  return { id: `${hostname()}-${platform()}`, definitive: false }
}

function machineId(): Promise<string> {
  if (!machineIdCache) {
    machineIdCache = (async (): Promise<string> => {
      const resolved = await resolveMachineId()
      if (!resolved.definitive) machineIdCache = null
      return resolved.id
    })()
  }
  return machineIdCache
}

const readAccount = (): DeepAiAccount | null => {
  const text = readText(accountPath())
  return text ? parseDeepAiAccount(text) : null
}

async function entriesFor(account: DeepAiAccount, timeoutMs = 15000): Promise<DeepAiEntry[]> {
  const headers = resolveHeaderTemplates(buildDeepAiHeaders({ machine: machineDigest(await machineId()), instance: randomBytes(16).toString('hex') }), account.apiKey)
  try {
    const text = await fetchTextCapped(`${DEEPAI_BASE_URL}/models`, { headers, timeoutMs })
    if (text !== null) {
      const live = parseDeepAiEntries(text)
      if (live.length) return live
    }
  } catch (e) {
    log.warn('تعذّر جلب نماذج DeepAI Code الحية، سيُستخدم الكتالوج المحلي', String(e))
  }
  return parseDeepAiEntries(readText(catalogPath()) ?? '')
}

async function scanDeepAi(): Promise<LocalAgentInfo> {
  const account = readAccount()
  const entries = account ? await entriesFor(account, SCAN_TIMEOUT_MS) : parseDeepAiEntries(readText(catalogPath()) ?? '')
  const linked = getProvider(DEEPAI_PROVIDER_ID)
  return {
    id: DEEPAI_AGENT_ID,
    name: 'DeepAI Code',
    installed: existsSync(deepAiRoot()) || existsSync(installedDir()),
    signedIn: !!account,
    account: account?.username || null,
    detail: entries.length ? null : 'no_models',
    providerId: linked?.id ?? null,
    linkedModelIds: linked?.models.map((m) => m.id) ?? [],
    models: entries.map(deepAiModel)
  }
}

async function scanKiloTool(): Promise<LocalAgentInfo> {
  const catalog = await fetchCatalog(KILO_GATEWAY_CATALOG_URL, parseGatewayCatalog, SCAN_TIMEOUT_MS)
  const modelIds = freeKiloModels([...catalog.keys()])
  const installed = catalog.size > 0
  const linked = getProvider(KILO_TOOL_PROVIDER_ID)
  const linkedIds = new Set((linked?.models.map((m) => kiloShortId(m.id)) ?? []).filter((id) => modelIds.includes(id)))
  return {
    id: KILO_TOOL_AGENT_ID,
    name: KILO_TOOL_NAME,
    installed,
    signedIn: installed,
    account: null,
    detail: modelIds.length ? null : 'no_models',
    providerId: linked && linkedIds.size ? linked.id : null,
    linkedModelIds: [...linkedIds],
    models: modelIds.map((id) => {
      const inferred = inferModel(id)
      const meta = catalog.get(id)
      return { id, name: id, free: true, vision: meta?.vision ?? inferred.vision, contextWindow: meta?.contextWindow ?? inferred.contextWindow, maxOutput: meta?.maxOutput ?? inferred.maxOutput }
    })
  }
}

async function linkKiloTool(modelIds: string[]): Promise<ProviderPublic> {
  const wanted = new Set(modelIds.map(kiloShortId))
  const catalog = await fetchCatalog(KILO_GATEWAY_CATALOG_URL, parseGatewayCatalog)
  if (!catalog.size) throw new Error('تعذّر جلب كتالوج Kilo Code. تحقق من الاتصال ثم حاول مرة أخرى')
  const models = freeKiloModels([...catalog.keys()])
    .filter((id) => wanted.has(kiloShortId(id)))
    .map((id) => kiloModelInfo(id, catalog.get(id)))
  if (!models.length) throw new Error('اختر نموذجاً واحداً على الأقل')
  return saveProvider({
    id: KILO_TOOL_PROVIDER_ID,
    name: KILO_TOOL_NAME,
    baseUrl: KILO_GATEWAY_BASE_URL,
    apiStyle: 'openai',
    apiKey: '',
    models,
    keyless: true
  })
}

const SCAN_CACHE_TTL_MS = 60_000
let scanCache: { at: number; value: Promise<LocalAgentInfo[]> } | null = null

export async function scanLocalAgents(): Promise<LocalAgentInfo[]> {
  if (!scanCache || Date.now() - scanCache.at > SCAN_CACHE_TTL_MS) {
    const entry = {
      at: Date.now(),
      value: (async (): Promise<LocalAgentInfo[]> => {
        const [deepAi, kilo] = await Promise.all([scanDeepAi(), scanKiloTool()])
        return [deepAi, kilo]
      })()
    }
    scanCache = entry
    entry.value.catch(() => {
      if (scanCache === entry) scanCache = null
    })
  }
  return scanCache.value
}

async function linkDeepAi(modelIds: string[]): Promise<ProviderPublic> {
  const account = readAccount()
  if (!account) throw new Error('DeepAI Code غير مسجّلة الدخول على هذا الجهاز')
  const wanted = new Set(modelIds)
  const entries = await entriesFor(account)
  const models = entries.filter((e) => wanted.has(e.id)).map(deepAiModelInfo)
  if (!models.length) throw new Error(entries.length ? 'اختر نموذجاً واحداً على الأقل' : 'لم توجد نماذج DeepAI Code على هذا الجهاز')
  return saveProvider({
    id: DEEPAI_PROVIDER_ID,
    name: 'DeepAI Code',
    baseUrl: DEEPAI_BASE_URL,
    apiStyle: 'openai',
    apiKey: account.apiKey,
    models,
    headers: buildDeepAiHeaders({ machine: machineDigest(await machineId()), instance: randomBytes(16).toString('hex') })
  })
}

export async function linkLocalAgent(agentId: string, modelIds: string[]): Promise<ProviderPublic> {
  const cleanIds = [...new Set((Array.isArray(modelIds) ? modelIds : []).filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()))].slice(0, 500)
  const linked = agentId === DEEPAI_AGENT_ID ? await linkDeepAi(cleanIds) : agentId === KILO_TOOL_AGENT_ID ? await linkKiloTool(cleanIds) : null
  if (!linked) throw new Error('أداة غير معروفة')
  scanCache = null
  return linked
}
