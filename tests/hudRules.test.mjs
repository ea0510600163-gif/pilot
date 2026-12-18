import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hudShouldShow, studioPetArea, studioPetAnchor, studioPetPosition, hudLayout } from '../src/main/desktop/hudRules.ts'

test('hudShouldShow: يظهر إطار الحواف أثناء التحكم الفعلي بسطح المكتب', () => {
  assert.equal(hudShouldShow(true, 0, 1000), true)
})

test('hudShouldShow: لا يظهر عند إغلاق الاستوديو أو تصغيره بلا تحكم', () => {
  assert.equal(hudShouldShow(false, 0, 1000), false)
})

test('hudShouldShow: يبقى لحظة الإنجاز ثم يختفي', () => {
  assert.equal(hudShouldShow(false, 3000, 1000), true)
  assert.equal(hudShouldShow(false, 3000, 3000), false)
})

test('يتبع الروبوت نافذة بايلوت ويحفظ موضع السحب عند تغيير الحجم والشاشة', () => {
  for (const bounds of [{ x: -1300, y: 80, width: 1120, height: 810 }, { x: 210, y: -50, width: 910, height: 600 }]) {
    const work = studioPetArea(bounds)
    for (const anchor of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: .5, y: .25 }]) {
      const point = studioPetPosition(work, anchor)
      assert.deepEqual(studioPetAnchor(work, point), anchor)
      const box = hudLayout(work, point, 72).bounds
      assert.ok(box.x >= bounds.x && box.y > bounds.y)
      assert.ok(box.x + box.width <= bounds.x + bounds.width && box.y + box.height <= bounds.y + bounds.height)
    }
    assert.deepEqual(studioPetAnchor(work, { x: bounds.x - 20, y: bounds.y + bounds.height + 20 }), { x: 0, y: 1 })
  }
})
