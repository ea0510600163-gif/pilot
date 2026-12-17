import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).href
const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase'])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      const code = [
        "export const app = { getPath: () => process.env.NT_DB_TEST_DIR || '/tmp/nt-imagegen-test' }",
        "export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }",
        "export const BrowserWindow = class {}",
        "export const WebContentsView = class {}",
        "export const ipcMain = { handle() {}, on() {}, removeHandler() {} }",
        "export const shell = {}",
        "export const dialog = {}",
        "export const nativeImage = {}",
        "export const clipboard = {}",
        "export const session = {}",
        "export default { app: { getPath: () => '/tmp/nt-imagegen-test' } }"
      ].join('\n')
      return { url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true }
    }
    let s = specifier
    if (s.startsWith('@shared/')) s = new URL('src/shared/' + s.slice('@shared/'.length) + '.ts', ROOT).href
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'(\.\/types|\.\/providers\/types)'/g, (_m, names, spec) => {
      const keep = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')))
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

const { isSafeImagePath, parseCollectionText } = await import(ROOT + '/src/shared/imageGen.ts')
const { imageTools, readCollectionFile } = await import(ROOT + '/src/main/tools/image.ts')

const tool = (name) => imageTools.find((t) => t.name === name)
const ctxFor = (cwd) => ({
  sessionId: 's1',
  signal: AbortSignal.timeout(30000),
  vision: false,
  project: () => null,
  cwd: () => cwd,
  model: () => ({ providerId: 'p', modelId: 'm' }),
  bind: () => {},
  ask: async () => '',
  plan: () => [],
  setPlan: () => {},
  setPhase: () => {},
  settings: () => ({}),
  permissionMode: () => 'full'
})

const PNG_1x1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex')

test('العقد: مجموعة صالحة تُقبل وتُطبَّع', () => {
  const r = parseCollectionText(JSON.stringify({
    title: 'رحلة',
    images: [{ id: 'a1', prompt: 'cat', path: 'generated/cat.png', width: 1024, height: 1024, credits: 100, createdAt: 1 }]
  }))
  assert.equal(r.ok, true)
  assert.equal(r.value.images.length, 1)
  assert.equal(r.value.images[0].model, 'Pilot Image')
  assert.equal(r.value.images[0].aspectRatio, '16:9')
})

test('العقد: مسارات خطرة تُرفض', () => {
  for (const p of ['../x.png', '/abs/x.png', 'C:\\x.png', 'https://e/x.png', 'generated/../x.png', 'x.txt', 'generated/%2e%2e/x.png', 'generated/%2Fx.png']) {
    assert.equal(isSafeImagePath(p), false, p)
  }
  assert.equal(isSafeImagePath('generated/cat.png'), true)
  const bad = parseCollectionText(JSON.stringify({ images: [{ id: 'a', prompt: 'x', path: '../x.png' }] }))
  assert.equal(bad.ok, false)
})

test('العقد: مكررات ونسب غير معروفة تُرفض', () => {
  const dup = parseCollectionText(JSON.stringify({ images: [
    { id: 'a', prompt: 'x', path: 'generated/a.png' },
    { id: 'a', prompt: 'y', path: 'generated/b.png' }
  ] }))
  assert.equal(dup.ok, false)
  const badAspect = parseCollectionText(JSON.stringify({ images: [
    { id: 'a', prompt: 'x', path: 'generated/a.png', aspectRatio: '7:3' }
  ] }))
  assert.equal(badAspect.ok, false)
})

test('الأداة: بلا جلسة/خادم تفشل بنص واضح ولا تكتب مجموعة', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-imagegen-'))
  try {
    const r = await tool('generate_image').run({ prompt: 'a red apple logo', aspect_ratio: '1:1', count: 1 }, ctxFor(dir))
    assert.equal(r.isError, true)
    assert.match(r.content, /خادم الصور|account_required/)
    assert.equal(readCollectionFile(dir).state, 'missing')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('الأداة: وصف فارغ يُرفض دون أي استدعاء خادم', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-imagegen-'))
  try {
    const r = await tool('generate_image').run({ prompt: '   ' }, ctxFor(dir))
    assert.equal(r.isError, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('الأداة: صورة مرجعية خارج المشروع تُرفض', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-imagegen-'))
  const outside = join(tmpdir(), 'outside-ref.png')
  try {
    writeFileSync(outside, PNG_1x1)
    const r = await tool('generate_image').run({ prompt: 'edit this', references: [outside] }, ctxFor(dir))
    assert.equal(r.isError, true)
  } finally {
    rmSync(outside, { force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('التسجيل: الأدوات مسجلة في registry ومجموعة image موجودة', async () => {
  const { ALL_TOOLS } = await import(ROOT + '/src/main/tools/registry.ts')
  for (const name of ['generate_image', 'image_quote', 'image_collection']) {
    assert.ok(ALL_TOOLS.some((t) => t.name === name), name)
  }
  const skillsSrc = readFileSync(new URL('../src/main/agent/skills.ts', import.meta.url), 'utf8')
  assert.match(skillsSrc, /'image-studio-pro':/)
  const collSrc = readFileSync(new URL('../src/shared/imageGen.ts', import.meta.url), 'utf8')
  assert.match(collSrc, /export function parseCollectionText/)
})
