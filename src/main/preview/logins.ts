import { session } from 'electron'
import { log } from '../logger'
import { errMsg } from '../util/index'

export const LOGIN_PARTITION = 'persist:nt-preview'
export const LOGIN_KEEP_SEC = 31536000
const FLUSH_MS = 15000

interface HardenableCookie {
  name: string
  value: string
  domain: string
  path: string
  secure?: boolean
  httpOnly?: boolean
  hostOnly?: boolean
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  session?: boolean
  expirationDate?: number
}

export function shouldHardenCookie(c: HardenableCookie, removed: boolean): boolean {
  if (removed) return false
  if (c.expirationDate && !c.session) return false
  return true
}

export function hardenedCookieDetails(c: HardenableCookie, nowSec = Date.now() / 1000) {
  const bare = c.domain.replace(/^\./, '')
  return {
    url: `${c.secure ? 'https' : 'http'}://${bare}${c.path}`,
    name: c.name,
    value: c.value,
    domain: c.hostOnly ? undefined : c.domain,
    path: c.path,
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite ?? 'lax',
    expirationDate: nowSec + LOGIN_KEEP_SEC
  }
}

interface Binding {
  handler: (e: unknown, c: Electron.Cookie, cause: string, removed: boolean) => void
  timer: NodeJS.Timeout
}
const bound = new WeakMap<Electron.Session, Binding>()
const chains = new Map<string, Promise<void>>()

function toHardenable(cookie: Electron.Cookie): HardenableCookie {
  return {
    name: cookie.name,
    value: cookie.value ?? '',
    domain: cookie.domain || '',
    path: cookie.path || '/',
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    hostOnly: cookie.hostOnly,
    sameSite: cookie.sameSite as HardenableCookie['sameSite'],
    session: cookie.session,
    expirationDate: cookie.expirationDate
  }
}

async function hardenLatest(ses: Electron.Session, captured: HardenableCookie): Promise<void> {
  try {
    const probe = hardenedCookieDetails(captured)
    const current = await ses.cookies.get({ url: probe.url, name: probe.name })
    const target = current.find((x) => x.value === captured.value) ?? (current.length === 1 ? current[0] : undefined)
    if (!target || !target.domain) return
    const c = toHardenable(target)
    if (!c.domain.replace(/^\./, '')) return
    if (!shouldHardenCookie(c, false)) return
    const d = hardenedCookieDetails(c)
    await ses.cookies.set({
      url: d.url,
      name: d.name,
      value: d.value,
      domain: d.domain,
      path: d.path,
      secure: d.secure,
      httpOnly: d.httpOnly,
      sameSite: d.sameSite as Electron.CookiesSetDetails['sameSite'],
      expirationDate: d.expirationDate
    })
  } catch (e) {
    log.warn(`تعذّر تثبيت كوكي الجلسة (${captured.domain} ${captured.name})`, errMsg(e))
  }
}

function enqueueHarden(ses: Electron.Session, captured: HardenableCookie): void {
  const key = `${captured.domain}|${captured.path}|${captured.name}`
  const prev = chains.get(key) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(() => hardenLatest(ses, captured))
  chains.set(key, next)
  void next.finally(() => {
    if (chains.get(key) === next) chains.delete(key)
  })
}

export function hardenPreviewLogins(wc: Electron.WebContents): void {
  try {
    const ses = wc.session
    if (bound.has(ses)) return
    try {
      const ua = ses.getUserAgent()
      const clean = ua.replace(/\s(Electron|agent-desktop)\/\S+/g, '')
      if (clean !== ua) ses.setUserAgent(clean)
    } catch (e) {
      log.warn('تعذّر تنظيف UA للمعاينة', String(e))
    }
    const handler = (_e: unknown, c: Electron.Cookie, _cause: string, removed: boolean) => {
      if (removed || !c.domain || !c.name || !c.domain.replace(/^\./, '')) return
      const hc = toHardenable(c)
      if (!shouldHardenCookie(hc, false)) return
      enqueueHarden(ses, hc)
    }
    ses.cookies.on('changed', handler)
    let flushing = false
    const timer = setInterval(() => {
      if (flushing) return
      flushing = true
      void ses.cookies.flushStore().catch(() => {}).then(() => { flushing = false })
    }, FLUSH_MS)
    timer.unref?.()
    bound.set(ses, { handler, timer })
  } catch (e) {
    log.warn('تعذّر تثبيت دخول المعاينة', String(e))
  }
}

export function releasePreviewLogins(): void {
  try {
    const ses = session.fromPartition(LOGIN_PARTITION)
    const b = bound.get(ses)
    if (!b) return
    try {
      ses.cookies.removeListener('changed', b.handler)
    } catch {}
    clearInterval(b.timer)
    bound.delete(ses)
  } catch {}
}

const FLUSH_TIMEOUT_MS = 5000

export async function flushPreviewCookies(): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      session.fromPartition(LOGIN_PARTITION).cookies.flushStore(),
      new Promise<void>((res) => { timer = setTimeout(res, FLUSH_TIMEOUT_MS) })
    ])
  } catch {} finally {
    if (timer) clearTimeout(timer)
  }
}
