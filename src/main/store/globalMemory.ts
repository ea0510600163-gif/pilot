import { db } from './db'

interface GlobalMemory {
  prefs: Record<string, string>
}

const MAX_PREF_ENTRIES = 200
const MAX_PREF_VALUE = 4000

export const readGlobalMemory = (): GlobalMemory => {
  const m = db().get<GlobalMemory>('kv', 'globalMemory')
  const prefs = m?.prefs && typeof m.prefs === 'object' && !Array.isArray(m.prefs) ? m.prefs : {}
  return { prefs: Object.fromEntries(Object.entries(prefs).filter(([k, v]) => k && typeof v === 'string')) }
}

export function writeGlobalPreference(key: string, value: string): void {
  const k = typeof key === 'string' ? key.trim() : ''
  if (!k || k === '__proto__') throw new Error('مفتاح التفضيل غير صالح')
  if (typeof value !== 'string' || value.length > MAX_PREF_VALUE) throw new Error(`قيمة التفضيل طويلة جداً (الحد ${MAX_PREF_VALUE} حرف)`)
  const memory = readGlobalMemory()
  if (!(k in memory.prefs) && Object.keys(memory.prefs).length >= MAX_PREF_ENTRIES) throw new Error(`عدد التفضيلات العامة بلغ الحد الأقصى (${MAX_PREF_ENTRIES})`)
  memory.prefs[k] = value
  db().put('kv', 'globalMemory', memory)
}
