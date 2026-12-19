import { safeStorage } from 'electron'
import type { ModelInfo, ModelRef, ProviderInput, ProviderPublic, Settings } from '@shared/types'
import { DEFAULT_SETTINGS, normalizeSettings } from '../config'
import { OPENCODE_GO, catalogFor } from '../../shared/catalogs'
import { isLocalBaseUrl } from '../../shared/trusted'
import { mergeModelLists } from '../../shared/modelMeta'
import { inferModel } from '../../shared/models'
import { isMadarEndpoint, resolveHeaderTemplates } from '../../shared/endpoint'
import { MADAR_ENDPOINT } from '../../shared/accountService'
import { MADAR_MODELS } from '../../shared/models'
import { fetchModelList } from '../providers/llm'
import { log, registerSecret } from '../logger'
import { uid } from '../util/index'
import { canManageProviders } from './providerAccess'
import { db } from './db'

interface StoredProvider extends Omit<ProviderPublic, 'hasKey'> {}

const MAX_HEADERS = 30
const MAX_HEADER_VALUE = 4000
const MAX_MODELS = 2000
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const MODEL_API_STYLES = new Set(['openai', 'anthropic', 'responses'])

const CREDENTIAL_HEADERS = new Set(['authorization', 'x-api-key', 'api-key', 'apikey', 'cookie', 'x-opencode-session'])

function cleanHeaders(input: unknown, apiKey = ''): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    const key = name.trim()
    if (!HEADER_NAME_RE.test(key) || typeof value !== 'string' || value.length > MAX_HEADER_VALUE || CONTROL_RE.test(value)) continue
    const lower = key.toLowerCase()
    if (CREDENTIAL_HEADERS.has(lower) && !(lower === 'api-key' && (value.trim() === '{apiKey}' || (apiKey !== '' && value === apiKey)))) continue
    out[key] = value
    if (Object.keys(out).length >= MAX_HEADERS) break
  }
  return Object.keys(out).length ? out : undefined
}

function safeHeaders(headers: Record<string, string> | undefined, apiKey: string): Record<string, string> {
  return cleanHeaders(resolveHeaderTemplates(headers, apiKey), apiKey) ?? {}
}

function cleanTool(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t && t.length <= 64 ? t : undefined
}

function cleanModels(input: unknown): ModelInfo[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: ModelInfo[] = []
  for (const m of input as ModelInfo[]) {
    if (!m || typeof m !== 'object') continue
    const id = typeof m.id === 'string' ? m.id.trim() : ''
    if (!id || CONTROL_RE.test(id) || seen.has(id)) continue
    seen.add(id)
    const clean: ModelInfo = {
      ...m,
      id,
      tools: m.tools === true,
      vision: m.vision === true,
      contextWindow: typeof m.contextWindow === 'number' && Number.isFinite(m.contextWindow) && m.contextWindow > 0 ? m.contextWindow : 0
    }
    if (m.apiStyle && !MODEL_API_STYLES.has(m.apiStyle)) delete clean.apiStyle
    if (m.maxOutput !== undefined && !(typeof m.maxOutput === 'number' && Number.isFinite(m.maxOutput) && m.maxOutput > 0)) delete clean.maxOutput
    if (m.effort !== 'medium' && m.effort !== 'high' && m.effort !== 'xhigh') delete clean.effort
    if (m.origin !== 'manual' && m.origin !== 'catalog') delete clean.origin
    if (m.cost && !(typeof m.cost.input === 'number' && Number.isFinite(m.cost.input) && typeof m.cost.output === 'number' && Number.isFinite(m.cost.output))) delete clean.cost
    out.push(clean)
    if (out.length >= MAX_MODELS) break
  }
  return out
}

function freezeSettings(s: Settings): Settings {
  if (s.defaultModel) Object.freeze(s.defaultModel)
  if (s.fallbackModel) Object.freeze(s.fallbackModel)
  return Object.freeze(s) as Settings
}

let settingsCache: Settings | null = null
let providersCache: ProviderPublic[] | null = null
const keyCache = new Map<string, string>()

function storedSettings(): Settings {
  if (!settingsCache) {
    const storage = db()
    const raw = storage.get<Partial<Settings>>('kv', 'settings')
    const languageOnboardingComplete = raw?.languageOnboardingComplete ?? (raw !== undefined || storage.all('sessions').length > 0)
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS(), ...raw, languageOnboardingComplete })
    if (raw?.languageOnboardingComplete === undefined) storage.put('kv', 'settings', settings)
    settingsCache = freezeSettings(settings)
  }
  return settingsCache
}

export function getSettings(): Settings {
  const settings = storedSettings()
  if (canManageProviders()) return settings
  const pilot = listProviders()[0]
  const ref = settings.defaultModel
  if (ref?.providerId === pilot.id && pilot.models.some(m => m.id === ref.modelId)) return settings
  return { ...settings, defaultModel: { providerId: pilot.id, modelId: pilot.models[0].id } }
}

export function setSettings(patch: Partial<Settings>): Settings {
  const next = normalizeSettings({ ...storedSettings(), ...patch })
  db().put('kv', 'settings', next)
  settingsCache = freezeSettings(next)
  return getSettings()
}

const OPENCODE_CATALOG_VERSION = '2026-10-26'

export function syncOpencodeCatalog() {
  if (db().get<{ v: string }>('kv', 'opencodeCatalogVersion')?.v === OPENCODE_CATALOG_VERSION) return
  let changed = false
  for (const p of db().all<StoredProvider>('providers')
      .filter(p => p.id !== 'local_deepai_code' && p.id !== 'local_kilo_tool')) {
    if (!p || typeof p.id !== 'string' || !p.id || !p.opencode) continue
    db().put('providers', p.id, { ...p, models: mergeModelLists(Array.isArray(p.models) ? p.models : [], cleanModels(OPENCODE_GO.models)) })
    changed = true
  }
  db().put('kv', 'opencodeCatalogVersion', { v: OPENCODE_CATALOG_VERSION })
  if (changed) providersCache = null
}

function applyLiveCatalog(id: string, models: ModelInfo[]): boolean {
  const p = getProvider(id)
  if (!p || !models.length) return false
  const next = mergeModelLists(p.models, cleanModels(models))
  if (JSON.stringify(next) === JSON.stringify(p.models)) return false
  db().put('providers', id, { id: p.id, name: p.name, baseUrl: p.baseUrl, apiStyle: p.apiStyle, models: next, opencode: p.opencode, headers: p.headers ? cleanHeaders(p.headers) : undefined, barePath: p.barePath, tool: p.tool, keyless: p.keyless })
  providersCache = null
  return true
}

export async function refreshProviderCatalogs(): Promise<boolean> {
  let changed = false
  for (const p of listProviders()) {
    if (!p.opencode && !catalogFor(p.baseUrl)) continue
    const key = getKey(p.id)
    if (!key) continue
    try {
      const models = await fetchModelList(p.baseUrl, key, p.apiStyle, safeHeaders(p.headers, key), p.barePath)
      if (applyLiveCatalog(p.id, models)) changed = true
    } catch (e) {
      log.warn(`تعذّر تحديث كتالوج المزوّد ${p.name}`, String(e))
    }
  }
  return changed
}

const MADAR_SEED_VERSION = '2026-12-17-pilot-output'

export function ensureMadarProvider(): boolean {
  if (db().get<{ v: string }>('kv', 'madarSeedVersion')?.v === MADAR_SEED_VERSION) return false
  const existing = storedProviders().find((p) => isMadarEndpoint(p.baseUrl))
  persistProvider({
    id: existing?.id ?? 'madar',
    name: 'Pilot',
    baseUrl: existing?.baseUrl ?? MADAR_ENDPOINT,
    apiStyle: 'openai',
    models: MADAR_MODELS
  })
  db().put('kv', 'madarSeedVersion', { v: MADAR_SEED_VERSION })
  return true
}

function storedProviders(): ProviderPublic[] {
  if (!providersCache)
    providersCache = db()
      .all<StoredProvider>('providers')
      .map((p) => ({ ...p, name: isMadarEndpoint(p.baseUrl) ? 'Pilot' : p.name, models: Array.isArray(p.models) ? p.models : [], hasKey: !!db().get('secrets', `prov:${p.id}`) }))
  return providersCache
}

export function listProviders(): ProviderPublic[] {
  const providers = storedProviders()
  if (canManageProviders()) return providers
  const existing = providers.find(p => isMadarEndpoint(p.baseUrl))
  return [{ id: existing?.id ?? 'madar', name: 'Pilot', baseUrl: MADAR_ENDPOINT, apiStyle: 'openai', models: MADAR_MODELS.map(m => ({ ...m, maxOutput: 16_000 })), hasKey: false }]
}

export function getProvider(id: string): ProviderPublic | undefined {
  return listProviders().find((p) => p.id === id)
}

export function requireProviderAccess() {
  if (!canManageProviders()) throw new Error(getSettings().language === 'ar' ? 'إضافة مزوّد تتطلب اشتراكًا في أي باقة' : 'Adding a provider requires a subscription to any plan')
}

export function saveProvider(input: ProviderInput): ProviderPublic {
  requireProviderAccess()
  return persistProvider(input)
}

function persistProvider(input: ProviderInput): ProviderPublic {
  const id = typeof input.id === 'string' && input.id ? input.id : uid('prv_')
  const rawBaseUrl = String(input.baseUrl ?? '').trim()
  let baseUrl = ''
  try {
    if (!rawBaseUrl || /[\u0000-\u0020\u007f\\]/.test(rawBaseUrl)) throw new Error('bad baseUrl')
    const u = new URL(rawBaseUrl)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) throw new Error('bad baseUrl')
    u.hash = ''
    baseUrl = u.toString().replace(/\/+$/, '')
  } catch {
    throw new Error('رابط غير صالح — مثال: https://api.example.com/v1')
  }
  const apiStyle = input.apiStyle
  if (apiStyle !== 'openai' && apiStyle !== 'anthropic' && apiStyle !== 'responses') throw new Error('نوع الواجهة غير معروف')
  const apiKey = input.apiKey?.trim() ?? ''
  if (apiKey && /^http:\/\//i.test(baseUrl) && !isLocalBaseUrl(baseUrl))
    throw new Error('رابط http غير آمن مع مفتاح API — المفتاح سيسافر بلا تشفير. استخدم https أو عنواناً محلياً (localhost/LAN).')
  if (apiKey && !safeStorage.isEncryptionAvailable()) throw new Error('التشفير غير متاح على هذا الجهاز؛ لن يُحفظ المفتاح كنص صريح.')
  const encryptedKey = apiKey ? safeStorage.encryptString(apiKey).toString('base64') : ''
  const existing = typeof input.id === 'string' && input.id ? storedProviders().find(p => p.id === input.id) : undefined
  const stored: StoredProvider = {
    id,
    name: String(input.name ?? '').trim().slice(0, 200) || 'مزود',
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiStyle,
    models: cleanModels(input.models),
    opencode: input.opencode === undefined ? (existing?.opencode === true ? true : undefined) : input.opencode === true ? true : undefined,
    headers: input.headers === undefined ? (existing?.headers ? cleanHeaders(existing.headers) : undefined) : cleanHeaders(input.headers),
    barePath: input.barePath === undefined ? (existing?.barePath === true ? true : undefined) : input.barePath === true ? true : undefined,
    tool: input.tool === undefined ? cleanTool(existing?.tool) : cleanTool(input.tool),
    keyless: input.keyless === undefined ? (existing?.keyless === true ? true : undefined) : input.keyless === true ? true : undefined
  }
  if (apiKey) {
    db().put('secrets', `prov:${id}`, { enc: encryptedKey })
    keyCache.set(id, apiKey)
    registerSecret(apiKey)
  } else if (input.clearKey) {
    db().del('secrets', `prov:${id}`)
    db().del('secrets', id)
    keyCache.delete(id)
  }
  providersCache = null
  db().put('providers', id, stored)
  const s = storedSettings()
  const first = stored.models[0] ? { providerId: id, modelId: stored.models[0].id } : null
  const missing = (ref: ModelRef | null): boolean =>
    !!ref && ref.providerId === id && !stored.models.some((m) => m.id === ref.modelId)
  const patch: Partial<Settings> = {}
  if (!s.defaultModel || missing(s.defaultModel)) patch.defaultModel = first
  if (missing(s.fallbackModel)) patch.fallbackModel = null
  if (Object.keys(patch).length) setSettings(patch)
  return { ...stored, hasKey: !!db().get('secrets', `prov:${id}`) }
}

export function removeProvider(id: string) {
  requireProviderAccess()
  db().del('providers', id)
  db().del('secrets', `prov:${id}`)
  db().del('secrets', id)
  keyCache.delete(id)
  providersCache = null
  const s = getSettings()
  const patch: Partial<Settings> = {}
  if (s.defaultModel?.providerId === id) patch.defaultModel = null
  if (s.fallbackModel?.providerId === id) patch.fallbackModel = null
  if (Object.keys(patch).length) setSettings(patch)
}

export function getKey(id: string): string {
  const hit = keyCache.get(id)
  if (hit !== undefined) return hit
  const legacy = db().get<{ enc: string }>('secrets', id)
  const rec = db().get<{ enc: string }>('secrets', `prov:${id}`) ?? legacy
  if (!rec) return ''
  try {
    const key = safeStorage.decryptString(Buffer.from(rec.enc, 'base64'))
    registerSecret(key)
    keyCache.set(id, key)
    if (legacy) {
      try {
        db().put('secrets', `prov:${id}`, legacy)
        db().del('secrets', id)
      } catch (e) {
        log.warn(`تعذّر ترحيل مفتاح المزود ${id} إلى التخزين الحديث`, String(e))
      }
    }
    return key
  } catch {
    return ''
  }
}

export interface ResolvedTarget {
  checkAccess?: () => void
  provider: { id: string; name: string; baseUrl: string; apiStyle: 'openai' | 'anthropic' | 'responses'; apiKey: string; opencode?: boolean; headers?: Record<string, string>; barePath?: boolean; tool?: string; keyless?: boolean }
  model: ModelInfo
}

function mergedModel(p: ProviderPublic, modelId: string): ModelInfo | null {
  const found = p.models.find((m) => m.id === modelId)
  if (!found) return null
  const base = inferModel(modelId)
  const model = { ...base, ...found, contextWindow: found.contextWindow > 0 ? found.contextWindow : base.contextWindow, maxOutput: found.maxOutput ?? base.maxOutput }
  model.id = modelId
  return model
}

export function resolveModel(ref: ModelRef | null | undefined): ResolvedTarget | null {
  if (!ref) return null
  const p = getProvider(ref.providerId)
  if (!p) return null
  const model = mergedModel(p, ref.modelId)
  if (!model) return null
  const apiKey = canManageProviders() ? getKey(p.id) : ''
  return { checkAccess: isMadarEndpoint(p.baseUrl) ? undefined : requireProviderAccess, provider: { id: p.id, name: p.name, baseUrl: p.baseUrl, apiStyle: p.apiStyle, apiKey, opencode: p.opencode, headers: safeHeaders(p.headers, apiKey), barePath: p.barePath, tool: p.tool, keyless: p.keyless }, model }
}

export function listVisionModel(): ResolvedTarget | null {
  for (const p of listProviders()) {
    const key = canManageProviders() ? getKey(p.id) : ''
    if (!key && !p.keyless && !isLocalBaseUrl(p.baseUrl) && !isMadarEndpoint(p.baseUrl)) continue
    const m = p.models.find((x) => x.vision)
    if (m) {
      const model = mergedModel(p, m.id)
      if (model) return resolveModel({ providerId: p.id, modelId: model.id })
    }
  }
  return null
}

export function warmSecrets() {
  for (const p of listProviders()) getKey(p.id)
}
