import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hudShouldShow } from '../src/main/desktop/hudRules.ts'

test('hudShouldShow: يظهر الروبوت فقط أثناء التحكم الفعلي بسطح المكتب', () => {
  assert.equal(hudShouldShow(true, 0, 1000), true)
})

test('hudShouldShow: لا يظهر عند إغلاق الاستوديو أو تصغيره بلا تحكم', () => {
  assert.equal(hudShouldShow(false, 0, 1000), false)
})

test('hudShouldShow: يبقى لحظة الإنجاز ثم يختفي', () => {
  assert.equal(hudShouldShow(false, 3000, 1000), true)
  assert.equal(hudShouldShow(false, 3000, 3000), false)
})
