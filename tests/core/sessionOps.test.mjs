import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

const ROOT = new URL('../..', import.meta.url).href
const dir = mkdtempSync(join(tmpdir(), 'nt-session-ops-'))
process.env.NT_DB_TEST_DIR = dir
globalThis.require = createRequire(import.meta.url)

const stub = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true })

const ELECTRON_STUB = `
export const app = { getPath: () => process.env.NT_DB_TEST_DIR }
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s), 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') }
export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
export const shell = { openExternal: async () => {}, openPath: async () => '' }
export class BrowserWindow { static getAllWindows() { return [] } }
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return stub(ELECTRON_STUB)
    let s = specifier
    if (s.startsWith('@shared/')) s = ROOT + '/src/shared/' + s.slice('@shared/'.length) + '.ts'
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  }
})

const { createSession, listSessions, renameSession, setSessionPinned, setSessionArchived, deleteSessionPermanent, deleteAllSessions, forkSession, searchSessions, autoArchiveSessions, pruneEmptySessions } = await import(ROOT + '/src/main/agent/session.ts')
const { db } = await import(ROOT + '/src/main/store/db.ts')
const { importProject, listProjects, listRemovedProjects, deleteProject, restoreProject, purgeProject } = await import(ROOT + '/src/main/workspace/projects.ts')

function spokenSession(title, text) {
  const s = createSession('studio')
  s.title = title
  s.messages.push({ role: 'user', origin: 'human', content: [{ type: 'text', text }] })
  db().msgAppend(s.id, s.messages)
  s.save()
  return s
}

test('إعادة التسمية والتثبيت تنعكسان في القائمة', () => {
  const a = spokenSession('الأولى', 'رسالة أولى')
  const b = spokenSession('الثانية', 'رسالة ثانية')
  renameSession(a.id, 'اسم مخصص')
  setSessionPinned(b.id, true)
  const list = listSessions()
  assert.equal(list.find((x) => x.id === a.id)?.title, 'اسم مخصص')
  assert.equal(list[0].id, b.id)
  assert.throws(() => renameSession(a.id, '   '), /مطلوب/)
})

test('الأرشفة تمنع الجارية والحذف الدائم للمؤرشفة فقط', () => {
  const s = spokenSession('للأرشفة', 'محتوى')
  assert.throws(() => deleteSessionPermanent(s.id), /أرشفها أولاً/)
  s.running = true
  assert.throws(() => setSessionArchived(s.id, true), /أوقف/)
  s.running = false
  setSessionArchived(s.id, true)
  assert.equal(listSessions().find((x) => x.id === s.id)?.archived, true)
  assert.equal(deleteSessionPermanent(s.id), true)
  assert.equal(listSessions().some((x) => x.id === s.id), false)
})

test('التفرع ينسخ الرسائل بلا مشاركة مراجع', () => {
  const src = spokenSession('أصل', 'نص الأصل')
  const fork = forkSession(src.id)
  assert.notEqual(fork.id, src.id)
  assert.match(fork.title, /فرع/)
  fork.messages[0].content[0].text = 'معدّل'
  assert.equal(src.messages[0].content[0].text, 'نص الأصل')
  assert.equal(listSessions().some((x) => x.id === fork.id), true)
})

test('البحث يجد المحتوى ويعيد مقطعاً سياقياً', () => {
  spokenSession('شحن', 'تفاصيل الشحن البحري إلى جدة كاملة هنا')
  const hits = searchSessions('الشحن البحري')
  assert.equal(hits.length >= 1, true)
  assert.match(hits[0].snippet, /الشحن البحري/)
})

test('الأرشفة التلقائية تؤرشف الخامل فقط', () => {
  const s = spokenSession('قديمة', 'محتوى قديم')
  const meta = db().get('sessions', s.id)
  db().put('sessions', s.id, { ...meta, updatedAt: Date.now() - 10 * 86_400_000 })
  assert.equal(autoArchiveSessions(7) >= 1, true)
  assert.equal(listSessions().find((x) => x.id === s.id)?.archived, true)
  assert.equal(autoArchiveSessions(0), 0)
})

test('تنقية الجلسات الفارغة القديمة من قاعدة البيانات', () => {
  db().put('sessions', 'ses_legacy_empty', { id: 'ses_legacy_empty', projectId: null, title: 'محادثة جديدة', updatedAt: Date.now(), resumable: false, plan: [], model: null, cumulativeSteps: 0, mode: 'studio' })
  pruneEmptySessions()
  assert.equal(listSessions().some((x) => x.id === 'ses_legacy_empty'), false)
})

test('حذف المشروع ناعم: يختفي من القائمة ويستعاد بإعادة الاستيراد', () => {
  const pdir = mkdtempSync(join(tmpdir(), 'nt-proj-'))
  try {
    const p = importProject(pdir)
    assert.equal(listProjects().some((x) => x.id === p.id), true)
    assert.equal(deleteProject(p.id).removed, true)
    assert.equal(listProjects().some((x) => x.id === p.id), false)
    assert.equal(listRemovedProjects().some((x) => x.id === p.id), true)
    assert.equal(purgeProject(p.id).purged, true)
    assert.equal(listRemovedProjects().some((x) => x.id === p.id), false)
    const p2 = importProject(pdir)
    deleteProject(p2.id)
    const restored = importProject(pdir)
    assert.equal(restored.id, p2.id)
    assert.equal(restored.deleted, false)
    assert.equal(restoreProject(p2.id)?.deleted, false)
  } finally {
    rmSync(pdir, { recursive: true, force: true })
  }
})

test('deleteAllSessions: يتخطى الجاري بلا force، ويحذفه مع force، ولا يعود بعد الحذف', () => {
  const a = spokenSession('حذف-الكل-أ', 'نص')
  const b = spokenSession('حذف-الكل-ب', 'نص')
  b.running = true
  deleteAllSessions()
  assert.equal(db().get('sessions', a.id), undefined, 'غير الجاري يُحذف')
  assert.notEqual(db().get('sessions', b.id), undefined, 'الجاري يبقى بلا force')
  b.running = false
  assert.ok(deleteAllSessions(true) >= 1)
  assert.equal(db().get('sessions', b.id), undefined, 'force يحذف الجاري')
  b.save()
  assert.equal(db().get('sessions', b.id), undefined, 'الجلسة المحذوفة لا تُعاد كتابتها بحفظ متأخر')
})

process.on('exit', () => {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
})
