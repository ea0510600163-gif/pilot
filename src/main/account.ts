import { randomBytes, timingSafeEqual } from 'crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { ACCOUNT_PUBLISHABLE_KEY, ACCOUNT_SERVICE_URL, BILLING_SITE } from '@shared/accountService'
import { canManageProviders, setProviderAccess } from './store/providerAccess'
import { send } from './bus'
import { deleteSecret, readSecret, saveSecret } from './store/secrets'
import { openExternalUrl } from './util/openExternal'
import { log } from './logger'
import type { AccountActivation, AccountActivityEntry, AccountState, AccountWallet } from '@shared/ipc'
import type { Lang } from '@shared/types'

function accountPage(page: 'plans' | 'sign-in', language: Lang): URL {
  const url = new URL(page, BILLING_SITE)
  if (language === 'en') url.searchParams.set('lang', language)
  return url
}

const SESSION_KEY = 'account:session'
const FLOW_KEY = 'account:flow'
const DEVICE_KEY = 'account:device-key'
const LAST_EMAIL_KEY = 'account:last-email'
const FLOW_DURATION = 20 * 60 * 1000
const LICENSE = /^[A-Za-z0-9-]{8,64}$/

type AccountSession = { access_token: string; refresh_token: string; expires_at: number; user: { id?: string; email: string; email_confirmed_at: string } }
type AccountFlow = { state: string; expires: number }
let error: string | null = null
let refreshPromise: Promise<AccountSession> | null = null
let walletPromise: Promise<AccountWallet> | null = null
let signInFlight: { key: string; promise: Promise<boolean> } | null = null
let refreshGeneration = -1
let generation = 0
let accessTimer: ReturnType<typeof setTimeout> | undefined

function updateProviderAccess(wallet: AccountWallet | null) {
  const previous = canManageProviders()
  const until = setProviderAccess(wallet)
  clearTimeout(accessTimer)
  if (previous !== canManageProviders()) send('providers:changed', null)
  if (canManageProviders()) {
    accessTimer = setTimeout(() => {
      if (!canManageProviders()) send('providers:changed', null)
      void accountWallet().catch((error) => log.warn('تعذّر تحديث الاشتراك', String(error)))
    }, Math.min(900_000, Math.max(1, until - Date.now())))
    accessTimer.unref()
  }
}

function resetProviderAccess() {
  walletPromise = null
  updateProviderAccess(null)
  return ++generation
}
let flowGeneration = 0
let signInServer: Server | null = null
let signInUrl: string | null = null
let walletRefreshTimer: ReturnType<typeof setTimeout> | null = null
let cachedDeviceKey: string | null = null
let welcomeClaimKey: string | null = null
let cachedUserId: string | null = null

export function cachedAccountUserId(): string | null {
  return cachedUserId
}

function rememberUserId(user: { id?: unknown } | undefined): void {
  if (user && typeof user.id === 'string' && user.id) cachedUserId = user.id
}

function deviceKey(): string {
  if (cachedDeviceKey) return cachedDeviceKey
  const saved = readSecret(DEVICE_KEY)
  if (saved && /^[a-f0-9]{64}$/i.test(saved)) {
    cachedDeviceKey = saved
    return saved
  }
  const key = randomBytes(32).toString('hex')
  try {
    saveSecret(DEVICE_KEY, key)
  } catch (e) {
    log.warn('تعذّر حفظ مفتاح الجهاز', e instanceof Error ? e.message : String(e))
  }
  cachedDeviceKey = key
  return key
}

function readLastEmail(): string | null {
  try {
    const saved = readSecret(LAST_EMAIL_KEY)
    return saved && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(saved) && saved.length <= 254 ? saved : null
  } catch {
    return null
  }
}

function rememberEmail(email: string): void {
  try {
    saveSecret(LAST_EMAIL_KEY, email)
  } catch (e) {
    log.warn('تعذّر حفظ بريد آخر حساب', e instanceof Error ? e.message : String(e))
  }
}

function isTransientAuthError(e: unknown): boolean {
  if (e instanceof TypeError) return true
  const message = e instanceof Error ? e.message : String(e)
  const name = e instanceof Error ? e.name : ''
  return name === 'AbortError' || name === 'TimeoutError' || /account_auth_(408|425|429|5\d\d)$/.test(message)
}

function readStored<T>(key: string): T | null {
  const raw = readSecret(key)
  if (!raw) return null
  try { return JSON.parse(raw) as T } catch { throw new Error('account_storage_invalid') }
}

function validToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\s\x00-\x1f\x7f]/.test(value)
}

function validSession(value: AccountSession | null): value is AccountSession {
  return !!value && validToken(value.access_token) && validToken(value.refresh_token) && Number.isFinite(value.expires_at) && typeof value.user?.email === 'string' && !!value.user.email && !!value.user.email_confirmed_at
}

function codedError(prefix: string, value: unknown, fallback: string): string {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,60}$/.test(value) ? `${prefix}_${value}` : fallback
}

async function tokenRequest(body: Record<string, string>, grant: string): Promise<AccountSession> {
  const response = await fetch(`${ACCOUNT_SERVICE_URL}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) throw new Error(`account_auth_${response.status}`)
  const data = await response.json() as AccountSession
  if (!validSession(data)) throw new Error('account_invalid_session')
  return data
}

async function session(): Promise<AccountSession | null> {
  const saved = readStored<AccountSession>(SESSION_KEY)
  if (!saved) return null
  if (!validSession(saved)) throw new Error('account_invalid_session')
  rememberUserId(saved.user)
  if (saved.expires_at * 1000 > Date.now() + 60000) return saved
  const currentGeneration = generation
  if (!refreshPromise || refreshGeneration !== currentGeneration) {
    refreshGeneration = currentGeneration
    const pending = tokenRequest({ refresh_token: saved.refresh_token }, 'refresh_token').then((next) => {
      if (generation !== currentGeneration) throw new Error('account_session_changed')
      rememberUserId(next.user)
      saveSecret(SESSION_KEY, JSON.stringify(next))
      return next
    }).catch((e: unknown) => {
      if (generation !== currentGeneration) throw new Error('account_session_changed')
      if (isTransientAuthError(e)) {
        log.warn('تعذّر تجديد جلسة الحساب مؤقتاً — أُبقي الهوية وأعيد المحاولة لاحقاً', e instanceof Error ? e.message : String(e))
        return saved
      }
      cachedUserId = null
      resetProviderAccess()
      deleteSecret(SESSION_KEY)
      throw e
    }).finally(() => { if (refreshPromise === pending) refreshPromise = null })
    refreshPromise = pending
  }
  return refreshPromise
}

export async function accountAccessToken(): Promise<string | null> {
  return (await session())?.access_token ?? null
}

export async function accountUserId(): Promise<string | null> {
  try {
    const saved = readStored<AccountSession>(SESSION_KEY)
    return saved && validSession(saved) && typeof saved.user.id === 'string' && saved.user.id ? saved.user.id : null
  } catch {
    return null
  }
}

export async function accountMadarHeaders(): Promise<Record<string, string>> {
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  return { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}` }
}

export async function activateAccountLicense(licenseKey: string): Promise<AccountActivation> {
  const key = licenseKey.trim()
  if (!LICENSE.test(key)) throw new Error('invalid_license')
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  const response = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/license-activate`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ license_key: key }),
    signal: AbortSignal.timeout(20000)
  }).catch(() => null)
  if (!response) throw new Error('account_license_unavailable')
  const data = await response.json().catch(() => null) as { status?: unknown; delta?: unknown; error?: unknown } | null
  if (!response.ok) throw new Error(codedError('account_license', data?.error, 'account_license_unavailable'))
  if (!data || !['applied', 'stale'].includes(String(data.status))) throw new Error('account_license_invalid_response')
  return { status: data.status as AccountActivation['status'], delta: Number.isSafeInteger(data.delta) ? data.delta as number : undefined }
}

export async function deleteAccount(): Promise<void> {
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  try {
    const sync = await import('./accountSync')
    await sync.deleteAllAccountCloudChats()
  } catch (e) {
    log.warn('تعذّر حذف محادثات الحساب السحابية قبل حذف الحساب — أكمل حذف الحساب', e instanceof Error ? e.message : String(e))
  }
  const response = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/account-delete`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(30000)
  }).catch(() => null)
  if (!response) throw new Error('account_delete_unavailable')
  const data = await response.json().catch(() => null) as { status?: unknown; error?: unknown } | null
  if (!response.ok || data?.status !== 'deleted') throw new Error(codedError('account_delete', data?.error, 'account_delete_unavailable'))
  await signOutAccount()
}

export async function openAccountCheckout(plan: string | null, language: Lang): Promise<void> {
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  const response = await fetch(`${ACCOUNT_SERVICE_URL}/rest/v1/rpc/create_account_bridge_ticket`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) {
    log.warn('تعذّر إنشاء تذكرة جسر الحساب', `HTTP ${response.status}`)
    throw new Error(`account_bridge_${response.status}`)
  }
  const ticket = (await response.json()) as unknown
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) {
    log.warn('تذكرة جسر الحساب بصيغة غير متوقعة', typeof ticket)
    throw new Error('account_bridge_invalid')
  }
  const url = accountPage('plans', language)
  const hash = new URLSearchParams({ bridge: ticket })
  if (plan === 'starter' || plan === 'plus' || plan === 'pro') hash.set('plan', plan)
  url.hash = hash.toString()
  const failure = await openExternalUrl(url.href)
  if (failure) throw new Error('account_open_browser_failed')
}

export function scheduleAccountWalletRefresh(): void {
  if (walletRefreshTimer) clearTimeout(walletRefreshTimer)
  walletRefreshTimer = setTimeout(() => {
    walletRefreshTimer = null
    void accountWallet().catch((error: unknown) => log.warn('تعذّر تحديث محفظة Pilot', error instanceof Error ? error.message : String(error)))
  }, 600)
  walletRefreshTimer.unref?.()
}

export async function accountState(): Promise<AccountState> {
  const lastEmail = readLastEmail()
  try {
    const saved = await session()
    let flow: AccountFlow | null = null
    try { flow = readStored<AccountFlow>(FLOW_KEY) } catch { flow = null }
    return { authenticated: !!saved, email: saved?.user.email ?? null, lastEmail: saved?.user.email ?? lastEmail, pending: !!flow && flow.expires > Date.now(), error }
  } catch {
    return { authenticated: false, email: null, lastEmail, pending: false, error: 'account_unavailable' }
  }
}

async function notify(): Promise<void> {
  send('account:changed', await accountState())
}

function closeSignInServer(): void {
  if (signInServer) {
    signInServer.close()
    signInServer = null
  }
  signInUrl = null
}

function resultPage(ok: boolean): string {
  const title = ok ? 'تم تسجيل الدخول' : 'تعذّر إكمال تسجيل الدخول'
  const body = ok ? 'يمكنك العودة إلى Pilot.' : 'أعد المحاولة من داخل Pilot.'
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><body style="margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#0d0e10;color:#e7e3da;font-family:system-ui,sans-serif"><main style="text-align:center"><h1 style="font-size:20px">${title}</h1><p style="color:#8b8a86">${body}</p></main></body></html>`
}

async function exchangeBridgeTicket(ticket: string): Promise<AccountSession> {
  const exchange = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/account-bridge`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'exchange', ticket }),
    signal: AbortSignal.timeout(15000)
  })
  if (!exchange.ok) throw new Error('account_bridge_exchange_failed')
  const exchanged = await exchange.json().catch(() => null) as { token_hash?: unknown; email?: unknown } | null
  if (!exchanged || typeof exchanged.token_hash !== 'string' || !exchanged.token_hash || typeof exchanged.email !== 'string' || !exchanged.email) throw new Error('account_bridge_exchange_invalid')
  const verify = await fetch(`${ACCOUNT_SERVICE_URL}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash: exchanged.token_hash }),
    signal: AbortSignal.timeout(15000)
  })
  if (!verify.ok) throw new Error('account_bridge_verify_failed')
  const next = await verify.json().catch(() => null) as AccountSession | null
  if (!validSession(next)) throw new Error('account_invalid_session')
  return next
}

function completeSignIn(ticket: string, state: string): Promise<boolean> {
  const key = `${ticket}:${state}`
  if (signInFlight && signInFlight.key === key) return signInFlight.promise
  const promise = completeSignInAttempt(ticket, state)
  signInFlight = { key, promise }
  const clear = () => { if (signInFlight?.promise === promise) signInFlight = null }
  void promise.then(clear, clear)
  return promise
}

async function completeSignInAttempt(ticket: string, state: string): Promise<boolean> {
  const flow = readStored<AccountFlow>(FLOW_KEY)
  if (!flow || flow.expires <= Date.now() || !/^[a-f0-9]{64}$/.test(ticket) || !/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(flow.state) || !timingSafeEqual(Buffer.from(state), Buffer.from(flow.state))) return false
  const currentGeneration = flowGeneration
  try {
    const next = await exchangeBridgeTicket(ticket)
    if (flowGeneration !== currentGeneration) return false
    deleteSecret(FLOW_KEY)
    closeSignInServer()
    resetProviderAccess()
    flowGeneration++
    rememberUserId(next.user)
    saveSecret(SESSION_KEY, JSON.stringify(next))
    rememberEmail(next.user.email)
    error = null
    await notify()
    void import('./accountSync')
      .then((m) => m.onAccountSignedIn())
      .catch((e) => log.warn('تعذّرت مزامنة محادثات الحساب بعد الدخول', e instanceof Error ? e.message : String(e)))
    return true
  } catch {
    if (flowGeneration !== currentGeneration) return false
    error = 'account_sign_in_failed'
    await notify()
    return false
  }
}

async function handleLoopback(req: IncomingMessage, res: ServerResponse, server: Server): Promise<void> {
  if (req.method !== 'GET') {
    res.writeHead(405)
    res.end()
    return
  }
  const address = server.address()
  if (!address || typeof address !== 'object' || req.headers.host !== `127.0.0.1:${address.port}`) {
    res.writeHead(400)
    res.end()
    return
  }
  let url: URL
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1')
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  if (url.pathname !== '/') {
    res.writeHead(404)
    res.end()
    return
  }
  const ticket = url.searchParams.get('ticket') ?? ''
  const state = url.searchParams.get('state') ?? ''
  const ok = await completeSignIn(ticket, state).catch(() => false)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(resultPage(ok))
}

export async function startAccountSignIn(language: Lang): Promise<void> {
  if (signInServer && signInUrl) {
    const url = accountPage('sign-in', language)
    url.hash = new URL(signInUrl).hash
    const failure = await openExternalUrl(url.href)
    if (failure) throw new Error('account_open_browser_failed')
    await notify()
    return
  }
  const currentGeneration = ++flowGeneration
  const state = randomBytes(32).toString('base64url')
  const server = createServer((req, res) => { void handleLoopback(req, res, server) })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') resolve(address.port)
      else reject(new Error('account_loopback_failed'))
    })
  }).catch((e: Error) => {
    server.close()
    throw e
  })
  if (flowGeneration !== currentGeneration) {
    server.close()
    return
  }
  saveSecret(FLOW_KEY, JSON.stringify({ state, expires: Date.now() + FLOW_DURATION }))
  error = null
  signInServer = server
  const timer = setTimeout(() => {
    if (signInServer === server) {
      closeSignInServer()
      deleteSecret(FLOW_KEY)
      void notify()
    }
  }, FLOW_DURATION)
  timer.unref()
  const url = accountPage('sign-in', language)
  const remembered = readLastEmail()
  url.hash = new URLSearchParams({ desktop: '1', state, port: String(port), ...(remembered ? { email: remembered } : {}) }).toString()
  signInUrl = url.href
  const failure = await openExternalUrl(signInUrl)
  if (failure) {
    if (flowGeneration === currentGeneration && signInServer === server) {
      closeSignInServer()
      deleteSecret(FLOW_KEY)
    }
    throw new Error('account_open_browser_failed')
  }
  if (flowGeneration !== currentGeneration) return
  await notify()
}

export async function handleAccountLink(raw: string): Promise<void> {
  let url: URL
  try { url = new URL(raw) } catch { return }
  if (url.protocol !== 'nt-studio:' || url.hostname !== 'account' || url.username || url.password || url.port || url.hash) return
  if (url.pathname === '/open') return
  if (url.pathname !== '/sign-in') return
  const ticket = url.searchParams.get('ticket') ?? ''
  const state = url.searchParams.get('state') ?? ''
  await completeSignIn(ticket, state).catch(() => false)
}

export async function signOutAccount(): Promise<void> {
  const currentFlow = ++flowGeneration
  closeSignInServer()
  if (walletRefreshTimer) {
    clearTimeout(walletRefreshTimer)
    walletRefreshTimer = null
  }
  if (refreshPromise) await refreshPromise.catch(() => null)
  if (flowGeneration !== currentFlow) return
  const currentGeneration = resetProviderAccess()
  let current: AccountSession | null = null
  let refreshFailed = false
  try { current = await session() } catch { refreshFailed = true }
  if (generation !== currentGeneration || flowGeneration !== currentFlow) return
  cachedUserId = null
  deleteSecret(SESSION_KEY)
  deleteSecret(FLOW_KEY)
  error = null
  await notify()
  if (refreshFailed) log.warn('تعذّر قراءة الجلسة الحالية قبل الخروج — أُكمل الخروج محلياً')
  if (current) {
    try {
      const response = await fetch(`${ACCOUNT_SERVICE_URL}/auth/v1/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${current.access_token}` },
        signal: AbortSignal.timeout(15000)
      })
      if (!response.ok && response.status !== 401) log.warn(`تعذّر إبطال الجلسة عن بُعد (HTTP ${response.status}) — الخروج المحلي اكتمل`)
    } catch (e) {
      log.warn('تعذّر إبطال الجلسة عن بُعد — الخروج المحلي اكتمل', e instanceof Error ? e.message : String(e))
    }
  }
}

export function accountWallet(): Promise<AccountWallet> {
  if (!walletPromise) {
    const pending = fetchAccountWallet().finally(() => { if (walletPromise === pending) walletPromise = null })
    walletPromise = pending
  }
  return walletPromise
}

async function fetchAccountWallet(): Promise<AccountWallet> {
  const owner = generation
  try {
    const token = await accountAccessToken()
    if (!token) throw new Error('account_required')
    const headers = { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    const claimKey = `${generation}:${token.slice(0, 12)}`
    if (welcomeClaimKey !== claimKey) {
      try {
        const claim = await fetch(`${ACCOUNT_SERVICE_URL}/rest/v1/rpc/claim_welcome_credits`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ p_device_key: deviceKey() }),
          signal: AbortSignal.timeout(15000)
        })
        if (!claim.ok) throw new Error('account_welcome_unavailable')
        const grant = await claim.json() as { status?: unknown; credits?: unknown }
        const status = String(grant?.status)
        if (status === 'granted' || status === 'already_claimed') welcomeClaimKey = claimKey
        if (status === 'granted' && Number.isSafeInteger(grant.credits)) send('account:welcome-granted', { credits: grant.credits as number })
        else if (status !== 'already_claimed' && status !== 'temporarily_unavailable') throw new Error('account_welcome_invalid')
      } catch (e) {
        log.warn('تعذّرت مطالبة رصيد الترحيب — أكمل جلب المحفظة', e instanceof Error ? e.message : String(e))
      }
    }
    const response = await fetch(`${ACCOUNT_SERVICE_URL}/functions/v1/billing-wallet`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(15000)
    })
    if (!response.ok) throw new Error('account_wallet_unavailable')
    const wallet = await response.json() as AccountWallet
    if (typeof wallet.plan_id !== 'string' || !wallet.plan_id || typeof wallet.subscription_status !== 'string' || !wallet.subscription_status || !Number.isFinite(wallet.credits) || wallet.credits < 0 || !Number.isFinite(wallet.reserved) || wallet.reserved < 0 || !Number.isFinite(wallet.available) || wallet.available < 0) throw new Error('account_wallet_invalid')
    if (owner !== generation) throw new Error('account_session_changed')
    updateProviderAccess(wallet)
    send('account:wallet-changed', { wallet, error: null })
    return wallet
  } catch (error) {
    if (owner !== generation) throw new Error('account_session_changed')
    updateProviderAccess(null)
    send('account:wallet-changed', { wallet: null, error: 'account_wallet_unavailable' })
    throw error
  }
}

const ACTIVITY_REASONS = new Set<AccountActivityEntry['reason']>(['usage', 'gumroad_payment', 'signup_bonus'])

export async function accountActivity(): Promise<AccountActivityEntry[]> {
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  const query = new URLSearchParams({ select: 'id,delta,reason,balance_after,created_at,meta', order: 'created_at.desc', limit: '30' })
  const response = await fetch(`${ACCOUNT_SERVICE_URL}/rest/v1/credit_ledger?${query}`, {
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) throw new Error(`account_activity_${response.status}`)
  const rows = await response.json() as unknown
  if (!Array.isArray(rows)) throw new Error('account_activity_invalid')
  return rows.flatMap((row): AccountActivityEntry[] => {
    if (!row || !Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.delta) || !Number.isSafeInteger(row.balance_after) || typeof row.created_at !== 'string') return []
    const reason = ACTIVITY_REASONS.has(row.reason) ? row.reason as AccountActivityEntry['reason'] : 'other'
    const model = typeof row.meta?.model === 'string' ? row.meta.model.slice(0, 80) : null
    const plan = typeof row.meta?.plan_id === 'string' ? row.meta.plan_id.slice(0, 20) : null
    return [{ id: row.id, delta: row.delta, reason, balance: row.balance_after, at: row.created_at, model, plan }]
  })
}
