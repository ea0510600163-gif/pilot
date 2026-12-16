import { ACCOUNT_PUBLISHABLE_KEY, ACCOUNT_SERVICE_URL } from '@shared/accountService'
import { accountAccessToken, accountUserId } from './account'
import { log } from './logger'

const CHAT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const PUSH_DEBOUNCE_MS = 800
const PULL_LIMIT = 200
const PULL_MAX_PAGES = 50
const DELETE_CHUNK = 100
const PULL_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000
const UPLOAD_TOLERANCE_MS = 1000

export interface CloudChatRow {
  chat_id: string
  title: string
  updated_at: string
  data: { meta: { id: string; title: string; updatedAt: number; [key: string]: unknown }; messages: unknown[] }
}

export function parseCloudRow(raw: unknown): CloudChatRow | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const chatId = r.chat_id
  const updatedAt = r.updated_at
  const data = r.data as Record<string, unknown> | null
  if (typeof chatId !== 'string' || !CHAT_ID_RE.test(chatId)) return null
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return null
  if (!data || typeof data !== 'object') return null
  const meta = data.meta as Record<string, unknown> | null
  if (!meta || typeof meta !== 'object' || meta.id !== chatId || typeof meta.updatedAt !== 'number' || !Number.isFinite(meta.updatedAt)) return null
  if (!Array.isArray(data.messages)) return null
  return { chat_id: chatId, title: typeof r.title === 'string' ? r.title : '', updated_at: updatedAt, data: data as CloudChatRow['data'] }
}

export function shouldApplyCloud(localUpdatedMs: number | null, cloudUpdatedMs: number): boolean {
  return cloudUpdatedMs > (localUpdatedMs ?? -1)
}

async function loadDb() {
  const m = await import('./store/db')
  return m.db()
}

let syncChain: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = syncChain.then(task)
  syncChain = result.then(() => undefined, () => undefined)
  return result
}

async function rest(path: string, init: RequestInit): Promise<Response> {
  const token = await accountAccessToken()
  if (!token) throw new Error('account_required')
  return fetch(`${ACCOUNT_SERVICE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: ACCOUNT_PUBLISHABLE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20000)
  })
}

export function pushChat(chatId: string): Promise<boolean> {
  return enqueue(() => pushChatCore(chatId))
}

async function pushChatCore(chatId: string): Promise<boolean> {
  if (!CHAT_ID_RE.test(chatId)) return false
  const uid = await accountUserId()
  if (!uid) return false
  const db = await loadDb()
  const meta = db.get<CloudChatRow['data']['meta']>('sessions', chatId)
  if (!meta || meta.id !== chatId || !Number.isFinite(meta.updatedAt)) return false
  const owner = (meta as { userId?: unknown }).userId
  if (typeof owner === 'string' && owner && owner !== uid) return false
  const messages = db.msgs(chatId)
  const body = {
    user_id: uid,
    chat_id: chatId,
    title: typeof meta.title === 'string' ? meta.title : '',
    updated_at: new Date(meta.updatedAt).toISOString(),
    data: { meta: { ...meta, userId: uid }, messages }
  }
  const res = await rest('user_chats?on_conflict=user_id,chat_id', {
    method: 'POST',
    headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(body)
  })
  if (!res.ok) {
    log.warn(`تعذّر رفع المحادثة ${chatId} إلى الحساب (HTTP ${res.status})`)
    return false
  }
  return true
}

const pushTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function scheduleChatPush(chatId: string): void {
  const existing = pushTimers.get(chatId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    pushTimers.delete(chatId)
    void pushChat(chatId).catch((e) => log.warn('فشلت مزامنة محادثة إلى الحساب', e instanceof Error ? e.message : String(e)))
  }, PUSH_DEBOUNCE_MS)
  timer.unref?.()
  pushTimers.set(chatId, timer)
}

export function pullAccountChats(): Promise<{ applied: number; uploaded: number }> {
  return enqueue(() => pullAccountChatsCore())
}

async function pullAccountChatsCore(): Promise<{ applied: number; uploaded: number }> {
  const uid = await accountUserId()
  if (!uid) return { applied: 0, uploaded: 0 }
  const db = await loadDb()
  let applied = 0
  let skewed = 0
  const cloudMsById = new Map<string, number>()
  let complete = false
  for (let page = 0; page < PULL_MAX_PAGES; page++) {
    const res = await rest(`user_chats?user_id=eq.${encodeURIComponent(uid)}&select=chat_id,title,updated_at,data&order=chat_id.asc&limit=${PULL_LIMIT}&offset=${page * PULL_LIMIT}`, { method: 'GET' })
    if (!res.ok) throw new Error(`account_chats_pull_${res.status}`)
    const parsed = (await res.json().catch(() => null)) as unknown
    if (!Array.isArray(parsed)) throw new Error('account_chats_pull_invalid')
    const rows = parsed
    for (const raw of rows) {
      const row = parseCloudRow(raw)
      if (!row) continue
      const cloudMs = Date.parse(row.updated_at)
      cloudMsById.set(row.chat_id, cloudMs)
      const local = db.get<{ updatedAt?: number }>('sessions', row.chat_id)
      const localMs = local && typeof local.updatedAt === 'number' ? local.updatedAt : null
      if (localMs !== null && cloudMs > Date.now() + PULL_FUTURE_SKEW_MS && shouldApplyCloud(localMs, cloudMs)) {
        skewed++
        continue
      }
      if (shouldApplyCloud(localMs, cloudMs)) {
        db.put('sessions', row.chat_id, { ...row.data.meta, userId: uid })
        db.msgReplace(row.chat_id, row.data.messages)
        applied++
      }
    }
    if (rows.length < PULL_LIMIT) {
      complete = true
      break
    }
  }
  if (skewed > 0) log.warn(`مزامنة الحساب: تجُاوزت ${skewed} محادثة سحابية بتاريخ مستقبلي بعيد عن ساعة هذا الجهاز — لم تُطبّق هذه المرة`)
  let uploaded = 0
  if (!complete) log.warn('مزامنة الحساب: تجاوزت قائمة المحادثات السحابية حد الصفحات — أُبقي الرفع معلّقاً هذه المرة حتى لا تُرفع نسخ محلية فوق الأحدث سحابياً')
  for (const meta of complete ? db.all<{ id: string; updatedAt?: unknown; userId?: unknown }>('sessions') : []) {
    const cloudMs = cloudMsById.get(meta.id)
    if (cloudMs !== undefined) {
      const localMs = typeof meta.updatedAt === 'number' ? meta.updatedAt : null
      if (localMs === null || localMs <= cloudMs + UPLOAD_TOLERANCE_MS) continue
    }
    if (typeof meta.userId === 'string' && meta.userId && meta.userId !== uid) continue
    if (await pushChatCore(meta.id).catch(() => false)) uploaded++
  }
  log.info(`مزامنة الحساب: طُبّقت ${applied} محادثة سحابية ورُفعت ${uploaded} محلية`)
  return { applied, uploaded }
}

export async function onAccountSignedIn(): Promise<void> {
  await pullAccountChats()
}

export function scheduleAccountChatPull(): void {
  void pullAccountChats().catch((e) => log.warn('تعذّرت مزامنة محادثات الحساب عند بدء التشغيل', e instanceof Error ? e.message : String(e)))
}

export function deleteAccountChats(chatIds: string[]): Promise<void> {
  return enqueue(() => deleteAccountChatsCore(chatIds))
}

async function deleteAccountChatsCore(chatIds: string[]): Promise<void> {
  const ids = [...new Set(chatIds.filter((id) => CHAT_ID_RE.test(id)))]
  if (!ids.length) return
  const uid = await accountUserId()
  if (!uid) return
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    const chunk = ids.slice(i, i + DELETE_CHUNK)
    try {
      const res = await rest(`user_chats?user_id=eq.${encodeURIComponent(uid)}&chat_id=in.(${chunk.join(',')})`, { method: 'DELETE' })
      if (!res.ok) log.warn(`تعذّر حذف محادثات سحابية (HTTP ${res.status})`)
    } catch (e) {
      log.warn('تعذّر حذف محادثات سحابية', e instanceof Error ? e.message : String(e))
    }
  }
}

export async function deleteAllAccountCloudChats(): Promise<void> {
  const db = await loadDb()
  const ids = db.all<{ id: string }>('sessions').map((meta) => meta.id)
  await deleteAccountChats(ids)
}
