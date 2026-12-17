import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeWindowLabel, closestUiNames } from '../../src/main/desktop/uiNames.ts'
import { profileBitmap } from '../../src/main/tools/imageMeta.ts'
import { DEFAULT_SKILL_FILES } from '../../src/main/agent/skills.ts'

test('أقرب الأسماء: تطبيع عربي للتشكيل وأل والتاء المربوطة', () => {
  const names = ['فُرَش', 'مستطيل', 'شكل بيضاوي', 'تعبئة بالألوان', 'مستطيل مستدير الزوايا']
  assert.equal(closestUiNames('مستطيل', names, 2)[0], 'مستطيل')
  assert.deepEqual(closestUiNames('تعبئه', names, 1), ['تعبئة بالألوان'])
  assert.deepEqual(closestUiNames('', names, 3), [])
  assert.deepEqual(closestUiNames('zzzz', names, 3), [])
})

test('تسمية النافذة النشطة: النافذة المنبثقة بلا عنوان ليست سطح المكتب', () => {
  assert.equal(activeWindowLabel('الرسام', 'mspaint'), 'الرسام')
  assert.match(activeWindowLabel('', 'mspaint'), /منبثقة.*mspaint/)
  assert.equal(activeWindowLabel('', ''), 'سطح المكتب')
})

test('ملف تعريف الصورة: خلفية موحدة مقابل صورة بألوان', () => {
  const w = 20
  const h = 20
  const blank = Buffer.alloc(w * h * 4, 255)
  const pb = profileBitmap(blank, w, h)
  assert.equal(pb.mainColors, 1)
  assert.equal(pb.nonDominantShare, 0)
  const painted = Buffer.from(blank)
  for (let y = 0; y < 10; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; painted[o] = 200; painted[o + 1] = 40; painted[o + 2] = 40 }
  const pp = profileBitmap(painted, w, h)
  assert.equal(pp.mainColors, 2)
  assert.ok(Math.abs(pp.nonDominantShare - 0.5) < 0.01)
  assert.equal(profileBitmap(Buffer.alloc(4), 20, 20), null)
})

test('مهارة الرسام مزروعة بصيغة العنوان والوصف', () => {
  const t = DEFAULT_SKILL_FILES['paint-drawing']
  assert.ok(t.startsWith('# Paint Drawing'))
  assert.match(t, /\n> .+/)
})
