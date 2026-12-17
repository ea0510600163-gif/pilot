import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCompacted } from '../../src/main/agent/context.ts'

function buildMessages() {
  const msgs = [
    { role: 'user', origin: 'human', content: [{ type: 'text', text: 'عدّل src/main/index.ts و src/main/agent/loop.ts' }] }
  ]
  for (let i = 0; i < 13; i++) {
    msgs.push({ role: 'assistant', content: [{ type: 'text', text: `step ${i}` }] })
    msgs.push({ role: 'user', origin: 'tool', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `result ${i}` }] })
  }
  const signed = {
    role: 'assistant',
    content: [
      { type: 'thinking', text: 'signed reasoning kept', signature: 'sig-abc' },
      { type: 'text', text: 'latest answer' }
    ]
  }
  msgs.push(signed)
  return { msgs, signed }
}

test('الضغط يلغي توقيع التفكير في الجزء الحديث ويحفظ نصه', async () => {
  const { msgs, signed } = buildMessages()
  const summary = 'ملخص طويل بما يكفي ' + 'x'.repeat(320) + ' src/main/index.ts'
  const out = await buildCompacted(msgs, async () => summary, 10)
  assert.ok(out)
  assert.equal(out[0].origin, 'compaction')
  const recentThinking = out.flatMap((m) => m.content).find((b) => b.type === 'thinking')
  assert.ok(recentThinking)
  assert.equal(recentThinking.text, 'signed reasoning kept')
  assert.equal(recentThinking.signature, undefined)
  assert.equal(signed.content[0].signature, 'sig-abc')
})

test('الضغط يرفض ملخصاً فارغاً ويبقي الرسائل كما هي', async () => {
  const { msgs } = buildMessages()
  const out = await buildCompacted(msgs, async () => '(ملخص فارغ)', 10)
  assert.equal(out, null)
})
