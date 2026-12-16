import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { CustomMcpInfo, CustomMcpInput, IntegrationId, IntegrationOperation, IntegrationState, IntegrationStatus, McpImportResult, McpImportSource } from '@shared/types'
import { getSettings } from '../store/providers'
import { PLATFORMS, PLATFORM_IDS, classifyTool, isConnectorEnabled, namespacedToolName, operationTitle, type ToolFacts } from '@shared/integrations'
import type { ConnectorInfo } from '@shared/connectors'
import { send } from '../bus'
import { log } from '../logger'
import { findFreePort } from '../ports'
import { db } from '../store/db'
import { deleteSecret, readSecret, saveSecret } from '../store/secrets'
import { errMsg, uid } from '../util/index'
import { openExternalUrl } from '../util/openExternal'
import {
  exchangeSupabaseCode,
  githubAccount,
  githubDevicePoll,
  githubDeviceStart,
  gumroadAccount,
  pkceChallenge,
  randomUrl,
  refreshSupabaseToken,
  registerSupabaseClient,
  supabaseAccount,
  supabaseAuthorizeUrl,
  supabaseRedirectUri,
  waitForAuthCode,
  type SupabaseClient,
  type SupabaseTokens
} from './auth'
import { McpClient, McpError, httpTransport, stdioTransport, type McpTool, type McpTransport } from './mcp'
import { allIntegrationToolEntries, clearPlatformTools, integrationToolEntry, setPlatformTools } from './toolIndex'
import {
  authorizeUrl,
  discover,
  exchangeCode,
  makeSession,
  refreshCredential,
  type MakeSessionOptions,
  type OAuthSession,
  type StoredCredential
} from './genericAuth'

const GITHUB_MCP_URL = 'https://api.githubcopilot.com/mcp/'
const GITHUB_TOOLSETS = 'context,repos,pull_requests,users'
const SUPABASE_MCP_URL = 'https://mcp.supabase.com/mcp?features=account,database,docs'
const gumroadServerPath = (): string => join(__dirname, 'gumroad-mcp.js')
const MAX_OPERATIONS = 40

interface Runtime {
  status: IntegrationStatus
  account: string | null
  detail: string | null
  pending: { userCode: string } | null
  needsToken: boolean
  needsClient: boolean
  redirectUri: string | null
  session: OAuthSession | null
  connectedAt: number | null
  tools: McpTool[]
  ops: IntegrationOperation[]
  client: McpClient | null
  flow: AbortController | null
  epoch: number
}

const runtimes = new Map<IntegrationId, Runtime>()

function rt(id: IntegrationId): Runtime {
  let r = runtimes.get(id)
  if (!r) {
    r = { status: 'disconnected', account: null, detail: null, pending: null, needsToken: false, needsClient: false, redirectUri: null, session: null, connectedAt: null, tools: [], ops: [], client: null, flow: null, epoch: 0 }
    runtimes.set(id, r)
  }
  return r
}

const isCustomPlatform = (id: IntegrationId): boolean => String(id).startsWith('custom_')

const staleRuntime = (id: IntegrationId, r: Runtime, epoch: number): boolean => runtimes.get(id) !== r || r.epoch !== epoch

const clipText = (value: string, max: number): string => {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1))}…` : clean
}

const promptText = (value: string, max: number): string => clipText(value, max).replace(/\s+/g, ' ').trim()

function safeSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const fallback = { type: 'object', properties: {} }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return fallback
  try {
    if (JSON.stringify(schema).length > 50_000) return fallback
  } catch {
    return fallback
  }
  return schema
}

const refreshInFlight = new Map<string, Promise<unknown>>()

function dedupRefresh<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = refreshInFlight.get(key) as Promise<T> | undefined
  if (existing) return existing
  const promise = (async () => {
    try {
      return await fn()
    } finally {
      refreshInFlight.delete(key)
    }
  })()
  refreshInFlight.set(key, promise)
  return promise
}

const factsOf = (tool: McpTool): ToolFacts => ({
  name: tool.name,
  title: tool.annotations?.title ?? tool.title,
  description: tool.description,
  readOnly: tool.annotations?.readOnlyHint,
  destructive: tool.annotations?.destructiveHint
})

function factsFor(platform: IntegrationId, tool: McpTool): ToolFacts {
  const facts = factsOf(tool)
  if (!isCustomPlatform(platform)) return facts
  return { name: facts.name, title: facts.title, description: facts.description, destructive: facts.destructive }
}

function toolInfos(platform: IntegrationId, tools: McpTool[]): IntegrationState['tools'] {
  const queues = new Map<string, string[]>()
  for (const entry of allIntegrationToolEntries()) {
    if (entry.platform !== platform) continue
    const queue = queues.get(entry.tool) ?? []
    queue.push(entry.fullName)
    queues.set(entry.tool, queue)
  }
  const out: IntegrationState['tools'] = []
  for (const tool of tools) {
    const name = queues.get(tool.name)?.shift()
    if (!name) continue
    const facts = factsFor(platform, tool)
    const kind = classifyTool(facts)
    out.push({ name, tool: tool.name, title: clipText(operationTitle(facts).en, 160), readOnly: kind.readOnly, destructive: kind.destructive })
  }
  return out
}

let builtinNamesCache: Set<string> | null = null

async function builtinToolNames(): Promise<ReadonlySet<string>> {
  if (!builtinNamesCache) builtinNamesCache = new Set((await import('../tools/registry')).ALL_TOOLS.map((tool) => tool.name))
  return builtinNamesCache
}

function snapshot(id: IntegrationId): IntegrationState {
  const r = rt(id)
  return {
    id,
    status: r.status,
    account: r.account,
    detail: r.detail,
    pending: r.pending,
    needsToken: r.needsToken,
    needsClient: r.needsClient,
    redirectUri: r.redirectUri,
    tools: toolInfos(id, r.tools),
    operations: r.ops
  }
}

export function listIntegrations(): IntegrationState[] {
  return PLATFORM_IDS.map(snapshot)
}

function broadcast(): void {
  send('integrations:changed', listIntegrations())
}

async function publishTools(id: IntegrationId, tools: McpTool[]): Promise<void> {
  const builtins = await builtinToolNames()
  const taken = new Set(allIntegrationToolEntries().filter((entry) => entry.platform !== id).map((entry) => entry.fullName))
  const seen = new Set<string>()
  const seeds: Parameters<typeof setPlatformTools>[1] = []
  for (const tool of tools) {
    const fullName = namespacedToolName(id, tool.name)
    if (builtins.has(fullName) || taken.has(fullName) || seen.has(fullName)) {
      log.warn(`تكامل ${id}: تخطي أداة مرفوضة لتصادم الاسم «${fullName}»`)
      continue
    }
    seen.add(fullName)
    const facts = factsFor(id, tool)
    const kind = classifyTool(facts)
    seeds.push({
      tool: tool.name,
      title: clipText(operationTitle(facts).en, 160),
      description: clipText(tool.description ?? '', 2000),
      schema: safeSchema(tool.inputSchema),
      readOnly: kind.readOnly,
      destructive: kind.destructive
    })
  }
  setPlatformTools(id, seeds)
}

function authScheme(tokenType?: string): string {
  const scheme = String(tokenType ?? '').trim()
  if (!scheme || /^bearer$/i.test(scheme)) return 'Bearer'
  return /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(scheme) ? scheme : 'Bearer'
}

function transportFor(id: IntegrationId, token: string, tokenType?: string): McpTransport {
  const scheme = authScheme(tokenType)
  if (id === 'github') return httpTransport(GITHUB_MCP_URL, { authorization: `${scheme} ${token}`, 'x-mcp-toolsets': GITHUB_TOOLSETS })
  if (id === 'supabase') return httpTransport(SUPABASE_MCP_URL, { authorization: `${scheme} ${token}` })
  if (id === 'gumroad') return stdioTransport(process.execPath, [gumroadServerPath()], { ELECTRON_RUN_AS_NODE: '1', GUMROAD_ACCESS_TOKEN: token })
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `${scheme} ${token}`
  return httpTransport(PLATFORMS[id].url, headers)
}

async function accountFor(id: IntegrationId, token: string): Promise<string | null> {
  try {
    if (id === 'gumroad') return await gumroadAccount(token)
    if (id === 'github') return await githubAccount(token)
    if (id === 'supabase') return await supabaseAccount(token)
    return null
  } catch {
    return null
  }
}

function fail(id: IntegrationId, message: string): void {
  const r = rt(id)
  r.client?.close()
  r.client = null
  r.tools = []
  r.ops = []
  clearPlatformTools(id)
  r.status = 'error'
  r.detail = message
  r.pending = null
  r.needsToken = false
  r.needsClient = false
  if (r.flow?.signal.aborted) r.flow = null
  r.session = null
  log.warn(`تكامل ${id}: ${message}`)
  broadcast()
}

async function establish(id: IntegrationId, token: string, signal?: AbortSignal, epoch?: number, tokenType?: string): Promise<boolean> {
  let client: McpClient | null = null
  const r = rt(id)
  const ep = epoch ?? r.epoch
  const isStale = () => signal?.aborted === true || staleRuntime(id, r, ep)
  try {
    client = await McpClient.connect(transportFor(id, token, tokenType), signal)
    if (isStale()) {
      client.close()
      return false
    }
    const tools = await client.listTools(signal)
    if (isStale()) {
      client.close()
      return false
    }
    const account = await accountFor(id, token)
    if (isStale()) {
      client.close()
      return false
    }
    r.client?.close()
    r.client = client
    r.tools = tools
    r.status = 'connected'
    r.detail = null
    r.pending = null
    r.needsToken = false
    r.needsClient = false
    r.redirectUri = null
    r.account = account
    r.connectedAt = Date.now()
    r.flow = null
    await publishTools(id, tools)
    db().put('integrations', id, { account, connectedAt: r.connectedAt })
    log.info(`تكامل ${id}: متصل — ${tools.length} أداة`)
    broadcast()
    return true
  } catch (e) {
    client?.close()
    if (isStale()) return false
    fail(id, errMsg(e))
    return false
  }
}

async function supabaseTokenInner(force = false): Promise<string | null> {
  const raw = readSecret('int:supabase')
  if (!raw) return null
  try {
    const tokens = JSON.parse(raw) as SupabaseTokens
    if (!force && tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken
    const clientRaw = readSecret('int:supabase:client')
    if (!tokens.refreshToken || !clientRaw) return tokens.accessToken
    const next = await refreshSupabaseToken(JSON.parse(clientRaw) as SupabaseClient, tokens.refreshToken)
    saveSecret('int:supabase', JSON.stringify(next))
    return next.accessToken
  } catch (e) {
    log.warn('تعذّر تحديث تفويض Supabase', errMsg(e))
    return null
  }
}

async function supabaseToken(force = false): Promise<string | null> {
  return dedupRefresh('supabase-token', () => supabaseTokenInner(force))
}

async function tokenFor(id: IntegrationId): Promise<string | null> {
  if (id === 'supabase') return supabaseToken()
  if (PLATFORMS[id].authKind === 'oauth-dcr' || PLATFORMS[id].authKind === 'oauth-manual') {
    const raw = readSecret(`int:${id}`)
    if (!raw) return null
    try {
      const cred = JSON.parse(raw) as StoredCredential
      return cred.accessToken ?? null
    } catch {
      return readSecret(`int:${id}`)
    }
  }
  return readSecret(`int:${id}`)
}

function credentialFor(id: IntegrationId): StoredCredential | null {
  const raw = readSecret(`int:${id}`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as StoredCredential
    if (typeof parsed.accessToken === 'string') return parsed
  } catch {}
  return null
}

async function freshCredentialInner(id: IntegrationId, force = false): Promise<StoredCredential | null> {
  const cred = credentialFor(id)
  if (!cred) return null
  if (!force && cred.expiresAt && cred.expiresAt > Date.now() + 60_000) return cred
  if (!cred.refreshToken || !cred.clientId) return cred
  try {
    const r = rt(id)
    let session = r.session
    if (!session) {
      const found = await discover(id)
      if (!found.server) return cred
      session = {
        clientId: cred.clientId,
        clientSecret: cred.clientSecret,
        redirectUri: '',
        state: '',
        verifier: '',
        challenge: '',
        server: found.server,
        scope: PLATFORMS[id].scopes,
        resource: cred.resource
      }
    }
    const next = await refreshCredential(session, cred.refreshToken)
    saveSecret(`int:${id}`, JSON.stringify(next))
    return next
  } catch (e) {
    log.warn(`تعذّر تحديث تفويض ${id}`, errMsg(e))
    return null
  }
}

async function freshCredential(id: IntegrationId, force = false): Promise<StoredCredential | null> {
  return dedupRefresh(`cred:${id}`, () => freshCredentialInner(id, force))
}

async function startGeneric(id: IntegrationId, flow: AbortController, manual?: { clientId?: string; clientSecret?: string }, force = false, epoch?: number): Promise<void> {
  const isStale = () => flow.signal.aborted || (epoch !== undefined && staleRuntime(id, rt(id), epoch))
  const kind = PLATFORMS[id].authKind
  const existing = force ? null : await freshCredential(id)
  if (existing && (await establish(id, existing.accessToken, flow.signal, epoch, existing.tokenType))) return
  if (isStale()) return
  if (kind === 'none') {
    await establish(id, '', flow.signal, epoch)
    return
  }
  if (kind === 'api-key') {
    const saved = force ? null : await tokenFor(id)
    if (saved && (await establish(id, saved, flow.signal, epoch))) return
    if (!saved && PLATFORMS[id].optionalToken && (await establish(id, '', flow.signal, epoch))) return
    if (isStale()) return
    const r = rt(id)
    r.needsToken = true
    broadcast()
    const platform: ConnectorInfo = PLATFORMS[id]
    const opened = await openExternalUrl(platform.keyUrl ?? platform.docsUrl ?? platform.url)
    if (opened) throw new Error(opened)
    return
  }
  const r = rt(id)
  if (!r.redirectUri) r.redirectUri = `http://127.0.0.1:${await findFreePort(48_200)}/callback`
  const found = await discover(id, flow.signal)
  if (isStale()) return
  if (!found.server) throw new Error('هذا الموصل لا يتطلب تفويضًا')
  const stored = credentialFor(id)
  const storedClient = stored?.clientId ? { clientId: stored.clientId, clientSecret: stored.clientSecret } : undefined
  if (!found.server.registrationEndpoint && !manual?.clientId && !storedClient) {
    r.needsClient = true
    broadcast()
    return
  }
  const sessionOpts: MakeSessionOptions[] = storedClient && !manual?.clientId ? [{ found, storedClient }, { found }] : [{ found, storedClient }]
  for (let attempt = 0; attempt < sessionOpts.length; attempt++) {
    let phase: 'session' | 'wait' | 'exchange' = 'session'
    try {
      const session = await makeSession(id, r.redirectUri, manual, flow.signal, sessionOpts[attempt])
      if (isStale()) return
      r.session = session
      const codePromise = waitForAuthCode(Number(new URL(session.redirectUri).port), session.state, flow.signal)
      codePromise.catch(() => {})
      const opened = await openExternalUrl(await authorizeUrl(session))
      if (opened) {
        flow.abort()
        fail(id, opened)
        return
      }
      phase = 'wait'
      const code = await codePromise
      phase = 'exchange'
      const cred = await exchangeCode(session, code, flow.signal)
      if (isStale()) return
      saveSecret(`int:${id}`, JSON.stringify(cred))
      await establish(id, cred.accessToken, flow.signal, epoch, cred.tokenType)
      return
    } catch (e) {
      if (isStale()) return
      if (attempt < sessionOpts.length - 1 && phase !== 'wait') {
        log.warn(`تكامل ${id}: رُفضت إعادة استخدام العميل المخزّن — إعادة تسجيل`, errMsg(e))
        continue
      }
      if (!found.server.registrationEndpoint && !manual?.clientId) {
        r.needsClient = true
        broadcast()
        return
      }
      throw e
    }
  }
}

function begin(id: IntegrationId): AbortController {
  const r = rt(id)
  r.epoch++
  r.flow?.abort()
  const flow = new AbortController()
  r.flow = flow
  r.status = 'connecting'
  r.detail = null
  r.pending = null
  r.needsToken = false
  r.needsClient = false
  r.session = null
  broadcast()
  return flow
}

async function startGitHub(flow: AbortController, force: boolean, epoch?: number): Promise<void> {
  const existing = force ? null : readSecret('int:github')
  if (existing && (await establish('github', existing, flow.signal, epoch))) return
  const device = await githubDeviceStart()
  if (flow.signal.aborted || (epoch !== undefined && staleRuntime('github', rt('github'), epoch))) return
  const r = rt('github')
  r.pending = { userCode: device.user_code }
  broadcast()
  const opened = await openExternalUrl(device.verification_uri)
  if (opened) {
    flow.abort()
    fail('github', opened)
    return
  }
  const token = await githubDevicePoll(device, flow.signal)
  if (flow.signal.aborted || (epoch !== undefined && staleRuntime('github', rt('github'), epoch))) return
  saveSecret('int:github', token)
  await establish('github', token, flow.signal, epoch)
}

async function startSupabase(flow: AbortController, force: boolean, epoch?: number): Promise<void> {
  const existing = force ? null : await supabaseToken()
  if (existing && (await establish('supabase', existing, flow.signal, epoch))) return
  const { uri, port } = await supabaseRedirectUri()
  if (flow.signal.aborted || (epoch !== undefined && staleRuntime('supabase', rt('supabase'), epoch))) return
  const client = await registerSupabaseClient(uri)
  if (flow.signal.aborted || (epoch !== undefined && staleRuntime('supabase', rt('supabase'), epoch))) return
  saveSecret('int:supabase:client', JSON.stringify(client))
  const verifier = randomUrl(48)
  const state = randomUrl(16)
  const codePromise = waitForAuthCode(port, state, flow.signal)
  codePromise.catch(() => {})
  const opened = await openExternalUrl(supabaseAuthorizeUrl(client, state, pkceChallenge(verifier)))
  if (opened) {
    flow.abort()
    fail('supabase', opened)
    return
  }
  const tokens = await exchangeSupabaseCode(client, await codePromise, verifier)
  if (flow.signal.aborted || (epoch !== undefined && staleRuntime('supabase', rt('supabase'), epoch))) return
  saveSecret('int:supabase', JSON.stringify(tokens))
  await establish('supabase', tokens.accessToken, flow.signal, epoch)
}

export function connectIntegration(id: IntegrationId): IntegrationState[] {
  const force = rt(id).status === 'connected'
  const flow = begin(id)
  const epoch = rt(id).epoch
  void (async () => {
    try {
      if (id === 'github') await startGitHub(flow, force, epoch)
      else if (id === 'supabase') await startSupabase(flow, force, epoch)
      else await startGeneric(id, flow, undefined, force, epoch)
    } catch (e) {
      if (!flow.signal.aborted && rt(id).epoch === epoch) fail(id, errMsg(e))
    }
  })()
  return listIntegrations()
}

export async function submitIntegrationToken(id: IntegrationId, token: string): Promise<IntegrationState[]> {
  const clean = token.trim()
  if (!clean) throw new Error('التوكن مطلوب')
  if (PLATFORMS[id]?.authKind !== 'api-key') throw new Error('هذا الموصل لا يقبل توكن مباشر — أعد الربط من مركز التكاملات')
  const r = rt(id)
  r.epoch++
  const epoch = r.epoch
  r.flow?.abort()
  const flow = new AbortController()
  r.flow = flow
  r.needsToken = false
  r.needsClient = false
  r.pending = null
  r.session = null
  r.status = 'connecting'
  r.detail = null
  broadcast()
  const previousToken = await tokenFor(id)
  if (staleRuntime(id, r, epoch)) return listIntegrations()
  let established = false
  let gumroadError: string | null = null
  if (id === 'gumroad') {
    try {
      await gumroadAccount(clean)
    } catch (e) {
      gumroadError = errMsg(e)
    }
    if (staleRuntime(id, r, epoch)) return listIntegrations()
  }
  if (gumroadError) fail(id, gumroadError)
  else {
    try {
      established = await establish(id, clean, flow.signal, epoch)
    } catch {
      established = false
    }
  }
  if (established) {
    if (!staleRuntime(id, r, epoch)) {
      try {
        saveSecret(`int:${id}`, clean)
      } catch (e) {
        fail(id, errMsg(e))
        return listIntegrations()
      }
    }
    if (r.flow === flow) r.flow = null
    return listIntegrations()
  }
  if (staleRuntime(id, r, epoch) || flow.signal.aborted) return listIntegrations()
  if (previousToken && previousToken !== clean) await establish(id, previousToken, flow.signal, epoch)
  if (r.flow === flow) r.flow = null
  return listIntegrations()
}

export function submitIntegrationClient(id: IntegrationId, clientId: string, clientSecret: string): IntegrationState[] {
  if (!clientId.trim()) throw new Error('Client ID مطلوب')
  const flow = begin(id)
  const epoch = rt(id).epoch
  void (async () => {
    try {
      await startGeneric(id, flow, { clientId: clientId.trim(), clientSecret: clientSecret.trim() }, false, epoch)
    } catch (e) {
      if (!flow.signal.aborted && rt(id).epoch === epoch) fail(id, errMsg(e))
    }
  })()
  return listIntegrations()
}

export function cancelIntegration(id: IntegrationId): IntegrationState[] {
  const r = rt(id)
  r.epoch++
  r.flow?.abort()
  r.flow = null
  r.session = null
  if (r.status === 'connecting') {
    r.status = r.client ? 'connected' : 'disconnected'
    r.pending = null
    r.needsToken = false
    r.needsClient = false
    r.detail = null
    if (!r.client) {
      r.tools = []
      r.ops = []
      clearPlatformTools(id)
    }
  }
  broadcast()
  return listIntegrations()
}

export function disconnectIntegration(id: IntegrationId): IntegrationState[] {
  const r = rt(id)
  r.epoch++
  r.flow?.abort()
  r.client?.close()
  r.client = null
  r.tools = []
  r.ops = []
  clearPlatformTools(id)
  deleteSecret(`int:${id}`)
  deleteSecret(`int:${id}:client`)
  db().del('integrations', id)
  r.status = 'disconnected'
  r.account = null
  r.detail = null
  r.pending = null
  r.needsToken = false
  r.needsClient = false
  r.redirectUri = null
  r.connectedAt = null
  r.session = null
  r.flow = null
  log.info(`تكامل ${id}: مفصول`)
  broadcast()
  return listIntegrations()
}

export async function refreshIntegration(id: IntegrationId): Promise<IntegrationState[]> {
  const r = rt(id)
  r.epoch++
  const epoch = r.epoch
  r.flow?.abort()
  const flow = new AbortController()
  r.flow = flow
  r.status = 'connecting'
  r.detail = null
  broadcast()
  const kind = PLATFORMS[id].authKind
  const oauth = kind === 'oauth-dcr' || kind === 'oauth-manual'
  let token: string | null
  let tokenType: string | undefined
  if (oauth && id !== 'supabase') {
    const cred = await freshCredential(id)
    token = cred?.accessToken ?? null
    tokenType = cred?.tokenType
  } else token = await tokenFor(id)
  if (staleRuntime(id, r, epoch)) return listIntegrations()
  if (token === null && kind !== 'none' && !PLATFORMS[id].optionalToken) fail(id, 'لا يوجد تفويض محفوظ — أعد الربط من مركز التكاملات')
  else await establish(id, token ?? '', flow.signal, epoch, tokenType)
  if (r.flow === flow) r.flow = null
  return listIntegrations()
}

function record(platform: IntegrationId, tool: string, title: string, ok: boolean, ms: number): void {
  const r = rt(platform)
  r.ops = [{ id: uid('op_'), platform, tool, title, ok, ms, at: Date.now() }, ...r.ops].slice(0, MAX_OPERATIONS)
  log.info(`تكامل ${platform}: ${tool} ${ok ? 'نجحت' : 'فشلت'} (${ms}ms)`)
}

export async function callIntegrationTool(name: string, args: unknown, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
  const entry = integrationToolEntry(name)
  if (!entry) throw new Error(`أداة تكامل غير معروفة: ${name}`)
  const r = rt(entry.platform)
  if (!r.client) throw new Error(`منصة ${PLATFORMS[entry.platform]?.name.en ?? entry.platform} غير متصلة`)
  const epoch = r.epoch
  const started = Date.now()
  const isStale = () => staleRuntime(entry.platform, r, epoch)
  const recordIfCurrent = (ok: boolean) => {
    if (isStale()) return
    record(entry.platform, entry.tool, entry.title, ok, Date.now() - started)
    broadcast()
  }
  try {
    const res = await r.client.callTool(entry.tool, args, signal)
    recordIfCurrent(!res.isError)
    return res
  } catch (e) {
    if (e instanceof McpError && e.auth && !isCustomPlatform(entry.platform)) {
      const cred = entry.platform === 'supabase' ? null : await freshCredential(entry.platform, true)
      const fresh = entry.platform === 'supabase' ? await supabaseToken(true) : (cred?.accessToken ?? null)
      const established = fresh ? await establish(entry.platform, fresh, signal, epoch, cred?.tokenType) : false
      const client = established ? rt(entry.platform).client : null
      if (client) {
        try {
          const retry = await client.callTool(entry.tool, args, signal)
          recordIfCurrent(!retry.isError)
          return retry
        } catch (retryError) {
          recordIfCurrent(false)
          throw retryError
        }
      }
      if (isStale() || signal.aborted) throw e
      fail(entry.platform, 'انتهت صلاحية التفويض — أعد الربط من مركز التكاملات')
      throw new Error('انتهت صلاحية التفويض — أعد الربط من مركز التكاملات')
    }
    recordIfCurrent(false)
    throw e
  }
}

export function integrationsPromptSection(enabled?: IntegrationId[] | null): string {
  const lines: string[] = []
  const connectable: string[] = []
  for (const id of PLATFORM_IDS) {
    if (!isConnectorEnabled(enabled, id)) continue
    const r = rt(id)
    const count = r.status === 'connected' ? toolInfos(id, r.tools).length : 0
    if (!count) {
      const p = PLATFORMS[id]
      connectable.push(`- ${id} — ${promptText(p.name.en, 40)} [${p.category.en}${r.status === 'disconnected' ? '' : `, ${r.status}`}]: ${promptText(p.description.en, 110)}`)
      continue
    }
    const account = r.account ? ` (account: ${promptText(r.account, 80)})` : ''
    lines.push(`- ${promptText(PLATFORMS[id].name.en, 60)}${account}: ${count} tools exposed with the \`${id}_\` prefix; each tool's schema describes its parameters and results.`)
  }
  for (const m of customMeta()) {
    const id = customPlatformId(m.slug)
    const r = rt(id)
    const count = toolInfos(id, r.tools).length
    if (r.status === 'connected' && count) lines.push(`- ${promptText(m.name, 80)} (custom MCP): ${count} tools exposed with the \`${id}_\` prefix; each tool's schema describes its parameters and results.`)
  }
  const connected = lines.length ? `# CONNECTED PLATFORMS\n${lines.join('\n')}` : ''
  const available = connectable.length
    ? `# CONNECTABLE PLATFORMS\nBuilt into Pilot but not linked in this session yet. The user links one from the Integrations button in the workspace rail (Apps & integrations); once linked, its tools join the CONNECTED PLATFORMS list with the \`<id>_\` prefix. Custom MCP servers are added from the same window.\n${connectable.join('\n')}`
    : ''
  return [connected, available].filter(Boolean).join('\n\n')
}

interface CustomMcpConfig {
  slug: string
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

interface CustomMeta {
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
}

const customMeta = (): Array<{ slug: string } & CustomMeta> =>
  (db().all<CustomMeta>('custom_mcps') as Array<{ slug: string } & CustomMeta>).map((m) => {
    const slug = (m as { slug?: string }).slug ?? ''
    return { ...m, slug }
  })

function loadCustomConfig(slug: string): CustomMcpConfig | null {
  const raw = readSecret(`custom-mcp:${slug}`)
  if (!raw) return null
  try {
    return JSON.parse(raw) as CustomMcpConfig
  } catch {
    return null
  }
}

function customPlatformId(slug: string): IntegrationId {
  return `custom_${slug}` as IntegrationId
}

function slugifyName(name: string): string {
  const base = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  if (base) return base
  let hash = 5381
  for (const ch of String(name ?? '')) hash = ((hash * 33) ^ (ch.codePointAt(0) ?? 0)) >>> 0
  return `mcp_${hash.toString(36)}`
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= 50) break
    const cleanKey = key.trim()
    if (!cleanKey) continue
    out[cleanKey] = String(val).slice(0, 2048)
  }
  return Object.keys(out).length ? out : undefined
}

function customTransport(cfg: CustomMcpConfig): McpTransport {
  if (cfg.transport === 'stdio') return stdioTransport(cfg.command ?? '', cfg.args ?? [], cfg.env ?? {})
  return httpTransport(cfg.url ?? '', cfg.headers ?? {})
}

async function establishCustom(slug: string): Promise<boolean> {
  const cfg = loadCustomConfig(slug)
  const id = customPlatformId(slug)
  const r = rt(id)
  const epoch = r.epoch
  const isStale = () => staleRuntime(id, r, epoch)
  if (!cfg) {
    if (!isStale()) {
      r.client?.close()
      r.client = null
      r.tools = []
      clearPlatformTools(id)
      r.status = 'error'
      r.detail = 'إعداد الموصل المخصص مفقود'
      broadcast()
    }
    return false
  }
  let client: McpClient | null = null
  try {
    r.status = 'connecting'
    broadcast()
    client = await McpClient.connect(customTransport(cfg))
    if (isStale()) {
      client.close()
      return false
    }
    const tools = await client.listTools()
    if (isStale()) {
      client.close()
      return false
    }
    r.client?.close()
    r.client = client
    r.tools = tools
    r.status = 'connected'
    r.detail = null
    r.account = cfg.name
    await publishTools(id, tools)
    log.info(`موصل مخصص ${slug}: متصل — ${tools.length} أداة`)
    broadcast()
    return true
  } catch (e) {
    client?.close()
    if (isStale()) return false
    r.client?.close()
    r.client = null
    r.tools = []
    r.status = 'error'
    r.detail = errMsg(e)
    clearPlatformTools(id)
    log.warn(`موصل مخصص ${slug}: ${errMsg(e)}`)
    broadcast()
    return false
  }
}

export function listCustomMcps(): CustomMcpInfo[] {
  return customMeta().map((m) => {
    const r = rt(customPlatformId(m.slug))
    return {
      slug: m.slug,
      name: m.name,
      transport: m.transport,
      url: m.url,
      command: m.command,
      status: r.status,
      detail: r.detail,
      tools: toolInfos(customPlatformId(m.slug), r.tools)
    }
  })
}

function broadcastCustom(): void {
  send('integrations:changed', listIntegrations())
}

export async function addCustomMcp(input: CustomMcpInput): Promise<CustomMcpInfo[]> {
  const name = String(input?.name ?? '').trim().slice(0, 80)
  if (!name) throw new Error('اسم الموصل مطلوب')
  const slug = slugifyName(name)
  if (customMeta().some((m) => m.slug === slug)) throw new Error(`يوجد موصل مخصص بالاسم «${name}» مسبقاً`)
  const transport = input.transport === 'stdio' ? 'stdio' : 'http'
  const cfg: CustomMcpConfig = { slug, name, transport }
  if (transport === 'http') {
    const url = String(input.url ?? '').trim()
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('رابط خادم MCP يجب أن يبدأ بـ http:// أو https://')
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) throw new Error('رابط خادم MCP يجب أن يبدأ بـ http:// أو https://')
    cfg.url = url
    const headers = stringRecord(input.headers)
    if (headers) cfg.headers = headers
  } else {
    const command = String(input.command ?? '').trim()
    if (!command || command.includes('\u0000')) throw new Error('أمر خادم MCP مطلوب لخادمات stdio')
    cfg.command = command
    cfg.args = Array.isArray(input.args) ? input.args.slice(0, 100).map((arg) => String(arg).slice(0, 4096)) : []
    const env = stringRecord(input.env)
    if (env) cfg.env = env
  }
  saveSecret(`custom-mcp:${slug}`, JSON.stringify(cfg))
  db().put('custom_mcps', slug, { slug, name, transport, url: cfg.url, command: cfg.command } satisfies { slug: string } & CustomMeta)
  await establishCustom(slug)
  broadcastCustom()
  return listCustomMcps()
}

export function removeCustomMcp(slugRaw: string): CustomMcpInfo[] {
  const slug = slugifyName(String(slugRaw ?? '').trim())
  const id = customPlatformId(slug)
  const r = runtimes.get(id)
  if (r) {
    r.epoch++
    r.flow?.abort()
    r.client?.close()
    r.client = null
    r.tools = []
    r.status = 'disconnected'
    runtimes.delete(id)
  }
  clearPlatformTools(id)
  deleteSecret(`custom-mcp:${slug}`)
  db().del('custom_mcps', slug)
  broadcastCustom()
  return listCustomMcps()
}

interface ScannedServer {
  name: string
  transport: 'http' | 'stdio'
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

function readTextCapped(path: string, maxBytes = 2_000_000): string | null {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > maxBytes) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readJsonFile(path: string): Record<string, unknown> | null {
  const text = readTextCapped(path)
  if (text === null) return null
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function serversFromRecord(record: unknown, containerKeys: string[]): ScannedServer[] {
  if (!record || typeof record !== 'object') return []
  const root = record as Record<string, unknown>
  let bag: Record<string, unknown> | null = null
  for (const k of containerKeys) {
    const v = root[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) { bag = v as Record<string, unknown>; break }
  }
  if (!bag) bag = root
  const out: ScannedServer[] = []
  for (const [name, raw] of Object.entries(bag)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const spec = raw as Record<string, unknown>
    const envRec = stringRecord(spec.env ?? spec.environment)
    const headers = stringRecord(spec.headers)
    const url = typeof spec.url === 'string' ? spec.url : typeof spec.endpoint === 'string' ? spec.endpoint : undefined
    const commandArr = Array.isArray(spec.command) ? spec.command.map(String) : null
    const command = commandArr ? commandArr[0] : typeof spec.command === 'string' ? spec.command : undefined
    const args = commandArr ? commandArr.slice(1) : Array.isArray(spec.args) ? spec.args.map(String) : undefined
    const type = typeof spec.type === 'string' ? spec.type : ''
    if ((type === 'http' || type === 'sse' || type === 'remote') && url) out.push({ name, transport: 'http', url, headers, env: envRec })
    else if (command) out.push({ name, transport: 'stdio', command, args, env: envRec })
    else if (url) out.push({ name, transport: 'http', url, headers, env: envRec })
  }
  return out
}

export function parseCodexToml(raw: string): ScannedServer[] {
  const unescapeBasic = (value: string): string =>
    value.replace(/\\(.)/g, (_m, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch === 'r' ? '\r' : ch))
  const byName = new Map<string, ScannedServer>()
  const envByName = new Map<string, Record<string, string>>()
  const headersByName = new Map<string, Record<string, string>>()
  const sections = raw.split(/^\s*(?=\[mcp_servers\.)/m)
  for (const section of sections) {
    const head = /^\[mcp_servers\.([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_-]+))?\]/.exec(section.trim()) ?? /^\[mcp_servers\]/.exec(section.trim())
    if (!head) continue
    const name = head[1]
    if (!name) continue
    const sub = head[2]
    const lines = section.split(/\r?\n/)
    const bodyLines: string[] = []
    for (let i = 0; i < lines.length; i++) {
      if (i > 0 && /^\s*\[/.test(lines[i])) break
      bodyLines.push(lines[i])
    }
    const body = bodyLines.join('\n')
    const captures = (text: string): Array<[string, string]> => {
      const records: Array<[string, string]> = []
      for (const em of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g)) {
        records.push([em[1], em[2] !== undefined ? unescapeBasic(em[2]) : em[3]])
      }
      return records
    }
    if (sub === 'env' || sub === 'http_headers') {
      const target = sub === 'env' ? envByName : headersByName
      const existing = target.get(name) ?? {}
      for (const [key, value] of captures(body)) existing[key] = value
      target.set(name, existing)
      continue
    }
    if (sub) continue
    const str = (key: string): string | undefined => {
      const found = captures(body).find(([k]) => k === key)
      return found?.[1]
    }
    const command = str('command')
    const url = str('url')
    const argsM = /^args\s*=\s*\[([\s\S]*?)\]/m.exec(body)
    const args = argsM
      ? [...argsM[1].matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((x) => (x[1] !== undefined ? unescapeBasic(x[1]) : x[2]))
      : undefined
    const env: Record<string, string> = {}
    for (const [key, value] of captures(body)) {
      if (key !== 'command' && key !== 'url') env[key] = value
    }
    if (command) byName.set(name, { name, transport: 'stdio', command, args, env: Object.keys(env).length ? env : undefined })
    else if (url) byName.set(name, { name, transport: 'http', url, env: Object.keys(env).length ? env : undefined })
  }
  for (const server of byName.values()) {
    const extraEnv = envByName.get(server.name)
    if (extraEnv && Object.keys(extraEnv).length) server.env = { ...(server.env ?? {}), ...extraEnv }
    const extraHeaders = headersByName.get(server.name)
    if (extraHeaders && Object.keys(extraHeaders).length && server.transport === 'http') server.headers = { ...(server.headers ?? {}), ...extraHeaders }
  }
  return [...byName.values()]
}

interface ImportSourceFull {
  id: string
  label: string
  scope: 'global' | 'project'
  path: string
  servers: ScannedServer[]
}

function scanImportSourcesFull(wsRoot: string): ImportSourceFull[] {
  const home = homedir()
  const sources: ImportSourceFull[] = []
  const defs: Array<{ id: string; label: string; scope: 'global' | 'project'; path: string; kind: 'claude' | 'cursor' | 'vscode' | 'opencode' | 'codex' }> = [
    { id: 'claude-global', label: 'Claude Code (global)', scope: 'global', path: join(home, '.claude.json'), kind: 'claude' },
    { id: 'cursor-global', label: 'Cursor (global)', scope: 'global', path: join(home, '.cursor', 'mcp.json'), kind: 'cursor' },
    { id: 'cursor-project', label: 'Cursor (project)', scope: 'project', path: join(wsRoot, '.cursor', 'mcp.json'), kind: 'cursor' },
    { id: 'vscode-global', label: 'VS Code (global)', scope: 'global', path: join(home, '.config', 'Code', 'User', 'mcp.json'), kind: 'vscode' },
    { id: 'vscode-global-win', label: 'VS Code (global)', scope: 'global', path: join(home, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'), kind: 'vscode' },
    { id: 'vscode-project', label: 'VS Code (project)', scope: 'project', path: join(wsRoot, '.vscode', 'mcp.json'), kind: 'vscode' },
    { id: 'opencode-global', label: 'OpenCode (global)', scope: 'global', path: join(home, '.config', 'opencode', 'opencode.json'), kind: 'opencode' },
    { id: 'opencode-project', label: 'OpenCode (project)', scope: 'project', path: join(wsRoot, 'opencode.json'), kind: 'opencode' },
    { id: 'codex-global', label: 'Codex (global)', scope: 'global', path: join(home, '.codex', 'config.toml'), kind: 'codex' }
  ]
  for (const def of defs) {
    try {
      if (!existsSync(def.path)) continue
      let servers: ScannedServer[] = []
      if (def.kind === 'codex') {
        const text = readTextCapped(def.path)
        if (text === null) continue
        servers = parseCodexToml(text)
      } else {
        const json = readJsonFile(def.path)
        if (!json) continue
        servers = serversFromRecord(json, def.kind === 'opencode' ? ['mcp'] : def.kind === 'vscode' ? ['servers', 'mcpServers'] : ['mcpServers'])
      }
      if (servers.length) sources.push({ id: def.id, label: def.label, scope: def.scope, path: def.path, servers })
    } catch {}
  }
  return sources
}

function slugForImport(name: string): string {
  return slugifyName(String(name).slice(0, 80))
}

export function scanMcpImports(): McpImportSource[] {
  const wsRoot = getSettings().workspaceRoot
  const existing = new Set(customMeta().map((m) => m.slug))
  return scanImportSourcesFull(wsRoot).map((s) => ({
    id: s.id,
    label: s.label,
    scope: s.scope,
    path: s.path,
    servers: s.servers.map((sv) => ({
      name: sv.name,
      transport: sv.transport,
      url: sv.url,
      command: sv.command,
      args: sv.args,
      envKeys: Object.keys(sv.env ?? {}),
      headerKeys: Object.keys(sv.headers ?? {}),
      skipReason: existing.has(slugForImport(sv.name)) ? 'sameNameExists' : undefined
    }))
  }))
}

export async function importMcpServers(selections: Array<{ sourceId: string; name: string }>, target: 'global' | 'project'): Promise<McpImportResult> {
  const wsRoot = getSettings().workspaceRoot
  const sources = scanImportSourcesFull(wsRoot)
  const result: McpImportResult = { imported: [], skipped: [], failed: [] }
  const projectRecords: Array<Record<string, unknown>> = []
  const seenSelections = new Set<string>()
  for (const rawSel of selections) {
    const sel = { sourceId: String(rawSel?.sourceId ?? ''), name: String(rawSel?.name ?? '') }
    const selectionKey = `${sel.sourceId}\n${sel.name}`
    if (!sel.sourceId || !sel.name || seenSelections.has(selectionKey)) continue
    seenSelections.add(selectionKey)
    const source = sources.find((s) => s.id === sel.sourceId)
    const server = source?.servers.find((sv) => sv.name === sel.name)
    if (!source || !server) {
      result.failed.push({ name: sel.name, error: 'source server not found (re-scan first)' })
      continue
    }
    const slug = slugForImport(server.name)
    if (customMeta().some((m) => m.slug === slug)) {
      result.skipped.push({ name: server.name, reason: 'sameNameExists' })
      continue
    }
    try {
      await addCustomMcp({ name: server.name, transport: server.transport, url: server.url, command: server.command, args: server.args, env: server.env, headers: server.headers })
      const info = listCustomMcps().find((m) => m.slug === slug)
      if (!info || info.status !== 'connected') {
        const detail = info?.detail || 'connection failed'
        removeCustomMcp(slug)
        result.failed.push({ name: server.name, error: detail })
        continue
      }
      result.imported.push(server.name)
      if (target === 'project') {
        projectRecords.push({ name: server.name, transport: server.transport, url: server.url, command: server.command, args: server.args ?? [], envKeys: server.transport === 'stdio' ? Object.keys(server.env ?? {}) : [] })
      }
    } catch (e) {
      result.failed.push({ name: server.name, error: errMsg(e) })
    }
  }
  if (target === 'project' && projectRecords.length) {
    try {
      const dir = join(wsRoot, '.agent')
      mkdirSync(dir, { recursive: true })
      const file = join(dir, 'mcp-servers.json')
      const prev = readJsonFile(file)
      const prevList = Array.isArray(prev?.servers) ? (prev?.servers as Array<Record<string, unknown>>) : []
      const merged = [...prevList]
      for (const rec of projectRecords) {
        const idx = merged.findIndex((r) => r.name === rec.name)
        if (idx >= 0) merged[idx] = rec
        else merged.push(rec)
      }
      writeFileSync(file, JSON.stringify({ servers: merged }, null, 2), 'utf8')
    } catch (e) {
      for (const rec of projectRecords) {
        const recName = String(rec.name)
        const idx = result.imported.indexOf(recName)
        if (idx >= 0) result.imported.splice(idx, 1)
        result.failed.push({ name: recName, error: `project record write failed: ${errMsg(e)}` })
      }
    }
  }
  return result
}

export function initIntegrations(): void {
  for (const id of PLATFORM_IDS) {
    const meta = db().get<{ account: string | null; connectedAt: number | null }>('integrations', id)
    const r = rt(id)
    if (meta) {
      r.account = meta.account
      r.connectedAt = meta.connectedAt
    }
    void (async () => {
      const epoch = r.epoch
      const kind = PLATFORMS[id].authKind
      const oauth = kind === 'oauth-dcr' || kind === 'oauth-manual'
      let token: string | null
      let tokenType: string | undefined
      if (oauth && id !== 'supabase') {
        const cred = await freshCredential(id)
        token = cred?.accessToken ?? null
        tokenType = cred?.tokenType
      } else token = await tokenFor(id)
      if (staleRuntime(id, r, epoch)) return
      if (token) await establish(id, token, undefined, epoch, tokenType)
      else if (meta && (kind === 'none' || PLATFORMS[id].optionalToken)) await establish(id, '', undefined, epoch)
      else if (meta) db().del('integrations', id)
    })()
  }
  for (const m of customMeta()) void establishCustom(m.slug)
}

export function shutdownIntegrations(): void {
  for (const id of PLATFORM_IDS) {
    const r = rt(id)
    r.epoch++
    r.flow?.abort()
    r.client?.close()
    r.client = null
  }
  for (const m of customMeta()) {
    const r = rt(customPlatformId(m.slug))
    r.epoch++
    r.flow?.abort()
    r.client?.close()
    r.client = null
  }
}
