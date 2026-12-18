import { test } from 'node:test'
import assert from 'node:assert/strict'
import './helpers/electronHooks.mjs'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).href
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
