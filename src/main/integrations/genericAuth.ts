import { createHash, randomBytes } from 'crypto'
import type { IntegrationId } from '@shared/types'
import { PLATFORMS } from '@shared/integrations'

export interface AuthServer {
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  issuer?: string
}

export interface DiscoveredAuth {
  needsAuth: boolean
  server?: AuthServer
  scope?: string
  resource?: string
}

export interface StoredClient {
  clientId: string
  clientSecret?: string
}

export interface MakeSessionOptions {
  found?: DiscoveredAuth
  storedClient?: StoredClient
}

interface ProtectedResource {
  authorizationServers: string[]
  resource?: string
}

export interface OAuthSession {
  clientId: string
  clientSecret?: string
  redirectUri: string
  state: string
  verifier: string
  challenge: string
  server: AuthServer
  scope?: string
  resource?: string
  issuer?: string
  tokenType?: string
}

export interface StoredCredential {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  clientId?: string
  clientSecret?: string
  resource?: string
  tokenType?: string
  issuer?: string
}

const secureUrl = (raw: string): string | null => {
  try {
    const u = new URL(raw)
    if (u.username || u.password) return null
    if (u.protocol === 'https:') return raw
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) return raw
  } catch {}
  return null
}

const issuerKey = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || !secureUrl(raw)) return null
  return new URL(raw).href.replace(/\/+$/, '')
}

const sessionIssuer = (session: OAuthSession): string | undefined => session.issuer ?? issuerKey(session.server.issuer) ?? undefined

function assertPinnedIssuer(session: OAuthSession, issuer: unknown): void {
  const pinned = sessionIssuer(session)
  if (!pinned || typeof issuer !== 'string') return
  if (issuerKey(issuer) !== pinned) throw new Error('استجابة التفويض لا تطابق الخادم المثبّت')
}

function deadlineSignal(signal?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  const onAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

async function readBody(res: Response): Promise<string> {
  if (!res.body) return res.text()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let out = ''
  let total = 0
  for (;;) {
    const { done: end, value } = await reader.read()
    if (end) break
    total += value.length
    if (total > 1_000_000) {
      await reader.cancel().catch(() => {})
      throw new Error('استجابة الخادم أكبر من الحد المسموح')
    }
    out += decoder.decode(value, { stream: true })
  }
  return out + decoder.decode()
}

const json = async <T>(url: string, init?: RequestInit, signal?: AbortSignal): Promise<T> => {
  if (!secureUrl(url)) throw new Error('رابط غير آمن')
  const bounded = deadlineSignal(signal)
  try {
    let current = url
    let currentInit = init
    for (let hop = 0; ; hop++) {
      const res = await fetch(current, { ...currentInit, signal: bounded.signal, redirect: 'manual' })
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {})
        const location = res.headers.get('location')
        const method = (currentInit?.method ?? 'GET').toUpperCase()
        let next: string | null = null
        try { next = location ? new URL(location, current).href : null } catch {}
        const followable = method === 'GET' || method === 'HEAD' || res.status === 307 || res.status === 308
        if (hop >= 3 || !next || !secureUrl(next) || !followable) throw new Error(`HTTP ${res.status}`)
        current = next
        continue
      }
      const text = await readBody(res)
      let data: unknown
      try { data = JSON.parse(text) } catch { throw new Error(`استجابة غير صالحة من ${new URL(current).host}: ${text.slice(0, 160)}`) }
      if (!res.ok) {
        const d = data as { error_description?: string; error?: string; message?: string }
        throw new Error(d?.error_description ?? d?.error ?? d?.message ?? `HTTP ${res.status}`)
      }
      return data as T
    }
  } finally {
    bounded.done()
  }
}

function challengeHeader(raw: string): { resource?: string; scope?: string; authorizationUri?: string } {
  const resource = /resource_metadata="([^"]+)"/i.exec(raw)?.[1]
  const scope = /(?:^|[\s,])scope="([^"]+)"/i.exec(raw)?.[1]
  const authorizationUri = /authorization_uri="([^"]+)"/i.exec(raw)?.[1]
  return { resource, scope, authorizationUri }
}

async function probe(serverUrl: string, signal?: AbortSignal): Promise<{ challenge: ReturnType<typeof challengeHeader>; needsAuth: boolean }> {
  const bounded = deadlineSignal(signal)
  try {
    let res: Response
    try {
      res = await fetch(serverUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Pilot', version: '1.0.0' } } }),
        signal: bounded.signal,
        redirect: 'manual'
      })
    } catch (e) {
      if (signal?.aborted) throw e
      throw new Error('تعذّر الاتصال بخادم MCP')
    }
    const challenge = challengeHeader(res.headers.get('www-authenticate') ?? '')
    const status = res.status
    await res.body?.cancel().catch(() => {})
    if (res.ok) return { challenge: {}, needsAuth: false }
    if (status === 401 || status === 403) return { challenge, needsAuth: true }
    throw new Error(`خادم MCP أعاد ${status}`)
  } finally {
    bounded.done()
  }
}

async function protectedResource(metadataUrl: string, signal?: AbortSignal): Promise<ProtectedResource> {
  const d = await json<Record<string, unknown>>(metadataUrl, undefined, signal)
  const servers = Array.isArray(d.authorization_servers) ? d.authorization_servers.filter((x): x is string => typeof x === 'string') : []
  return {
    authorizationServers: servers,
    resource: typeof d.resource === 'string' ? d.resource : undefined
  }
}

function metadataCandidates(as: string, serverUrl: string, explicit?: string): string[] {
  const out: string[] = []
  if (explicit) out.push(explicit)
  const normalized = as.replace(/\/+$/, '')
  out.push(`${normalized}/.well-known/oauth-authorization-server`)
  try {
    const u = new URL(normalized)
    out.push(`${u.origin}/.well-known/oauth-authorization-server`)
  } catch {}
  try {
    out.push(`${new URL(serverUrl).origin}/.well-known/oauth-authorization-server`)
  } catch {}
  return [...new Set(out)]
}

async function authServer(as: string, serverUrl: string, explicit?: string, signal?: AbortSignal): Promise<AuthServer> {
  for (const url of metadataCandidates(as, serverUrl, explicit)) {
    if (!secureUrl(url)) continue
    try {
      const d = await json<Record<string, unknown>>(url, undefined, signal)
      if (typeof d.authorization_endpoint !== 'string' || typeof d.token_endpoint !== 'string') continue
      const authorizationEndpoint = secureUrl(d.authorization_endpoint)
      const tokenEndpoint = secureUrl(d.token_endpoint)
      if (!authorizationEndpoint || !tokenEndpoint) continue
      const issuer = issuerKey(d.issuer)
      if (typeof d.issuer === 'string' && !issuer) continue
      return {
        authorizationEndpoint,
        tokenEndpoint,
        registrationEndpoint: typeof d.registration_endpoint === 'string' ? secureUrl(d.registration_endpoint) ?? undefined : undefined,
        issuer: issuer ?? undefined
      }
    } catch {}
  }
  throw new Error(`لم يُعثر على بيانات خادم التفويض لـ ${as}`)
}

export async function discover(id: IntegrationId, signal?: AbortSignal): Promise<DiscoveredAuth> {
  const connector = PLATFORMS[id]
  const { challenge, needsAuth } = await probe(connector.url, signal)
  const oauth = connector.authKind === 'oauth-dcr' || connector.authKind === 'oauth-manual'
  if (!needsAuth && !oauth) return { needsAuth: false }
  let metadataUrl = new URL('/.well-known/oauth-protected-resource' + new URL(connector.url).pathname, connector.url).href
  if (challenge.resource) {
    try { metadataUrl = new URL(challenge.resource, connector.url).href } catch {}
  }
  let resource: ProtectedResource | null = null
  try { resource = await protectedResource(metadataUrl, signal) } catch {}
  if (!needsAuth && !resource?.authorizationServers?.length) return { needsAuth: false }
  const bases = [...new Set([...(resource?.authorizationServers ?? []), new URL(connector.url).origin])]
  let server: AuthServer | undefined
  let first = true
  for (const base of bases) {
    try {
      server = await authServer(base, connector.url, first ? challenge.authorizationUri : undefined, signal)
      break
    } catch {}
    first = false
  }
  if (!server) throw new Error(`لم يُعثر على بيانات خادم التفويض لـ ${bases[0] ?? connector.url}`)
  const scope = connector.scopes ?? challenge.scope
  return { needsAuth: true, server, scope, resource: resource?.resource }
}

export async function registerClient(server: AuthServer, redirectUri: string, signal?: AbortSignal): Promise<{ clientId: string; clientSecret?: string }> {
  if (!server.registrationEndpoint) throw new Error('هذا الموصل لا يدعم تسجيل العملاء التلقائي — أدخل Client ID وClient Secret')
  const body = {
    client_name: 'Pilot',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'client_secret_post'
  }
  const d = await json<{ client_id?: string; client_secret?: string }>(server.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }, signal)
  if (!d.client_id) throw new Error('استجابة تسجيل العميل غير مكتملة')
  return { clientId: d.client_id, clientSecret: d.client_secret }
}

export async function authorizeUrl(session: OAuthSession): Promise<string> {
  if (!secureUrl(session.server.authorizationEndpoint)) throw new Error('رابط تفويض غير آمن')
  const url = new URL(session.server.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', session.clientId)
  url.searchParams.set('redirect_uri', session.redirectUri)
  url.searchParams.set('code_challenge', session.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', session.state)
  if (session.scope) url.searchParams.set('scope', session.scope)
  if (session.resource) url.searchParams.set('resource', session.resource)
  if (url.hostname === 'accounts.google.com') {
    url.searchParams.set('access_type', 'offline')
    url.searchParams.set('prompt', 'consent')
  }
  return url.href
}

const expiry = (secs?: number): number =>
  Date.now() + (typeof secs === 'number' && Number.isFinite(secs) && secs > 0 ? secs * 1000 : 3600_000)

const form = (values: Record<string, string | undefined>): URLSearchParams => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(values)) if (v) p.set(k, v)
  return p
}

export async function exchangeCode(session: OAuthSession, code: string, signal?: AbortSignal): Promise<StoredCredential> {
  const d = await json<{ access_token?: string; refresh_token?: string; expires_in?: number; token_type?: string; issuer?: string; error?: string; error_description?: string }>(session.server.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form({
      grant_type: 'authorization_code',
      code,
      redirect_uri: session.redirectUri,
      client_id: session.clientId,
      client_secret: session.clientSecret,
      code_verifier: session.verifier,
      resource: session.resource
    })
  }, signal)
  if (!d.access_token) throw new Error(d.error_description ?? d.error ?? 'لم يُرجع خادم التفويض توكنًا')
  assertPinnedIssuer(session, d.issuer)
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token,
    expiresAt: expiry(d.expires_in),
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    resource: session.resource,
    tokenType: d.token_type ?? session.tokenType,
    issuer: sessionIssuer(session)
  }
}

export async function refreshCredential(session: OAuthSession, refreshToken: string, signal?: AbortSignal): Promise<StoredCredential> {
  const d = await json<{ access_token?: string; refresh_token?: string; expires_in?: number; token_type?: string; issuer?: string; error?: string; error_description?: string }>(session.server.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: session.clientId,
      client_secret: session.clientSecret,
      resource: session.resource
    })
  }, signal)
  if (!d.access_token) throw new Error(d.error_description ?? d.error ?? 'فشل تحديث التوكن')
  assertPinnedIssuer(session, d.issuer)
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token ?? refreshToken,
    expiresAt: expiry(d.expires_in),
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    resource: session.resource,
    tokenType: d.token_type ?? session.tokenType,
    issuer: sessionIssuer(session)
  }
}

export async function makeSession(id: IntegrationId, redirectUri: string, manual?: { clientId?: string; clientSecret?: string }, signal?: AbortSignal, opts?: MakeSessionOptions): Promise<OAuthSession> {
  const found = opts?.found ?? (await discover(id, signal))
  if (!found.server) throw new Error('هذا الموصل لا يتطلب تفويضًا')
  const authorizationEndpoint = secureUrl(found.server.authorizationEndpoint)
  const tokenEndpoint = secureUrl(found.server.tokenEndpoint)
  if (!authorizationEndpoint || !tokenEndpoint) throw new Error('بيانات خادم التفويض غير آمنة')
  const server: AuthServer = {
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: found.server.registrationEndpoint ? secureUrl(found.server.registrationEndpoint) ?? undefined : undefined,
    issuer: issuerKey(found.server.issuer) ?? undefined
  }
  const storedId = opts?.storedClient?.clientId?.trim() ?? ''
  const mayReuseStored = !!storedId && (!!server.registrationEndpoint || PLATFORMS[id].authKind === 'oauth-manual')
  const client = manual?.clientId
    ? { clientId: manual.clientId, clientSecret: manual.clientSecret }
    : mayReuseStored
      ? { clientId: storedId, clientSecret: opts?.storedClient?.clientSecret }
      : await registerClient(server, redirectUri, signal)
  const verifier = randomBytes(48).toString('base64url')
  return {
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    redirectUri,
    state: randomBytes(18).toString('base64url'),
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    server,
    scope: found.scope,
    resource: found.resource,
    issuer: server.issuer
  }
}
