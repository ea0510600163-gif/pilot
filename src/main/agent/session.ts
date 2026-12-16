import { normalizeTodoStatus } from '@shared/types'
import type { IntegrationId, ModelRef, PermissionMode, ProjectInfo, SessionInfo, SessionMode, SessionSearchHit, TodoItem } from '@shared/types'
import { db } from '../store/db'
import { getProject } from '../workspace/projects'
import type { Msg } from '../providers/types'
import { uid } from '../util/index'
import { normalizeMemory, type AgentMemory } from './agentMemory'
import { persistableAll } from './context'
import { cachedAccountUserId } from '../account'

interface SessionMeta {
  id: string
  projectId: string | null
  title: string
  updatedAt: number
  resumable: boolean
  plan: TodoItem[]
  model: ModelRef | null
  cumulativeSteps: number
  mode?: SessionMode
  memory?: AgentMemory | null
  cost?: number
  integrations?: IntegrationId[] | null
  userId?: string | null
  pinned?: boolean
  archived?: boolean
  permissionModeOverride?: PermissionMode | null
  permissionModePrev?: PermissionMode | null
}

interface PendingUserMessage {
  text: string
  images?: { mediaType: string; data: string }[]
}

export class Session {
  running = false
  abort: AbortController | null = null
  pending: PendingUserMessage[] = []
  asks = new Map<string, (v: string) => void>()
  children = new Set<AbortController>()
  private childAbortHandlers = new Map<AbortController, () => void>()
  project: ProjectInfo | null = null
  id: string
  projectId: string | null
  title: string
  messages: Msg[]
  plan: TodoItem[]
  model: ModelRef | null
  resumable: boolean
  updatedAt: number
  cumulativeSteps: number
  mode: SessionMode
  memory: AgentMemory | null
  cost: number
  integrations: IntegrationId[] | null
  userId: string | null
  pinned: boolean
  archived: boolean
  permissionModeOverride: PermissionMode | null = null
  permissionModePrev: PermissionMode | null = null
  rewindLock: { token: object; at: number } | null = null
  disposed = false
  constructor(
    id: string,
    projectId: string | null,
    title: string,
    messages: Msg[] = [],
    plan: TodoItem[] = [],
    model: ModelRef | null = null,
    resumable = false,
    updatedAt = Date.now(),
    cumulativeSteps = 0,
    mode: SessionMode = 'studio',
    memory: AgentMemory | null = null,
    cost = 0,
    integrations: IntegrationId[] | null = null,
    userId: string | null = null,
    pinned = false,
    archived = false,
    permissionModeOverride: PermissionMode | null = null,
    permissionModePrev: PermissionMode | null = null
  ) {
    this.id = id
    this.projectId = projectId
    this.title = title
    this.messages = messages
    this.plan = plan
    this.model = model
    this.resumable = resumable
    this.updatedAt = updatedAt
    this.cumulativeSteps = cumulativeSteps
    this.mode = mode
    this.memory = memory
    this.cost = cost
    this.integrations = integrations
    this.userId = userId
    this.pinned = pinned
    this.archived = archived
    this.permissionModeOverride = permissionModeOverride
    this.permissionModePrev = permissionModePrev
    if (projectId) this.project = getProject(projectId) ?? null
  }
  meta(): SessionMeta {
    return { id: this.id, projectId: this.projectId, title: this.title, updatedAt: this.updatedAt, resumable: this.resumable, plan: this.plan, model: this.model, cumulativeSteps: this.cumulativeSteps, mode: this.mode, memory: this.memory, cost: this.cost, integrations: this.integrations, userId: this.userId, pinned: this.pinned, archived: this.archived, permissionModeOverride: this.permissionModeOverride, permissionModePrev: this.permissionModePrev }
  }
  info(): SessionInfo {
    return { id: this.id, projectId: this.projectId, title: this.title, updatedAt: this.updatedAt, running: this.running, mode: this.mode, integrations: this.integrations, pinned: this.pinned, archived: this.archived, permissionMode: this.permissionModeOverride }
  }
  setPermissionOverride(mode: PermissionMode | null, prev?: PermissionMode | null) {
    this.permissionModeOverride = mode
    if (prev !== undefined) this.permissionModePrev = prev
    this.save()
  }
  save(force = false) {
    if (this.disposed) return
    if (!force && !this.messages.length) return
    const owner = cachedAccountUserId()
    if (owner) this.userId = owner
    this.updatedAt = Date.now()
    db().put('sessions', this.id, this.meta())
  }
  linkChild(): AbortController {
    const c = new AbortController()
    const onAbort = () => c.abort()
    if (this.abort?.signal.aborted) c.abort()
    else if (this.abort) {
      this.abort.signal.addEventListener('abort', onAbort, { once: true })
      this.childAbortHandlers.set(c, onAbort)
    }
    this.children.add(c)
    return c
  }
  unlinkChild(c: AbortController) {
    const onAbort = this.childAbortHandlers.get(c)
    if (onAbort) this.abort?.signal.removeEventListener('abort', onAbort)
    this.childAbortHandlers.delete(c)
    this.children.delete(c)
  }
  abortAll() {
    for (const c of [...this.children]) {
      try { c.abort() } catch {}
    }
    this.children.clear()
    this.childAbortHandlers.clear()
    this.abort?.abort()
  }
}

const REWIND_LOCK_TTL_MS = 300_000

function liveRewindLock(s: Session): { token: object; at: number } | null {
  if (!s.rewindLock) return null
  if (Date.now() - s.rewindLock.at > REWIND_LOCK_TTL_MS) {
    s.rewindLock = null
    return null
  }
  return s.rewindLock
}

export function isRewindLocked(s: Session): boolean {
  return liveRewindLock(s) !== null
}

export function beginRewind(id: string): object | null {
  const s = getSession(id)
  if (!s || s.running || liveRewindLock(s)) return null
  const token = {}
  s.rewindLock = { token, at: Date.now() }
  return token
}

export function endRewind(id: string, token: object): void {
  const s = getSession(id)
  if (s && s.rewindLock?.token === token) s.rewindLock = null
}

const live = new Map<string, Session>()
const LIVE_CAP = 8

function remember(s: Session) {
  live.set(s.id, s)
  if (live.size <= LIVE_CAP) return
  for (const [id, x] of [...live].sort((a, b) => a[1].updatedAt - b[1].updatedAt)) {
    if (id === s.id || x.running || liveRewindLock(x)) continue
    live.delete(id)
    break
  }
}

const DEFAULT_TITLES = new Set(['محادثة جديدة', 'إيجنت الكمبيوتر', 'وكيل المتصفح'])

export function isDefaultSessionTitle(title: string): boolean {
  return DEFAULT_TITLES.has(title)
}

export function createSession(mode: SessionMode = 'studio'): Session {
  const s = new Session(uid('ses_'), null, mode === 'agent' ? 'إيجنت الكمبيوتر' : 'محادثة جديدة')
  s.mode = mode
  remember(s)
  s.save()
  return s
}

export function anyOtherAgentRunning(exceptId: string): boolean {
  for (const x of live.values()) if (x.id !== exceptId && x.mode === 'agent' && x.running) return true
  return false
}

export function getSession(id: string): Session | undefined {
  const hit = live.get(id)
  if (hit) return hit
  const m = db().get<SessionMeta>('sessions', id)
  if (!m) return undefined
  const s = new Session(m.id, m.projectId, m.title, db().msgs<Msg>(id), Array.isArray(m.plan) ? m.plan : [], m.model ?? null, m.resumable, m.updatedAt, m.cumulativeSteps ?? 0, m.mode === 'agent' ? 'agent' : 'studio', normalizeMemory(m.memory), m.cost ?? 0, Array.isArray(m.integrations) ? m.integrations : null, typeof m.userId === 'string' ? m.userId : null, m.pinned === true, m.archived === true, m.permissionModeOverride ?? null, m.permissionModePrev ?? null)
  remember(s)
  return s
}

export function openOrCreate(mode: SessionMode = 'studio'): Session {
  const all = listSessions()
  const m = all.find(x => (x.mode ?? 'studio') === mode && !x.archived && (mode !== 'studio' || x.projectId || !isDefaultSessionTitle(x.title)))
  if (m) {
    const s = getSession(m.id)
    if (s) return s
  }
  return createSession(mode)
}

export function pruneEmptySessions(keepRecent = 0): number {
  const metas = db().all<SessionMeta>('sessions').sort((a, b) => b.updatedAt - a.updatedAt)
  let removed = 0
  for (const m of metas.slice(keepRecent)) {
    if (live.has(m.id)) continue
    if (db().msgCount(m.id) > 0) continue
    db().msgDelete(m.id)
    db().del('sessions', m.id)
    removed++
  }
  return removed
}

export function deleteAllSessions(force = false): number {
  let removed = 0
  for (const m of db().all<SessionMeta>('sessions')) {
    const s = live.get(m.id)
    if (!force && (s?.running || (s && isRewindLocked(s)))) continue
    db().msgDelete(m.id)
    db().del('sessions', m.id)
    if (s) {
      s.disposed = true
      live.delete(m.id)
    }
    removed++
  }
  return removed
}

export function deleteSessionsForProject(projectId: string): number {
  let removed = 0
  for (const m of db().all<SessionMeta>('sessions')) {
    if (m.projectId !== projectId) continue
    const s = live.get(m.id)
    if (s?.running || (s && isRewindLocked(s))) continue
    db().msgDelete(m.id)
    db().del('sessions', m.id)
    if (s) live.delete(m.id)
    removed++
  }
  return removed
}

export const listSessions = (): SessionInfo[] =>
  db().all<SessionMeta>('sessions')
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt)
    .map((m) => ({ id: m.id, projectId: m.projectId, title: m.title, updatedAt: m.updatedAt, running: live.get(m.id)?.running ?? false, mode: m.mode === 'agent' ? 'agent' : 'studio', integrations: m.integrations ?? null, pinned: m.pinned === true, archived: m.archived === true }))

export function latestSessionForProject(projectId: string): Session | undefined {
  const m = db().all<SessionMeta>('sessions').filter((x) => x.projectId === projectId && x.archived !== true).sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return m ? getSession(m.id) : undefined
}

export function latestSessionIdForProject(projectId: string): string | null {
  const m = db().all<SessionMeta>('sessions').filter((x) => x.projectId === projectId && x.archived !== true).sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return m?.id ?? null
}

function mustSession(id: string): Session {
  const s = getSession(id)
  if (!s) throw new Error('المحادثة غير موجودة')
  return s
}

export function renameSession(id: string, title: string): SessionInfo {
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!clean) throw new Error('العنوان مطلوب')
  const s = mustSession(id)
  s.title = clean
  s.save(true)
  return s.info()
}

export function setSessionPinned(id: string, pinned: boolean): SessionInfo {
  const s = mustSession(id)
  s.pinned = pinned === true
  s.save(true)
  return s.info()
}

export function setSessionArchived(id: string, archived: boolean): SessionInfo {
  const s = mustSession(id)
  if (archived && s.running) throw new Error('أوقف المهمة قبل أرشفتها')
  s.archived = archived === true
  s.save(true)
  return s.info()
}

export function deleteSessionPermanent(id: string): boolean {
  const s = mustSession(id)
  if (s.running) throw new Error('أوقف المهمة قبل حذفها')
  if (isRewindLocked(s)) throw new Error('التراجع جارٍ على هذه المحادثة — انتظر انتهاءه قبل الحذف')
  if (!s.archived) throw new Error('الحذف الدائم للمحادثات المؤرشفة فقط — أرشفها أولاً')
  db().msgDelete(id)
  db().del('sessions', id)
  live.delete(id)
  return true
}

export function archiveSessionsForProject(projectId: string): number {
  let n = 0
  for (const m of db().all<SessionMeta>('sessions')) {
    if (m.projectId !== projectId || m.archived === true) continue
    db().put('sessions', m.id, { ...m, archived: true })
    n++
  }
  for (const s of live.values()) if (s.projectId === projectId) s.archived = true
  return n
}

export function rewindSession(id: string, msgIndex: number, lockToken?: object): { session: Session; removed: number; at: number | undefined } {
  const s = mustSession(id)
  if (s.running) throw new Error('أوقف المهمة قبل التراجع')
  const held = liveRewindLock(s)
  let ownToken: object | null = null
  if (lockToken) {
    if (!held || held.token !== lockToken) throw new Error('قفل التراجع غير صالح أو انتهت مهلته — أعد التراجع من جديد')
  } else {
    if (held) throw new Error('التراجع جارٍ على هذه المحادثة — انتظر انتهاءه')
    ownToken = {}
    s.rewindLock = { token: ownToken, at: Date.now() }
  }
  try {
    if (!Number.isInteger(msgIndex) || msgIndex < 0 || msgIndex >= s.messages.length) throw new Error('موضع الرسالة غير صالح للتراجع')
    const at = s.messages[msgIndex].at
    const removed = s.messages.length - (msgIndex + 1)
    if (removed <= 0) return { session: s, removed: 0, at }
    const planFrom = (list: Msg[]): TodoItem[] | null => {
      for (let k = list.length - 1; k >= 0; k--) {
        for (const b of list[k].content) {
          if (b.type !== 'tool_use') continue
          const inp = (b.input ?? {}) as { items?: unknown; plan?: unknown; done?: unknown }
          if (b.name === 'todo_write' && Array.isArray(inp.items)) {
            return (inp.items as unknown[]).flatMap((x, idx) => {
              const it = x as { id?: unknown; text?: unknown; status?: unknown }
              return typeof it?.text === 'string' ? [{ id: typeof it.id === 'string' && it.id ? it.id : `r${idx}`, text: it.text, status: normalizeTodoStatus(it.status) }] : []
            })
          }
          if (b.name === 'progress' && Array.isArray(inp.plan)) {
            const doneSet = new Set((Array.isArray(inp.done) ? inp.done : []).map(Number))
            let doingAssigned = false
            return (inp.plan as unknown[]).map((x, idx) => ({ id: `r${idx}`, text: String(x), status: doneSet.has(idx) ? 'done' : !doingAssigned ? ((doingAssigned = true), 'doing' as TodoItem['status']) : 'pending' as TodoItem['status'] }))
          }
        }
      }
      return null
    }
    const retainedPlan = planFrom(s.messages.slice(0, msgIndex + 1))
    const removedPlan = planFrom(s.messages.slice(msgIndex + 1))
    if (retainedPlan) s.plan = retainedPlan
    else if (removedPlan) s.plan = []
    s.messages = s.messages.slice(0, msgIndex + 1)
    s.resumable = false
    db().msgReplace(s.id, persistableAll(s.messages))
    s.save()
    return { session: s, removed, at }
  } finally {
    if (ownToken && s.rewindLock?.token === ownToken) s.rewindLock = null
  }
}

export function forkSession(id: string): Session {
  const src = mustSession(id)
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  const title = src.title && !isDefaultSessionTitle(src.title) ? `${src.title} · فرع`.slice(0, 80) : src.mode === 'agent' ? 'إيجنت الكمبيوتر' : 'محادثة جديدة'
  const s = new Session(uid('ses_'), src.projectId, title, clone(src.messages), clone(src.plan), src.model ? { ...src.model } : null, false, Date.now(), src.cumulativeSteps, src.mode, src.memory ? clone(src.memory) : null, src.cost, src.integrations ? [...src.integrations] : null, src.userId, src.pinned, src.archived, src.permissionModeOverride, src.permissionModePrev)
  remember(s)
  s.save()
  return s
}

function msgText(m: Msg): string {
  return m.content.map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : '')).join('\n')
}

const SEARCH_CACHE_MAX_CHARS = 16_000_000
const searchCache = new Map<string, { at: number; count: number; text: string; lower: string }>()
let searchCacheChars = 0

function sessionSearchText(m: SessionMeta): { text: string; lower: string } {
  const count = db().msgCount(m.id)
  const hit = searchCache.get(m.id)
  if (hit && hit.at === m.updatedAt && hit.count === count) {
    searchCache.delete(m.id)
    searchCache.set(m.id, hit)
    return hit
  }
  const text = db().msgs<Msg>(m.id).map(msgText).join('\n')
  const entry = { at: m.updatedAt, count, text, lower: text.toLowerCase() }
  if (hit) {
    searchCache.delete(m.id)
    searchCacheChars -= hit.text.length + hit.lower.length
  }
  if (entry.text.length + entry.lower.length > SEARCH_CACHE_MAX_CHARS) return entry
  searchCache.set(m.id, entry)
  searchCacheChars += entry.text.length + entry.lower.length
  while (searchCacheChars > SEARCH_CACHE_MAX_CHARS && searchCache.size > 1) {
    const [oldestId, oldest] = searchCache.entries().next().value as [string, { text: string; lower: string }]
    searchCache.delete(oldestId)
    searchCacheChars -= oldest.text.length + oldest.lower.length
  }
  return entry
}

export function searchSessions(query: string): SessionSearchHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits: SessionSearchHit[] = []
  for (const m of db().all<SessionMeta>('sessions').sort((a, b) => b.updatedAt - a.updatedAt)) {
    const titleHit = m.title.toLowerCase().includes(q)
    const { text, lower } = sessionSearchText(m)
    const idx = lower.indexOf(q)
    let snippet = ''
    if (idx >= 0) snippet = text.slice(Math.max(0, idx - 70), idx + q.length + 90).replace(/\s+/g, ' ').trim()
    else if (text.trim()) snippet = text.replace(/\s+/g, ' ').trim().slice(0, 140)
    if (titleHit || snippet.toLowerCase().includes(q)) hits.push({ sessionId: m.id, title: m.title, updatedAt: m.updatedAt, snippet: snippet || m.title, archived: m.archived === true })
    if (hits.length >= 30) break
  }
  return hits
}

export function autoArchiveSessions(days: number): number {
  if (!days || days <= 0) return 0
  const cutoff = Date.now() - days * 86_400_000
  let n = 0
  for (const m of db().all<SessionMeta>('sessions')) {
    if (m.archived === true || m.updatedAt >= cutoff) continue
    if (live.get(m.id)?.running) continue
    db().put('sessions', m.id, { ...m, archived: true })
    const s = live.get(m.id)
    if (s) s.archived = true
    n++
  }
  return n
}

const SWEEP_INTERVAL_MS = 60_000
let lastSweepAt = 0

export function sweepSessions(days: number): void {
  const now = Date.now()
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return
  lastSweepAt = now
  const cutoff = days > 0 ? now - days * 86_400_000 : 0
  for (const m of db().all<SessionMeta>('sessions')) {
    if (live.get(m.id)?.running) continue
    if (db().msgCount(m.id) === 0) {
      if (live.has(m.id)) continue
      db().msgDelete(m.id)
      db().del('sessions', m.id)
      continue
    }
    if (cutoff && m.archived !== true && m.updatedAt < cutoff) {
      db().put('sessions', m.id, { ...m, archived: true })
      const s = live.get(m.id)
      if (s) s.archived = true
    }
  }
}

export const allLive = () => [...live.values()]
