import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { voices, validateVoice, voiceCost } from '../supabase/functions/_shared/voices.ts'
import { askAnswerPayload } from '../src/shared/ask.ts'
await import('./helpers/electronHooks.mjs')
registerHooks({
  resolve(name, ctx, next) {
    if (name === '../account' && ctx.parentURL.endsWith('/tools/voice.ts'))
      return {
        shortCircuit: true,
        url:
          'data:text/javascript,' +
          encodeURIComponent(
            'export const accountMadarHeaders=async()=>({authorization:"Bearer test"});export function scheduleAccountWalletRefresh(){}'
          )
      }
    return next(name, ctx)
  }
})
const { voiceTools } = await import('../src/main/tools/voice.ts')
const run = async (name, input, ctx) => JSON.parse((await voiceTools.find((t) => t.name === name).run(input, ctx)).content)
test('Voice catalog filters by narration language and preserves sample IDs and direction', async () => {
  for (const language of ['ar', 'en']) {
    const list = await run('voice_list', { language })
    assert.ok(list.length >= 3)
    assert.ok(list.every((v) => v.language === language))
    let count = 0
    const reply = await run(
      'voice_select',
      { guided: true, language },
      {
        settings: () => ({ language: 'ar' }),
        ask: async ({ questions: [q] }) => {
          count++
          if (count === 2)
            assert.deepEqual(
              q.options.map((o) => o.voiceId),
              list.map((v) => v.id)
            )
          return askAnswerPayload([{ id: q.id, choices: [q.options[0].label], note: 'دافئ' }])
        }
      }
    )
    assert.equal(count, 2)
    assert.equal(reply.voice, list[0].id)
    assert.equal(reply.direction, 'دافئ')
  }
  const skip = await run(
    'voice_select',
    { guided: true },
    { settings: () => ({ language: 'en' }), ask: async ({ questions: [q] }) => q.options.at(-1).label }
  )
  assert.equal(skip.route, 'none')
  assert.equal(skip.voice, null)
})
test('Voice pricing uses whole provider units and rounds only to wallet precision', () => {
  assert.deepEqual(voiceCost(58, 200000, 892000), { milli: 16256, usd: 0.0116, reserve: 17 })
  assert.deepEqual(voiceCost(145, 200000, 892000), { milli: 40640, usd: 0.029, reserve: 41 })
  assert.equal(voiceCost(1, 1, 3000000).milli, 1)
  for (const n of [0, -1, NaN, Infinity, 0.5]) assert.throws(() => voiceCost(n, 10, 10))
  for (const patch of [{ voice: 'other' }, { text: ' ' }, { text: 'a'.repeat(2501) }, { speed: 2 }, { take: '../bad' }])
    assert.throws(() => validateVoice({ voice: voices[0].id, text: 'test', ...patch }))
})
test('Pilot MCP tools quote, save and recall a take without exposing audio to the model', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-voice-'))
  const ctx = { project: () => ({ dir }), cwd: () => dir }
  const input = { voice: voices[0].id, text: 'صوت', take: 'second' }
  const quote = 'b'.repeat(64),
    id = 'a'.repeat(64)
  let saved = false
  t.mock.method(globalThis, 'fetch', async (url, { headers, body }) => {
    assert.equal(headers.authorization, 'Bearer test')
    const rpc = JSON.parse(body)
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
    let result = {}
    if (rpc.method === 'tools/call') {
      const data =
        rpc.params.name === 'voice_quote'
          ? { quote, credits: 0.33 }
          : {
              voice: input.voice,
              id,
              mode: 'calibration',
              duration: 2.1,
              audio: Buffer.alloc(1024).toString('base64'),
              charged: 0,
              units: saved ? 0 : 4,
              credits: saved ? 0 : 0.33,
              cached: saved
            }
      if (data.id) {
        assert.equal(rpc.params.arguments.quote, quote)
        saved = true
      }
      result = { content: [{ type: 'text', text: JSON.stringify(data) }] }
    }
    return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
  })
  const price = await run('voice_quote', input, ctx)
  const clip = await run('voice_generate', { ...input, quote: price.quote }, ctx)
  assert.equal(clip.audio, undefined)
  assert.equal(clip.units, 4)
  assert.equal(clip.charged, 0)
  assert.equal(readFileSync(join(dir, clip.src)).length, 1024)
  assert.equal((await run('voice_regenerate', { ...input, quote }, ctx)).cached, true)
  assert.deepEqual(await run('voice_library', {}, ctx), [clip])
})

test('Every voice and both tour languages ship with local MP3 recordings', () => {
  const files = [...voices.map((v) => 'voice-samples/' + v.id), 'tour/ar/voice', 'tour/en/voice']
  for (const path of files) {
    const data = readFileSync(new URL('../src/renderer/assets/' + path + '.mp3', import.meta.url))
    assert.ok(data.length > 10000, path)
    assert.ok(data.toString('ascii', 0, 3) === 'ID3' || data[0] === 255, path)
  }
})
