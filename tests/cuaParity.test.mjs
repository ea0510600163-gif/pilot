import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { win32Worker, uiWorker } from '../src/main/desktop/win32Worker.ts'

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

const WIN = process.platform === 'win32'
const QUICK = process.env.NT_VERIFY_QUICK === '1'

test(
  'فحص حي: windowContext وclassifyWindow وcaptureTree وpatternCall على النافذة النشطة',
  { skip: !WIN || QUICK },
  async () => {
    const LIVE_TIMEOUT = 30000
    try {
      const wins = await win32Worker.call('windows', {}, LIVE_TIMEOUT)
      assert.equal(wins.ok, true)
      const fg = (Array.isArray(wins.windows) ? wins.windows : []).find((w) => w.focused)
      assert.ok(fg && typeof fg.hwnd === 'number' && fg.hwnd > 0, 'نافذة نشطة بـ hwnd')
      const ctxRes = await uiWorker.call('windowContext', { hwnd: fg.hwnd }, LIVE_TIMEOUT)
      assert.equal(ctxRes.ok, true)
      const ctx = typeof ctxRes.context === 'string' ? JSON.parse(ctxRes.context) : ctxRes.context
      assert.equal(ctx.hwnd, fg.hwnd)
      assert.ok(typeof ctx.className === 'string')
      const clRes = await win32Worker.call('classifyWindow', { hwnd: fg.hwnd, kind: 'mouse_click' }, LIVE_TIMEOUT)
      const cl = typeof clRes.result === 'string' ? JSON.parse(clRes.result) : clRes.result
      assert.ok(typeof cl.host === 'string' && cl.host.length > 0, `host=${cl.host}`)
      assert.ok(['deliverable', 'dropped'].includes(cl.delivery), `delivery=${cl.delivery}`)
      const tree = await uiWorker.call('captureTree', { hwnd: fg.hwnd, maxItems: 80 }, LIVE_TIMEOUT)
      assert.equal(tree.ok, true)
      assert.ok(Array.isArray(tree.elements), 'شجرة العناصر مصفوفة')
      const pat = await uiWorker.call(
        'patternCall',
        { hwnd: fg.hwnd, role: 'Button', name: 'nonexistent-element-xyz-987', cx: -100, cy: -100, rung: 'invoke' },
        LIVE_TIMEOUT
      )
      const patRes = typeof pat.result === 'string' ? JSON.parse(pat.result) : pat.result
      assert.ok(['notfound', 'pattern_absent', 'error'].includes(patRes.result), `patternCall=${patRes.result}`)
      const hit = await win32Worker.call('hitTestInvoke', { x: 8, y: 8 }, LIVE_TIMEOUT)
      const hitRes = typeof hit.result === 'string' ? JSON.parse(hit.result) : hit.result
      assert.ok(['invoked', 'miss', 'timeout', 'possibly_sent'].includes(hitRes.result), `hitTest=${hitRes.result}`)
    } finally {
      win32Worker.destroy()
      uiWorker.destroy()
    }
  }
)

test(
  'فحص حي: captureTree وpatternCall وselectText وpostChar وpostClick على نافذة اختبار حقيقية',
  { skip: !WIN || QUICK },
  async () => {
    const LIVE_TIMEOUT = 30000
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
    const ps1 = join(tmpdir(), `nt-cua-harness-${process.pid}.ps1`)
    const harnessSrc = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$form = New-Object System.Windows.Forms.Form',
      "$form.Text = 'NT CUA Test'",
      '$form.Width = 520; $form.Height = 300',
      '$button = New-Object System.Windows.Forms.Button',
      "$button.Text = 'NextTest'; $button.AccessibleName = 'NextTest'",
      '$button.Location = New-Object System.Drawing.Point(30, 30); $button.Width = 160; $button.Height = 40',
      '$script:count = 0',
      '$button.Add_Click({ $script:count++; $form.Text = "NT CUA Test Count$($script:count)" })',
      '$textbox = New-Object System.Windows.Forms.TextBox',
      "$textbox.AccessibleName = 'MyField'; $textbox.Text = 'abc'",
      '$textbox.Location = New-Object System.Drawing.Point(30, 110); $textbox.Width = 300',
      '$form.Controls.Add($button); $form.Controls.Add($textbox)',
      '[void]$form.ShowDialog()',
      ''
    ].join('\n')
    writeFileSync(ps1, '\uFEFF' + harnessSrc, 'utf8')
    const harness = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: 'ignore', windowsHide: false })
    const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v)
    try {
      let hwnd = 0
      for (let i = 0; i < 20 && !hwnd; i++) {
        await sleepMs(400)
        const fw = await win32Worker.call('focusWindow', { query: 'NT CUA Test', maximize: false }, LIVE_TIMEOUT).catch(() => null)
        if (fw?.focused) {
          const wins = await win32Worker.call('windows', {}, LIVE_TIMEOUT)
          const w = (Array.isArray(wins.windows) ? wins.windows : []).find((x) => x.title.includes('NT CUA Test'))
          if (w) hwnd = w.hwnd
        }
      }
      assert.ok(hwnd > 0, 'نافذة الاختبار لم تظهر')
      const countOf = async () => {
        const wins = await win32Worker.call('windows', {}, LIVE_TIMEOUT)
        const w = (Array.isArray(wins.windows) ? wins.windows : []).find((x) => x.title.includes('NT CUA Test'))
        const m = /Count(\d+)$/.exec(w?.title ?? '')
        return m ? Number(m[1]) : 0
      }
      let tree = []
      for (let attempt = 0; attempt < 6 && tree.length === 0; attempt++) {
        const tr = await uiWorker.call('captureTree', { hwnd, maxItems: 200 }, LIVE_TIMEOUT)
        tree = Array.isArray(tr.elements) ? tr.elements : []
        if (!tree.length) await sleepMs(300)
      }
      const btn = tree.find((e) => e.name === 'NextTest')
      const field = tree.find((e) => e.name === 'MyField')
      assert.ok(btn, `الزر في الشجرة: ${tree.map((e) => e.name).join(',')}`)
      assert.ok(field, 'الحقل في الشجرة')
      assert.ok(Array.isArray(btn.actions) && btn.actions.includes('AXPress'), `actions=${JSON.stringify(btn.actions)}`)
      const beforeCount = await countOf()
      const pat = parse((await uiWorker.call('patternCall', { hwnd, role: btn.role, name: btn.name, cx: btn.cx, cy: btn.cy, rung: 'invoke' }, LIVE_TIMEOUT)).result)
      assert.equal(pat.result, 'invoked', `patternCall=${JSON.stringify(pat)}`)
      await sleepMs(300)
      assert.equal(await countOf(), beforeCount + 1, 'ازداد العدّاد مرة واحدة عبر patternCall')
      const foc = parse((await uiWorker.call('focusBySignature', { hwnd, role: field.role, name: field.name, cx: field.cx, cy: field.cy }, LIVE_TIMEOUT)).result)
      assert.equal(foc.focused, true, `focus=${JSON.stringify(foc)}`)
      const sel = parse((await uiWorker.call('selectTextElement', { hwnd, role: field.role, name: field.name, cx: field.cx, cy: field.cy, start: 0, length: 3, text: '' }, LIVE_TIMEOUT)).result)
      assert.equal(sel.status, 'selected', `selectText=${JSON.stringify(sel)}`)
      const pc = parse((await win32Worker.call('postChar', { hwnd, text: 'XYZ' }, LIVE_TIMEOUT)).result)
      assert.equal(pc.ok, true, `postChar=${JSON.stringify(pc)}`)
      await sleepMs(300)
      const val = parse((await uiWorker.call('elementValue', { hwnd, role: field.role, name: field.name, cx: field.cx, cy: field.cy }, LIVE_TIMEOUT)).result)
      assert.equal(val.value, 'XYZ', `قيمة الحقل بعد postChar: ${JSON.stringify(val)}`)
      const clickRes = parse((await win32Worker.call('postClick', { hwnd, x: btn.cx, y: btn.cy, button: 'left', count: 1 }, LIVE_TIMEOUT)).result)
      assert.equal(clickRes.ok, true, `postClick=${JSON.stringify(clickRes)}`)
      await sleepMs(400)
      assert.equal(await countOf(), beforeCount + 2, 'ازداد العدّاد مرة أخرى عبر postClick')
    } finally {
      try { harness.kill() } catch {}
      try { unlinkSync(ps1) } catch {}
      win32Worker.destroy()
      uiWorker.destroy()
    }
  }
)
