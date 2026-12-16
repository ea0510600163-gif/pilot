import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

const ROOT = new URL('..', import.meta.url).href
const dir = mkdtempSync(join(tmpdir(), 'nt-lazy-'))
process.env.NT_DB_TEST_DIR = dir

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      const code = [
        "export const app = { getPath: () => process.env.NT_DB_TEST_DIR }",
        "export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }",
        "export const BrowserWindow = class {}",
        "export const WebContentsView = class {}",
        "export const ipcMain = { handle() {}, on() {}, removeHandler() {} }",
        "export const shell = {}",
        "export const dialog = {}",
        "export const nativeImage = {}",
        "export const clipboard = {}",
        "export const session = {}",
        "export default {}"
      ].join('\n')
      return { url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true }
    }
    let s = specifier
    if (s.startsWith('@shared/')) s = ROOT + '/src/shared/' + s.slice('@shared/'.length) + '.ts'
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase', 'GitOutcome', 'ExecResult'])
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'([^']*(?:\/types|\/projects|\/index))'/g, (m, names, spec) => {
      const keep = names.split(',').map((n) => n.trim()).filter(Boolean).filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')) && !n.startsWith('type '))
      if (keep.length === names.split(',').filter((n) => n.trim()).length) return m
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

const { executeTool } = await import(ROOT + '/src/main/agent/toolExecutor.ts')

function fakeCtx(cwd) {
  return {
    sessionId: 'lazy1',
    signal: new AbortController().signal,
    vision: false,
    settings: () => ({ permissionMode: 'full', workspaceRoot: cwd }),
    cwd: () => cwd,
    project: () => null,
    plan: () => [],
    setPlan() {},
    setPhase() {},
    bind() {},
    model: () => ({ id: 't', tools: true, vision: false, contextWindow: 1000 }),
    ask: async () => ''
  }
}

test('استيراد المنفّذ لا يسحب سلسلة electron screen عبر الوكيل الفرعي', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nt-lazy-cwd-'))
  try {
    const tool = {
      name: 'fake_lazy',
      description: '',
      schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false },
      run: async (i) => ({ content: `number:${i.n}` })
    }
    const r = await executeTool(tool, { n: '7' }, fakeCtx(cwd), 'c1')
    assert.equal(r.content, 'number:7')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('send_message لا يكسر التنفيذ حين يفشل التحميل الكسول للوكيل الفرعي', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nt-lazy-cwd2-'))
  try {
    const tool = {
      name: 'send_message',
      description: '',
      schema: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'], additionalProperties: false },
      run: async (i) => ({ content: `sent:${i.to}` })
    }
    const r = await executeTool(tool, { to: 'agt_missing' }, fakeCtx(cwd), 'c2')
    assert.equal(r.content, 'sent:agt_missing')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('الاستيراد الثابت للمنفّذ خالٍ من الوكيل الفرعي وسطح المكتب', () => {
  const src = readFileSync(new URL('../src/main/agent/toolExecutor.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /^import[^\n]*subagent/m)
  assert.doesNotMatch(src, /^import[^\n]*(floatingHud|desktop\/)/m)
  assert.match(src, /tool\.name === 'send_message'/)
  assert.match(src, /await import\('\.\.\/tools\/subagent'\)/)
})

test('تنظيف مؤقت', () => {
  rmSync(dir, { recursive: true, force: true })
})
