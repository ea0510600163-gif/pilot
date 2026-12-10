import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

const ROOT = new URL('..', import.meta.url).href
const dir = mkdtempSync(join(tmpdir(), 'nt-session-draft-'))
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

const { createSession, getSession, listSessions } = await import(ROOT + '/src/main/agent/session.ts')

test('المحادثة الفارغة مسودة لا تُسجَّل في القائمة', () => {
  const s = createSession('studio')
  assert.equal(listSessions().some((x) => x.id === s.id), false)
  assert.equal(getSession(s.id)?.id, s.id)
})

test('عند أول رسالة تُحفظ المحادثة وتظهر في القائمة', () => {
  const s = createSession('studio')
  s.messages.push({ role: 'user', origin: 'human', content: [{ type: 'text', text: 'مرحبا' }] })
  s.save()
  assert.equal(listSessions().some((x) => x.id === s.id), true)
})

test('مسودة مشروع فارغة لا تُسجَّل حتى تتكلم فيها', () => {
  const s = createSession('studio')
  s.projectId = 'prj_draft_test'
  s.title = 'مشروع تجريبي'
  s.save()
  assert.equal(listSessions().some((x) => x.id === s.id), false)
  s.messages.push({ role: 'user', origin: 'human', content: [{ type: 'text', text: 'ابدأ' }] })
  s.save()
  assert.equal(listSessions().some((x) => x.id === s.id), true)
})

process.on('exit', () => {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
})
