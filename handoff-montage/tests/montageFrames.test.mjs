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
    let s = specifier
    if (s.startsWith('@shared/')) s = new URL('src/shared/' + s.slice('@shared/'.length) + '.ts', ROOT).href
    else if (s.startsWith('@/')) s = new URL('src/renderer/' + s.slice(2) + '.ts', ROOT).href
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

const { prepareTimelineExport, writeExportFrames, writeTimelineFile } = await import(ROOT + '/src/main/tools/montage.ts')

const dir = mkdtempSync(join(tmpdir(), 'nt-montage-frames-'))
writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 't', kind: 'text', text: 'x', duration: 1 }] }))
const prepared = await prepareTimelineExport(dir, {})
if (!prepared.ok) throw new Error(`prepareTimelineExport failed: ${prepared.message}`)
const jobId = prepared.job.jobId
const framePath = (i) => join(dir, '.agent', 'montage-frames', jobId, `frame-${String(i).padStart(5, '0')}.jpg`)

test('دفعة سليمة تُكتب كاملة بعدّادات صريحة وملفات على القرص', () => {
  const r = writeExportFrames(jobId, [
    { i: 0, data: new Uint8Array([0xff, 0xd8, 0x01]) },
    { i: 1, data: new Uint8Array([0xff, 0xd8, 0x02]) }
  ])
  assert.deepEqual(r, { ok: true, written: 2, skipped: 0 })
  assert.equal(existsSync(framePath(0)), true)
  assert.equal(existsSync(framePath(1)), true)
  assert.deepEqual([...readFileSync(framePath(0))], [0xff, 0xd8, 0x01])
})

test('مهمة غير موجودة تُرجع صفر مكتوب وكل الدفعة متروكة', () => {
  const r = writeExportFrames('job-missing', [{ i: 0, data: new Uint8Array([1]) }, { i: 1, data: new Uint8Array([2]) }])
  assert.deepEqual(r, { ok: false, written: 0, skipped: 2 })
})

test('خليط صالح وفاسد يُعدّ بدقة ولا يدّعي النجاح الكلي', () => {
  const r = writeExportFrames(jobId, [
    { i: 2, data: new Uint8Array([0xff, 0xd8, 0x03]) },
    { i: 9999, data: new Uint8Array([9]) },
    { i: 3, data: new Uint8Array([]) },
    { i: 1.5, data: new Uint8Array([4]) }
  ])
  assert.deepEqual(r, { ok: false, written: 1, skipped: 3 })
  assert.equal(existsSync(framePath(2)), true)
  assert.equal(existsSync(framePath(3)), false)
})

test('دفعة فارغة ودفعة فوق سقف 4096 تُرفضان بعدّادات صادقة', () => {
  assert.deepEqual(writeExportFrames(jobId, []), { ok: false, written: 0, skipped: 0 })
  const huge = Array.from({ length: 4097 }, (_, i) => ({ i, data: new Uint8Array([1]) }))
  assert.deepEqual(writeExportFrames(jobId, huge), { ok: false, written: 0, skipped: 4097 })
})

test('إطار فوق سقف ستة عشر ميغابايت يُتروك ولا يُكتب', () => {
  const r = writeExportFrames(jobId, [{ i: 4, data: new Uint8Array(16 * 1024 * 1024 + 1) }])
  assert.deepEqual(r, { ok: false, written: 0, skipped: 1 })
  assert.equal(existsSync(framePath(4)), false)
})

test('عقد IPC يمرّر العدّادات كما هي ويحسب المتروك عند البوابة', () => {
  const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  assert.match(ipc, /return \{ ok: r\.ok && r\.skipped === 0, written: r\.written, skipped: dropped \+ r\.skipped \}/)
  const shared = readFileSync(new URL('../src/shared/ipc.ts', import.meta.url), 'utf8')
  assert.match(shared, /writeFrames\(jobId: string, frames: Array<\{ i: number; data: ArrayBuffer \}>\): Promise<\{ ok: boolean; written: number; skipped: number \}>/)
})

test('تنظيف مؤقت', () => {
  rmSync(dir, { recursive: true, force: true })
})
