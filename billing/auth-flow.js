import { SUPABASE_URL, PUBLISHABLE_KEY } from './config.js?v=122'

export const CODE = /^[A-Za-z0-9_-]{16,256}$/
export const TOKEN = /^[A-Za-z0-9._~-]{20,8192}$/
export const TOKEN_HASH = /^[A-Za-z0-9_-]{20,256}$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const FLOW_STORE = 'nt.desktop-or-browser-pkce'
export const SESSION_STORE = 'nt.browser-session'
export const OTP_TYPES = new Set(['magiclink', 'email', 'signup'])
export const CALLBACK_PARAMS = [
  'code', 'token_hash', 'type', 'error', 'error_code', 'error_description', 'error_uri',
  'access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'provider_token',
  'provider_refresh_token'
]

export function validPort(value) {
  return /^\d{1,5}$/.test(value ?? '') && Number(value) >= 1 && Number(value) <= 65535
}

export function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL.test(value)
}

function pick(params, name, pattern) {
  const value = params.get(name)
  return value && pattern.test(value) ? value : null
}

export function parseAuthCallback(href) {
  const url = new URL(href)
  const search = url.searchParams
  const fragment = new URLSearchParams(url.hash.slice(1))
  const type = search.get('type')
  const expiresIn = Number(fragment.get('expires_in'))
  const expiresAt = Number(fragment.get('expires_at'))
  const result = {
    code: pick(search, 'code', CODE),
    tokenHash: pick(search, 'token_hash', TOKEN_HASH),
    type: type && OTP_TYPES.has(type) ? type : null,
    accessToken: pick(fragment, 'access_token', TOKEN),
    refreshToken: pick(fragment, 'refresh_token', TOKEN),
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null,
    error: search.get('error') || search.get('error_code') || fragment.get('error') || null,
    errorDescription: search.get('error_description') || fragment.get('error_description') || null
  }
  result.present = !!(result.code || result.tokenHash || result.accessToken || result.error)
  return result
}

export function withoutCallbackParams(href) {
  const url = new URL(href)
  for (const name of CALLBACK_PARAMS) url.searchParams.delete(name)
  const fragment = new URLSearchParams(url.hash.slice(1))
  for (const name of CALLBACK_PARAMS) fragment.delete(name)
  url.hash = fragment.toString()
  return url.toString()
}

export function authFetch(path, options = {}) {
  return fetch(SUPABASE_URL + '/auth/v1/' + path, {
    ...options,
    headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10000)
  })
}

export function bearerFetch(path, token, options = {}) {
  return fetch(SUPABASE_URL + path, {
    ...options,
    headers: { apikey: PUBLISHABLE_KEY, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10000)
  })
}

export function readBrowserSession(storage) {
  try {
    const saved = JSON.parse(storage.getItem(SESSION_STORE))
    return saved && typeof saved.access_token === 'string' && saved.access_token &&
      typeof saved.refresh_token === 'string' && saved.refresh_token ? saved : null
  } catch {
    return null
  }
}

export function storeBrowserSession(storage, session) {
  try { storage.setItem(SESSION_STORE, JSON.stringify(session)) } catch {}
}

export function clearBrowserSession(storage) {
  try { storage.removeItem(SESSION_STORE) } catch {}
}

export function clearSessionIfUnchanged(storage, saved) {
  const current = readBrowserSession(storage)
  if (current && current.refresh_token !== saved.refresh_token) return current
  clearBrowserSession(storage)
  return null
}

export function sessionFromToken(data) {
  if (!data || typeof data.access_token !== 'string' || !data.access_token) return null
  if (typeof data.refresh_token !== 'string' || !data.refresh_token) return null
  if (!data.user || typeof data.user.email !== 'string' || !data.user.email_confirmed_at) return null
  const expires = Number(data.expires_in)
  const expiresAt = Number(data.expires_at)
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : Math.floor(Date.now() / 1000) + (Number.isFinite(expires) && expires > 0 ? expires : 3600),
    email: data.user.email,
    id: typeof data.user.id === 'string' ? data.user.id : null
  }
}

export async function restoreSession(storage) {
  const saved = readBrowserSession(storage)
  if (!saved) return null
  if (Number(saved.expires_at) * 1000 > Date.now() + 60000) return saved
  let response
  try {
    response = await authFetch('token?grant_type=refresh_token', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: saved.refresh_token })
    })
  } catch {
    return null
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 401) return clearSessionIfUnchanged(storage, saved)
    return null
  }
  const data = await response.json().catch(() => null)
  const next = sessionFromToken(data)
  if (!next) return null
  storeBrowserSession(storage, next)
  return next
}
