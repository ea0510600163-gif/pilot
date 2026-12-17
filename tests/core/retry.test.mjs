import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withRetry } from '../../src/main/providers/retry.ts'
import { retryDelayMs, isHopelessWait } from '../../src/main/providers/retryPolicy.ts'
import { LlmError } from '../../src/main/providers/types.ts'

const signal = () => new AbortController().signal

test('يعيد المحاولة عند فشل عابر قبل أي مخرجات ملتزمة', async () => {
  let calls = 0
  const result = await withRetry(
    async () => {
      calls++
      if (calls < 3) throw new LlmError('overloaded', 529, true)
      return 'ok'
    },
    { signal: signal(), onRetry: () => {}, maxAttempts: 5 }
  )
  assert.equal(result, 'ok')
  assert.equal(calls, 3)
})

test('لا يعيد أبداً بعد التزام مخرجات مرئية', async () => {
  let calls = 0
  let committed = false
  await assert.rejects(
    withRetry(
      async () => {
        calls++
        committed = true
        throw new LlmError('stream broke', 500, true)
      },
      { signal: signal(), onRetry: () => {}, maxAttempts: 5, committed: () => committed }
    ),
    /stream broke/
  )
  assert.equal(calls, 1)
})

test('أخطاء غير قابلة لإعادة لا تُعاد', async () => {
  let calls = 0
  await assert.rejects(
    withRetry(
      async () => {
        calls++
        throw new LlmError('bad request', 400, false)
      },
      { signal: signal(), onRetry: () => {}, maxAttempts: 5 }
    ),
    /bad request/
  )
  assert.equal(calls, 1)
})

test('تأخير إعادة يحترم Retry-After ويُسقف عند 120 ثانية', () => {
  assert.equal(retryDelayMs(1, undefined, () => 1), 2000)
  assert.equal(retryDelayMs(1, 5000, () => 1), 5000)
  assert.equal(retryDelayMs(1, 999_999, () => 1), 120_000)
  assert.equal(isHopelessWait(999_999), true)
  assert.equal(isHopelessWait(60_000), false)
})
