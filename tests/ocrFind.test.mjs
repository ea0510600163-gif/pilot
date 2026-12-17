import { test } from 'node:test'
import assert from 'node:assert/strict'

const live = process.platform === 'win32'

test('ocrFind: عامل ويندوز الحقيقي يقرأ نص الشاشة ويعيد مربعات فيزيائية', { skip: !live }, async () => {
  const { Win32Worker } = await import('../src/main/desktop/win32Worker.ts')
  const worker = new Win32Worker()
  try {
    const res = await worker.call('ocrFind', { x1: 0, y1: 0, x2: 1200, y2: 700, query: 'qqzzqq' }, 60000)
    assert.equal(res.matches.length, 0)
    assert.equal(typeof res.lang, 'string')
    assert.ok(Array.isArray(res.lines))
    for (const l of res.lines) {
      assert.equal(typeof l.text, 'string')
      assert.ok(l.x2 >= l.x1 && l.y2 >= l.y1)
    }
    const word = res.lines.flatMap((l) => l.text.split(/\s+/)).find((w) => /^[A-Za-z]{4,}$/.test(w))
    if (word) {
      const hit = await worker.call('ocrFind', { x1: 0, y1: 0, x2: 1200, y2: 700, query: word }, 60000)
      assert.ok(hit.matches.length >= 1, `يجد «${word}» الذي قرأه للتو`)
      assert.ok(hit.matches.some((m) => m.text.toLowerCase().includes(word.toLowerCase())))
    }
  } finally {
    worker.destroy()
  }
})
