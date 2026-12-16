import { sleep } from '../util/index'
import { readSecret, saveSecret } from '../store/secrets'
import { pagesUrl, validateRepoName, type SiteFile } from './pages'

const GITHUB_CLIENT_ID = 'Ov23li0pRMHMX1nfZMbG'
const API = 'https://api.github.com'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

interface DeviceCode {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

type Form = Record<string, unknown>

function fetchSignal(signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000)
}

async function postForm(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<Form> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GITHUB_CLIENT_ID, ...body }),
    signal: fetchSignal(signal)
  })
  return (await res.json()) as Form
}

const DEVICE_SCOPES = new Set(['public_repo', 'repo read:user'])

export async function requestDeviceCode(scope = 'public_repo', signal?: AbortSignal): Promise<DeviceCode> {
  if (!DEVICE_SCOPES.has(scope)) throw new Error('نطاق إذن غير مسموح لطلب تسجيل الدخول بـ GitHub')
  const r = await postForm('https://github.com/login/device/code', { scope }, signal)
  if (!r.device_code) throw new Error(String(r.error_description ?? r.error ?? 'تعذر بدء تسجيل الدخول بـ GitHub'))
  let uriOk = false
  try {
    const u = new URL(String(r.verification_uri ?? ''))
    uriOk = u.protocol === 'https:' && u.hostname === 'github.com'
  } catch {}
  if (!uriOk) throw new Error('رابط تحقق GitHub الوارد غير صالح')
  return r as unknown as DeviceCode
}

export async function pollToken(dev: DeviceCode, signal: AbortSignal): Promise<string> {
  const expiresSec = Number(dev.expires_in)
  const deadline = Date.now() + (Number.isFinite(expiresSec) && expiresSec > 0 ? expiresSec : 900) * 1000
  let intervalMs = Math.max((Number(dev.interval) || 5) * 1000, 5000)
  while (Date.now() < deadline) {
    try {
      await sleep(intervalMs, signal)
    } catch {
      throw new Error('أُلغي تسجيل الدخول')
    }
    let r: Form = {}
    try {
      r = await postForm('https://github.com/login/oauth/access_token', {
        device_code: dev.device_code,
        grant_type: DEVICE_GRANT
      }, signal)
    } catch {
      if (signal.aborted) throw new Error('أُلغي تسجيل الدخول')
      continue
    }
    if (typeof r.access_token === 'string') return r.access_token
    if (r.error === 'slow_down') intervalMs += 5000
    else if (r.error !== 'authorization_pending') throw new Error(String(r.error_description ?? r.error))
  }
  throw new Error('انتهت مهلة تسجيل الدخول، أعد المحاولة')
}

export function savedToken(): string | null {
  return readSecret('github')
}

export function saveToken(token: string) {
  saveSecret('github', token)
}

const PUBLISH_ABORTED_MSG = 'أُلغي النشر: أوقفتَ العملية أثناء الرفع إلى GitHub — بعض الملفات قد تكون رُفعت جزئياً، تحقق من المستودع قبل إعادة النشر.'

async function api<T>(token: string, method: string, path: string, body?: unknown, allow: number[] = [], signal?: AbortSignal) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: fetchSignal(signal)
  })
  const data = (await res.json().catch(() => ({}))) as T & { message?: string }
  if (!res.ok && !allow.includes(res.status)) throw new Error(`GitHub ${res.status}: ${data.message ?? ''}`.trim())
  return { status: res.status, data }
}

export async function publishSite(token: string, files: SiteFile[], repoName: string, signal?: AbortSignal): Promise<string> {
  const repo = validateRepoName(repoName)
  if (signal?.aborted) throw new Error(PUBLISH_ABORTED_MSG)
  const { data: user } = await api<{ login: string }>(token, 'GET', '/user', undefined, [], signal)
  const owner = encodeURIComponent(user.login)
  const repoPath = `/repos/${owner}/${encodeURIComponent(repo)}`
  const existing = await api<{ default_branch: string }>(token, 'GET', repoPath, undefined, [404], signal)
  let branch = existing.status === 200 ? existing.data.default_branch : ''
  if (existing.status === 404) {
    await api(token, 'POST', '/user/repos', { name: repo, auto_init: true, public: true, description: 'Pilot site' }, [], signal)
    const created = await api<{ default_branch: string }>(token, 'GET', repoPath, undefined, [], signal)
    branch = created.data.default_branch || 'main'
  }
  for (const f of files) {
    if (signal?.aborted) throw new Error(PUBLISH_ABORTED_MSG)
    if (f.path.split('/').some((s) => !s || s === '.' || s === '..')) throw new Error(`مسار ملف غير صالح للنشر: ${f.path}`)
    const path = `${repoPath}/contents/${f.path.split('/').map(encodeURIComponent).join('/')}`
    try {
      const current = await api<{ sha?: string }>(token, 'GET', `${path}?ref=${encodeURIComponent(branch)}`, undefined, [404], signal)
      await api(token, 'PUT', path, {
        message: `Publish ${f.path}`,
        content: f.bytes.toString('base64'),
        branch,
        sha: current.data.sha
      }, [], signal)
    } catch (e) {
      if (signal?.aborted) throw new Error(PUBLISH_ABORTED_MSG)
      throw new Error(`تعذر نشر الملف ${f.path}: ${(e as Error).message}`)
    }
  }
  if (signal?.aborted) throw new Error(PUBLISH_ABORTED_MSG)
  const pages = { source: { branch, path: '/' } }
  const created = await api(token, 'POST', `${repoPath}/pages`, pages, [409], signal)
  if (created.status === 409) await api(token, 'PUT', `${repoPath}/pages`, pages, [], signal)
  return pagesUrl(user.login, repo)
}
