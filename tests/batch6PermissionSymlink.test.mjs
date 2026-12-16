import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

const ROOT = new URL('..', import.meta.url).href
const stub = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true })

const BUS_STUB = `
export function send(channel, payload) { (globalThis.__sent ||= []).push({ channel, payload }) }
export function getWindow() {
  if (globalThis.__win === undefined) return { isDestroyed() { return false }, webContents: { isDestroyed() { return false } } }
  return globalThis.__win
}
export function setWindow() {}
export function flushAll() {}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../bus') return stub(BUS_STUB)
    let s = specifier
    if (s.startsWith('@shared/')) s = ROOT + '/src/shared/' + s.slice('@shared/'.length) + '.ts'
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  }
})

const { PLAN_DENIED, describeTarget, gateTool, isRisky } = await import(ROOT + '/src/main/tools/permission.ts')

function workspace() {
  return mkdtempSync(join(tmpdir(), 'nt-perm-link-'))
}

function linkedPath(cwd) {
  writeFileSync(join(cwd, '.env'), 'SECRET=1\n')
  try {
    symlinkSync(join(cwd, '.env'), join(cwd, 'innocent.txt'), 'file')
    return 'innocent.txt'
  } catch {
    mkdirSync(join(cwd, '.env-dir'), { recursive: true })
    writeFileSync(join(cwd, '.env-dir', 'inner.txt'), 'SECRET=1\n')
    symlinkSync(join(cwd, '.env-dir'), join(cwd, 'innocent-link'), 'junction')
    return 'innocent-link'
  }
}

test('رابط رمزي إلى ملف حساس لا يمرّ كقراءة بريئة في وضع الخطة', async () => {
  const cwd = workspace()
  try {
    const argPath = linkedPath(cwd)
    assert.equal(isRisky('read_file', { path: argPath }, cwd).risky, true, `توقّع خطراً عبر الرابط: ${argPath}`)
    const denied = await gateTool({ permissionMode: 'plan', sessionId: 'sess', toolName: 'read_file', args: { path: argPath }, cwd })
    assert.equal(denied, PLAN_DENIED, 'وضع الخطة يجب أن يرفض القراءة عبر الرابط إلى الحساس')
    const target = describeTarget('read_file', { path: argPath }, cwd)
    assert.match(target, /\.env/, `هدف الموافقة يجب أن يُظهر الهدف الحقيقي: ${target}`)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('ملف بريء حقيقي بلا رابط يبقى آمناً في نفس المساحة', async () => {
  const cwd = workspace()
  try {
    writeFileSync(join(cwd, 'plain.txt'), 'hello\n')
    assert.equal(isRisky('read_file', { path: 'plain.txt' }, cwd).risky, false)
    assert.equal(await gateTool({ permissionMode: 'plan', sessionId: 'sess', toolName: 'read_file', args: { path: 'plain.txt' }, cwd }), null)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('كتابة فوق رابط إلى ملف حساس حرجة لا تُسمح تلقائياً في وضع edit', async () => {
  const cwd = workspace()
  try {
    const argPath = linkedPath(cwd)
    assert.equal(isRisky('write_file', { path: argPath, content: 'x' }, cwd).risky, true)
    globalThis.__sent = []
    const promise = gateTool({ permissionMode: 'edit', sessionId: 'sess', toolName: 'write_file', args: { path: argPath, content: 'x' }, cwd })
    await new Promise((r) => setImmediate(r))
    assert.equal(globalThis.__sent.length, 1, 'edit يجب أن يسأل قبل الكتابة عبر الرابط إلى الحساس')
    assert.equal(globalThis.__sent[0].payload.danger, true)
    const { answerApproval } = await import(ROOT + '/src/main/tools/permission.ts')
    answerApproval(globalThis.__sent[0].payload.requestId, false)
    assert.notEqual(await promise, null)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
