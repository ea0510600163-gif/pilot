import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  AxSnapshotCache,
  appendAttempt,
  applyAxEchoSurfaceTrust,
  classifyInsertionReadback,
  classifyReplacementReadback,
  decideSnapshotMode,
  diffAxSnapshots,
  finalizeDelivery,
  normalizeAxTree,
  uiaControlTypeToKind
} from '../src/main/desktop/axSnapshot.ts'
import {
  cuaErrorLine,
  normalizeKeyChord,
  normalizeModifiers,
  resolveTextRange,
  retryGuidanceFor,
  textRangeSplitsUtf16SurrogatePair,
  validateKeyChord,
  validateScrollAmount,
  validateSyntheticText
} from '../src/main/desktop/cuaKeys.ts'

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const node = (role, title, extra = {}) => ({
  role,
  title,
  value: extra.value ?? null,
  bounds: extra.bounds ?? [0, 0, 10, 10],
  enabled: extra.enabled ?? true,
  focused: extra.focused ?? false,
  editable: extra.editable ?? false,
  actions: extra.actions ?? [],
  hasMenu: extra.hasMenu ?? false,
  ...(extra.children ? { children: extra.children } : {})
})

test('diffAxSnapshots: added/updated/removed/focus like the sample snapshot diff', () => {
  const before = {
    window: { title: 'App', window_id: 1, bounds: [0, 0, 100, 100] },
    elements: [
      node('Button', 'OK', { actions: ['AXPress'] }),
      node('Edit', 'Field', { value: 'old', editable: true }),
      node('Button', 'Gone', { actions: ['AXPress'] })
    ]
  }
  const after = {
    window: { title: 'App', window_id: 1, bounds: [0, 0, 100, 100] },
    elements: [
      node('Button', 'OK', { actions: ['AXPress'] }),
      node('Edit', 'Field', { value: 'new', editable: true, focused: true }),
      node('Button', 'Fresh', { actions: ['AXPress'] })
    ]
  }
  const d = diffAxSnapshots(before, after)
  assert.equal(d.added_count, 1)
  assert.equal(d.removed_count, 1)
  assert.equal(d.updated_count, 1)
  assert.equal(d.focus_changed, true)
  assert.equal(d.added[0].title, 'Fresh')
  assert.equal(d.updated[0].changes.value, 'new')
  const first = diffAxSnapshots(null, after)
  assert.equal(first.added_count, 3)
})

test('decideSnapshotMode: full on window change, delta on small change, no_change when identical', () => {
  const base = {
    previousWindowTitle: 'App',
    newWindowTitle: 'App',
    previousWindowId: 1,
    newWindowId: 1,
    previousWindowBounds: [0, 0, 10, 10],
    newWindowBounds: [0, 0, 10, 10],
    totalElements: 100
  }
  const mk = (a, r, u, fc = false) => ({
    added: [],
    updated: [],
    removed: [],
    added_count: a,
    removed_count: r,
    updated_count: u,
    focus_changed: fc,
    focused_title: null
  })
  assert.equal(decideSnapshotMode(mk(0, 0, 0), base), 'no_change')
  assert.equal(decideSnapshotMode(mk(2, 1, 1), base), 'delta')
  assert.equal(decideSnapshotMode(mk(60, 0, 0), base), 'full')
  assert.equal(decideSnapshotMode(mk(1, 0, 0), { ...base, newWindowId: 2 }), 'full')
  assert.equal(decideSnapshotMode(null, base), 'full')
  const cache = new AxSnapshotCache()
  cache.set(7, { window: { window_id: 42, title: 'W', bounds: [0, 0, 1, 1] }, elements: [] }, 's-1')
  assert.equal(cache.get(7, { window_id: 42 })?.stateId, 's-1')
})

test('normalizeAxTree: prunes non-descriptive containers, merges text siblings, flattens redundant wrappers', () => {
  const tree = normalizeAxTree([
    node('Group', '', {
      children: [
        node('Group', '', {
          children: [node('Button', 'Save', { actions: ['AXPress'] })]
        })
      ]
    }),
    node('Text', 'Hello', {}),
    node('Text', 'world', {}),
    node('Group', '', { children: [node('Group', '', {})] })
  ])
  const titles = tree.map((n) => n.title)
  assert.ok(titles.includes('Save'), `kept button: ${titles}`)
  assert.ok(titles.some((t) => t && t.includes('Hello') && t.includes('world')), `merged text: ${titles}`)
  assert.ok(!titles.includes(''), 'empty containers pruned')
  const save = tree.find((n) => n.title === 'Save')
  assert.equal(save?.children, undefined)
})

test('delivery receipt: escalated only when background attempts all not_sent before a sent foreground attempt', () => {
  let d = appendAttempt(null, { path: 'ax', dispatch_status: 'not_sent', reason: 'miss' })
  d = appendAttempt(d, { path: 'post_message', dispatch_status: 'not_sent', reason: 'failed' })
  d = appendAttempt(d, { path: 'foreground_send_input', dispatch_status: 'sent' })
  const fin = finalizeDelivery(d)
  assert.equal(fin.path, 'foreground_send_input')
  assert.equal(fin.escalated, true)
  let d2 = appendAttempt(null, { path: 'post_message', dispatch_status: 'sent' })
  const fin2 = finalizeDelivery(d2)
  assert.equal(fin2.escalated, false)
  assert.equal(finalizeDelivery(null), null)
})

test('readback classification matches the sample value/insertion verdicts', () => {
  assert.deepEqual(classifyInsertionReadback('a', 'abc', 'bc'), { verify: 'changed_contains', effect: 'unverifiable' })
  assert.deepEqual(classifyInsertionReadback(null, 'x', 'x'), { verify: 'unreadable', effect: 'unverifiable' })
  assert.equal(classifyReplacementReadback('old', 'new', 'new').effect, 'confirmed')
  assert.equal(classifyReplacementReadback('new', 'new', 'new').idempotent, true)
  assert.equal(classifyReplacementReadback('old', 'old', 'new').verify, 'pending')
  const demoted = applyAxEchoSurfaceTrust({ verify: 'confirmed', effect: 'confirmed' }, true)
  assert.equal(demoted.effect, 'unverifiable')
  assert.equal(demoted.axEchoDemoted, true)
  assert.equal(applyAxEchoSurfaceTrust({ verify: 'confirmed', effect: 'confirmed' }, false).effect, 'confirmed')
})

test('key chord normalization and validation follow the sample broker rules', () => {
  assert.equal(normalizeKeyChord('Control_L+a', 'win32'), 'ctrl+a')
  assert.equal(normalizeKeyChord('Return', 'win32'), 'return')
  assert.equal(normalizeKeyChord('super+c', 'win32'), 'win+c')
  assert.equal(normalizeKeyChord('Escape', 'win32'), 'esc')
  assert.equal(validateKeyChord('ctrl+l', 'key').ok, true)
  assert.equal(validateKeyChord('ctrl+shift+p', 'key').ok, true)
  assert.equal(validateKeyChord('ctrl+nosuchkeytoken', 'key').ok, false)
  assert.equal(validateKeyChord('a+b+c+d+e+f+g+h+i', 'key').ok, false)
  assert.equal(validateSyntheticText('x'.repeat(1025), 'type').ok, false)
  assert.equal(validateSyntheticText('ok', 'type').ok, true)
})

test('scroll amount and modifiers validation', () => {
  assert.equal(validateScrollAmount(undefined).amount, 3)
  assert.equal(validateScrollAmount(0).ok, true)
  assert.equal(validateScrollAmount(100).ok, true)
  assert.equal(validateScrollAmount(101).ok, false)
  assert.equal(validateScrollAmount(1.5).ok, false)
  assert.equal(normalizeModifiers('ctrl+shift', 'click').chord, 'ctrl+shift')
  assert.equal(normalizeModifiers('control+ctrl', 'click').chord, 'ctrl')
  assert.equal(normalizeModifiers('bogus', 'click').ok, false)
})

test('resolveTextRange: unique, ambiguous refused, prefix disambiguation, cursor placement', () => {
  const value = 'hello world hello moon'
  assert.deepEqual(resolveTextRange(value, 'moon').range, [18, 4])
  const amb = resolveTextRange(value, 'hello')
  assert.equal(amb.ok, false)
  assert.equal(amb.code, 'NOT_SELECTABLE')
  assert.equal(amb.matches, 2)
  assert.deepEqual(resolveTextRange(value, 'hello', { suffix: ' world' }).range, [0, 5])
  assert.deepEqual(resolveTextRange(value, 'hello', { selectionType: 'cursor_before' }).ok, false)
  assert.deepEqual(resolveTextRange(value, 'moon', { selectionType: 'cursor_before' }).range, [18, 0])
  assert.deepEqual(resolveTextRange(value, 'moon', { selectionType: 'cursor_after' }).range, [22, 0])
  assert.equal(resolveTextRange(undefined, 'x').ok, false)
  assert.deepEqual(resolveTextRange(value, { start: 3, length: 2 }).range, [3, 2])
  const emoji = 'a😀b'
  assert.equal(textRangeSplitsUtf16SurrogatePair(emoji, [2, 1]), true)
  assert.equal(textRangeSplitsUtf16SurrogatePair(emoji, [1, 2]), false)
})

test('error codes: retry guidance and actionSent semantics', () => {
  assert.equal(retryGuidanceFor('CONTROLLER_BUSY', false), 'never')
  assert.equal(retryGuidanceFor('ELEMENT_UNAVAILABLE', false), 'reobserve')
  assert.equal(retryGuidanceFor('TIMEOUT', false), 'retry')
  assert.equal(retryGuidanceFor('PERMISSION_DENIED', true), 'reobserve')
  assert.match(cuaErrorLine('STALE_STATE', false), /\[code=STALE_STATE actionSent=false retry=reobserve\]/)
  assert.match(cuaErrorLine('TIMEOUT', 'unknown'), /actionSent=unknown retry=screenshot_first/)
})

test('UIA control types map to sample kinds', () => {
  assert.equal(uiaControlTypeToKind('Button'), 'button')
  assert.equal(uiaControlTypeToKind('Edit'), 'textfield')
  assert.equal(uiaControlTypeToKind('Document'), 'textarea')
  assert.equal(uiaControlTypeToKind('ListItem'), 'row')
  assert.equal(uiaControlTypeToKind('Group'), '')
  assert.equal(uiaControlTypeToKind('Nonsense'), '')
})

test('worker implements the sample delivery primitives; controller ladder and robot glide coexist', () => {
  const script = read('src/main/desktop/workerScript.ts')
  for (const marker of [
    'PostClickJson',
    'PostKeyJson',
    'PostCharJson',
    'PostScrollJson',
    'PostDragJson',
    'CaptureTreeJson',
    'PatternCallJson',
    'SelectTextElementJson',
    'HitTestInvokeJson',
    'ClassifyWindowJson',
    'ElementScrollJson',
    '"postClick"',
    '"captureTree"',
    '"patternCall"'
  ]) {
    assert.ok(script.includes(marker), `workerScript missing ${marker}`)
  }
  const controller = read('src/main/desktop/controller.ts')
  for (const marker of [
    'hitTestInvoke',
    "'postClick'",
    'foregroundKeyed',
    'frame_pixel_projection_v1',
    '[effect_evidence unchanged]',
    "'get_app_state'",
    "'perform_action'",
    "'select_text'",
    "'paste'",
    "'request_access'",
    "'stop_control'",
    'floatingHud.trackToPhysical',
    'floatingHud.emitTouch',
    'floatingHud.trackPathToPhysical'
  ]) {
    assert.ok(controller.includes(marker), `controller missing ${marker}`)
  }
  assert.match(controller, /async function|runComputerAction/)
})

