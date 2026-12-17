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
