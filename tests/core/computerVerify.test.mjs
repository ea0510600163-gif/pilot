import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateVerifyPredicates, evaluateVerifyPredicates, waitForVerifyStable } from '../../src/main/desktop/verifyState.ts'
import { RequestReplayGuard, validateScrollAmount } from '../../src/main/desktop/cuaKeys.ts'

test('مسندات verify_state: صالحة ومرفوضة بنفس قواعد الواجهة الصارمة', () => {
  assert.equal(validateVerifyPredicates([{ window: { title_contains: 'Chrome' } }]).ok, true)
  assert.equal(validateVerifyPredicates([{ element: { name: 'حفظ', enabled: true, value_contains: 'x' } }]).ok, true)
  assert.equal(validateVerifyPredicates([]).ok, false)
  assert.equal(validateVerifyPredicates([{ window: { title_contains: 'a' }, element: { name: 'b' } }]).ok, false)
  assert.equal(validateVerifyPredicates([{ element: { enabled: true } }]).ok, false)
  assert.equal(validateVerifyPredicates([{ window: { bogus: 'a' } }]).ok, false)
  assert.equal(validateVerifyPredicates(Array.from({ length: 9 }, () => ({ window: { title_contains: 'a' } }))).ok, false)
  assert.equal(validateVerifyPredicates([{ element: { name: 'a', enabled: 'yes' } }]).ok, false)
})

test('تقييم المسندات مقابل لقطة: نافذة وعنصر وقيمة', () => {
  const snapshot = {
    windowTitle: 'Chrome — Settings',
    elements: new Map([['Save', { found: true, enabled: true, offscreen: false, value: 'hello world' }]])
  }
  const good = validateVerifyPredicates([
    { window: { title_contains: 'Settings' } },
    { element: { name: 'Save', enabled: true, value_contains: 'world' } }
  ]).predicates
  assert.equal(evaluateVerifyPredicates(good, snapshot).met, true)
  const bad = validateVerifyPredicates([{ element: { name: 'Save', value_equals: 'other' } }]).predicates
  const verdict = evaluateVerifyPredicates(bad, snapshot)
  assert.equal(verdict.met, false)
  assert.ok(verdict.failures[0].includes('Save'))
  const gone = validateVerifyPredicates([{ element: { name: 'Missing', exists: false } }]).predicates
  assert.equal(evaluateVerifyPredicates(gone, snapshot).met, true)
})

test('انتظار الثبات: يتطلب عينات متتالية ناجحة', async () => {
  const predicates = validateVerifyPredicates([{ window: { title_contains: 'Ready' } }]).predicates
  let calls = 0
  const probe = async () => {
    calls++
    return { windowTitle: calls >= 3 ? 'Ready now' : 'Loading', elements: new Map() }
  }
  const res = await waitForVerifyStable(probe, predicates, { timeoutMs: 5000, stableSamples: 2, pollMs: 1, sleep: async () => {} })
  assert.equal(res.met, true)
  assert.equal(res.polls, 4)
})

test('انتظار الثبات: المهلة تُرجع الفشل الأخير بدل تعليق', async () => {
  const predicates = validateVerifyPredicates([{ window: { title_equals: 'Never' } }]).predicates
  const probe = async () => ({ windowTitle: 'Other', elements: new Map() })
  const res = await waitForVerifyStable(probe, predicates, { timeoutMs: 25, stableSamples: 1, pollMs: 5 })
  assert.equal(res.met, false)
  assert.ok(res.polls >= 2)
  assert.ok(res.failures[0].includes('Never'))
})

test('حارس إعادة التشغيل: النداء نفسه مرة واحدة فقط بسقف إخلاء', () => {
  const guard = new RequestReplayGuard(2)
  assert.equal(guard.checkAndMark('call_1'), false)
  assert.equal(guard.checkAndMark('call_1'), true)
  assert.equal(guard.checkAndMark('call_2'), false)
  assert.equal(guard.checkAndMark('call_3'), false)
  assert.equal(guard.seen('call_1'), false)
  assert.equal(guard.checkAndMark('call_1'), false)
  assert.equal(guard.checkAndMark(undefined), false)
  assert.equal(guard.checkAndMark(''), false)
})

test('مقدار التمرير يُرفض خارج النطاق بدل قصّه صمتاً', () => {
  assert.equal(validateScrollAmount(50).ok, true)
  assert.equal(validateScrollAmount(101).ok, false)
  assert.equal(validateScrollAmount(-1).ok, false)
  assert.equal(validateScrollAmount(2.5).ok, false)
  assert.equal(validateScrollAmount('3').ok, false)
})

test('مدخلات غير صالحة في خطوة لاحقة لا تبدأ جلسة ولا ترسل أي خطوة', async () => {
  await import('../helpers/electronHooks.mjs')
  const { computerTools } = await import('../../src/main/tools/computer.ts')
  const computer = computerTools.find(t => t.name === 'computer')
  for (const step of [
    { action: 'left_click', coordinate: [12] },
    { action: 'type', text: 'A', element_index: 2, coordinate: [1, 1] },
    { action: 'batch', steps: [{ action: 'wait' }] },
    { action: 'invalid' },
    { action: 'verify_state', expect: [] },
    { action: 'key', key: 'ctrl+unknown_key' }
  ]) {
    const result = await computer.run({ action: 'batch', steps: [{ action: 'type', text: 'A' }, step] }, null)
    assert.equal(result.isError, true)
    assert.match(result.content, /steps\[1\].*actionSent=false/)
  }
})

test('طابور سطح المكتب يحمي الطلبات المتداخلة من التوازي وإعادة الإرسال', async t => {
  await import('../helpers/electronHooks.mjs')
  const { desktopController: c } = await import('../../src/main/desktop/controller.ts')
  const order = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  t.mock.method(c, 'runComputerAction', async ({ action }) => {
    order.push(action)
    await gate
    return { summary: action, shot: {} }
  })
  const call = id => c.executeComputerAction({ action: id }, undefined, true, { requestId: id })
  const first = call('a')
  await new Promise(resolve => setImmediate(resolve))
  const second = call('b')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, ['a'])
  release()
  await Promise.all([first, second])
  assert.deepEqual(order, ['a', 'b'])
  await assert.rejects(call('b'), /action_sent=false/)
})

test('خطوات التحكم السريع تحافظ على هدف العنصر والعدد وتتوقف عند تعذر التحقق', async t => {
  await import('../helpers/electronHooks.mjs')
  const { desktopController: c, desktopFailure } = await import('../../src/main/desktop/controller.ts')
  const { win32Worker, uiWorker } = await import('../../src/main/desktop/win32Worker.ts')
  const calls = []
  const shot = { activeTitle: 'test', width: 200, height: 200, cursorX: 0, cursorY: 0 }
  t.mock.method(c, 'broadcast', () => {})
  t.mock.method(c, 'screenshot', async () => shot)
  t.mock.method(c, 'foregroundTitle', async () => 'test')
  t.mock.method(c, 'resolveElementForInput', async () => ({ hwnd: 123, pid: 1, role: 'Button', name: 'Test', logCx: 15, logCy: 25, physCx: 15, physCy: 25, actions: ['AXPress'] }))
  t.mock.method(win32Worker, 'call', async (cmd) => {
    calls.push(cmd)
    return { placed: true }
  })
  t.mock.method(uiWorker, 'call', async (cmd) => {
    calls.push(cmd)
    if (cmd === 'patternCall') return { result: { result: 'invoked' } }
    return { state: { status: 'timeout' } }
  })
  const batch = steps => c.executeComputerAction({ action: 'batch', steps, fast: true })
  const repeat = { action: 'repeat_click', coordinate: [30, 40], repeat: 3, repeat_gap_ms: 0 }
  const result = await batch([{ action: 'left_click', element_index: 1 }, repeat])
  assert.equal(desktopFailure(result.summary), false, result.summary)
  assert.deepEqual(calls, ['patternCall', 'click', 'click', 'click'])
  calls.length = 0
  const failed = await batch([{ action: 'wait_for', target: 'missing', condition: 'gone', timeout_ms: 250 }, repeat])
  assert.equal(desktopFailure(failed.summary), true)
  assert.deepEqual(calls, ['elementState'])
  uiWorker.call.mock.mockImplementation(async () => ({ state: { found: true, matches: 2 } }))
  await assert.rejects(c.findUiTarget('duplicate'), /AMBIGUOUS_ELEMENT/)
})

test('يبدأ صوت التحكم قبل مغادرة النافذة واللقطة الأولى تتبع التصغير', async t => {
  await import('../helpers/electronHooks.mjs')
  const { computerTools } = await import('../../src/main/tools/computer.ts')
  const { desktopController: c } = await import('../../src/main/desktop/controller.ts')
  const order = []
  t.mock.method(c, 'startSession', () => null)
  t.mock.method(c, 'engage', async () => {
    await Promise.resolve()
    order.push('playing')
    return true
  })
  t.mock.method(c, 'minimizeStudio', () => order.push('minimize'))
  t.mock.method(c, 'executeComputerAction', async () => {
    order.push('screenshot')
    return { shot: { data: 'image', mediaType: 'image/jpeg' }, summary: '' }
  })
  const result = await computerTools.find(t => t.name === 'computer').run({ action: 'screenshot' }, { sessionId: 'voice-order' })
  assert.equal(result.images.length, 1)
  assert.deepEqual(order, ['playing', 'minimize', 'screenshot'])
})

test('التركيز يتحقق من النافذة التي طابقها عامل ويندوز حتى لو كان عنوانها محلياً أو مستضافة', async t => {
  await import('../helpers/electronHooks.mjs')
  const { desktopController: c } = await import('../../src/main/desktop/controller.ts')
  const { win32Worker } = await import('../../src/main/desktop/win32Worker.ts')
  t.mock.method(c, 'broadcast', () => {})
  t.mock.method(win32Worker, 'call', async (cmd, payload) => {
    assert.equal(cmd, 'focusWindow')
    assert.equal(payload.query, 'mspaint.exe')
    assert.equal(payload.exactProcess, true)
    return { found: true, focused: true, activeTitle: 'بدون عنوان - الرسام', activeProc: 'ApplicationFrameHost' }
  })
  const result = await c.openApp('paint', [], false, false)
  assert.equal(result.focus.ok, true)
  assert.equal(result.focus.activeTitle, 'بدون عنوان - الرسام')
  assert.equal(win32Worker.call.mock.callCount(), 1)
})

test('فحص UIA للنافذة المعروفة يجري مرة واحدة ويميّز القائمة الفارغة من المهلة', async t => {
  await import('../helpers/electronHooks.mjs')
  const { desktopController: c, desktopFailure } = await import('../../src/main/desktop/controller.ts')
  const { uiWorker } = await import('../../src/main/desktop/win32Worker.ts')
  t.mock.method(c, 'broadcast', () => {})
  t.mock.method(c, 'windowContext', async () => ({ hwnd: 123, pid: 1, title: 'Canvas', focused: true, x: 0, y: 0, width: 200, height: 200 }))
  t.mock.method(c, 'screenshot', async () => ({ width: 200, height: 200 }))
  let stalled = false
  t.mock.method(uiWorker, 'call', async (cmd, payload) => {
    assert.equal(cmd, 'captureTree')
    assert.equal(payload.hwnd, 123)
    assert.equal(payload.timeoutMs, 3000)
    if (stalled) throw new Error('UIA tree timeout')
    return { elements: [] }
  })
  const inspect = () => c.executeComputerAction({ action: 'inspect_ui' })
  const empty = await inspect()
  assert.match(empty.summary, /elements=0/)
  assert.equal(desktopFailure(empty.summary), false)
  stalled = true
  const timeout = await inspect()
  assert.match(timeout.summary, /UIA_TIMEOUT/)
  assert.equal(desktopFailure(timeout.summary), true)
  assert.equal(uiWorker.call.mock.callCount(), 2)
})

test('تكرار التكبير يعيد الصورة فقط إذا تغيّرت بكسلات المنطقة', async t => {
  await import('../helpers/electronHooks.mjs')
  const { desktopController: c } = await import('../../src/main/desktop/controller.ts')
  let value = 40
  let encodes = 0
  const image = {
    getSize: () => ({ width: 200, height: 200 }),
    crop: ({ width, height }) => ({
      toBitmap: () => Buffer.alloc(width * height * 4, value),
      resize: () => ({
        toJPEG: () => {
          encodes++
          return Buffer.from([value])
        }
      })
    })
  }
  t.mock.method(c, 'broadcast', () => {})
  t.mock.method(c, 'captureZoomFrame', async () => image)
  const zoom = region => c.executeComputerAction({ action: 'zoom', region })
  assert.equal((await zoom([0, 0, 90, 90])).shot.unchanged, false)
  assert.equal((await zoom([0, 0, 90, 90])).shot.unchanged, true)
  value++
  assert.equal((await zoom([0, 0, 90, 90])).shot.unchanged, false)
  assert.equal((await zoom([5, 0, 95, 90])).shot.unchanged, false)
  assert.equal(encodes, 3)
})
