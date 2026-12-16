import { db } from '../store/db'
import { log } from '../logger'
import { errMsg } from '../util/index'
import {
  addJournal,
  addNote,
  forgetNotes,
  normalizeStore,
  renderLongTerm,
  searchNotes,
  setApp,
  type AddNoteResult,
  type LongTermStore,
  type Note,
  type NoteKind
} from './agentMemory'

const KEY = 'agentLongTerm'
const LOAD_RETRY_MS = 60_000
let cache: LongTermStore | null = null
let loadFailed = false
let loadFailedAt = 0

function load(): LongTermStore {
  if (cache && loadFailed && Date.now() - loadFailedAt >= LOAD_RETRY_MS) cache = null
  if (!cache) {
    let raw: unknown
    try {
      raw = db().get<unknown>('kv', KEY)
      loadFailed = false
    } catch (e) {
      log.warn('تعذّرت قراءة الذاكرة الدائمة', errMsg(e))
      loadFailed = true
      loadFailedAt = Date.now()
      cache = normalizeStore(null)
      return cache
    }
    cache = normalizeStore(raw)
  }
  return cache
}

function persist(): void {
  if (loadFailed) {
    log.warn('لم تُحفظ الذاكرة الدائمة: آخر قراءة لها فشلت، فالكتابة فوقها قد تمحوها')
    return
  }
  try {
    db().put('kv', KEY, load())
  } catch (e) {
    log.warn('تعذّر حفظ الذاكرة الدائمة', errMsg(e))
  }
}

export function notesLoadFailed(): boolean {
  load()
  return loadFailed
}

export function rememberNote(kind: NoteKind, text: string, pinned = false): AddNoteResult | null {
  const r = addNote(load(), { kind, text, pinned })
  if (r) persist()
  return loadFailed ? null : r
}

export function forgetNote(query: string): number {
  const n = forgetNotes(load(), query)
  if (n) persist()
  return loadFailed ? 0 : n
}

export function recallNotes(query: string, limit = 15): Note[] {
  const r = searchNotes(load(), query, limit)
  if (r.length) persist()
  return r
}

export function longTermSection(): string {
  const store = load()
  if (!store.notes.length && !store.journal.length && !Object.keys(store.apps).length) return ''
  return renderLongTerm(store)
}

export function recordTaskOutcome(goal: string, result: string, files: string[] = []): void {
  addJournal(load(), goal, result, files)
  persist()
}

export function learnApp(name: string, target: string): void {
  const s = load()
  const k = String(name ?? '').trim().toLowerCase()
  if (!k || s.apps[k] === target) return
  setApp(s, name, target)
  persist()
}

export function learnedApp(name: string): string | null {
  return load().apps[String(name ?? '').trim().toLowerCase()] ?? null
}
