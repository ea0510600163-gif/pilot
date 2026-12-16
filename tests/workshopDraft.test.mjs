import test from 'node:test'
import assert from 'node:assert/strict'
import { workshopDraft } from '../src/renderer/lib/workshopDraft.ts'

const ok = { ok: true, message: '' }
const encode = x => x === 'invalid' ? null : x

test('workshop serializes saves and undo while the first write is pending', async () => {
  const gate = Promise.withResolvers()
  const writes = []
  const d = workshopDraft('A', encode, async text => {
    writes.push(text)
    if (text === 'B') await gate.promise
    return ok
  }, assert.fail)
  d.edit('B')
  const first = d.flush()
  await Promise.resolve()
  d.undo()
  const second = d.flush()
  assert.deepEqual(writes, ['B'])
  gate.resolve()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.deepEqual(writes, ['B', 'A'])
  assert.equal(d.snapshot().status, 'saved')
})

test('workshop rejects stale loads and preserves undo on its own filesystem event', async () => {
  const d = workshopDraft(null, encode, async () => ok, assert.fail)
  d.load('A', 0)
  const old = d.revision()
  d.edit('B')
  assert.equal(d.load('A', d.revision()), false)
  await d.flush()
  assert.equal(d.load('A', old), false)
  assert.equal(d.load('B', d.revision()), true)
  assert.equal(d.snapshot().canUndo, true)
  assert.equal(d.load('external', d.revision()), true)
  assert.equal(d.snapshot().canUndo, false)
})

test('invalid input pauses persistence, failures retain a retryable draft', async () => {
  const errors = []
  let count = 0
  const d = workshopDraft('A', encode, async () => ++count === 1 ? { ok: false, message: 'busy' } : ok, e => errors.push(e))
  d.edit('invalid')
  assert.equal(await d.flush(), false)
  assert.equal(count, 0)
  d.edit('B')
  assert.equal(await d.flush(), false)
  assert.equal(d.snapshot().status, 'failed')
  assert.deepEqual(errors, ['busy'])
  assert.equal(await d.flush(), true)
  assert.equal(count, 2)
})

test('workshop groups consecutive slider edits and drops redo on branching', async () => {
  const d = workshopDraft('A', encode, async () => ok, assert.fail)
  d.edit('B', 'slider')
  d.edit('C', 'slider')
  d.undo()
  assert.equal(d.snapshot().value, 'A')
  d.redo()
  assert.equal(d.snapshot().value, 'C')
  d.undo()
  d.edit('D')
  assert.equal(d.snapshot().canRedo, false)
  await d.flush()
})

test('app target evidence ignores Gradle backups and resolves relative Electron entry paths', async () => {
  const { detectAppTargets } = await import('../src/shared/appTargets.ts')
  const pkg = { main: './src/main.js', devDependencies: { electron: '1' } }
  const { tiers } = detectAppTargets(['src/main.js', 'android/app/build.gradle.bak', 'docs/index.html'], pkg)
  assert.equal(tiers.windows.evidence, 'src/main.js')
  assert.equal(tiers.android.tier, 'partial')
  assert.equal(tiers.web.tier, 'partial')
  assert.equal(detectAppTargets(['android/app/build.gradle.kts'], {}).tiers.android.tier, 'detected')
})
