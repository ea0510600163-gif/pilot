import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('محلل Md يعالج الرابط داخل الغامق تكرارياً ولا يبتلعه خاماً', () => {
  const md = read('src/renderer/lib/md.tsx')
  assert.match(md, /inline\(t\.slice\(2, -2\)/)
  assert.match(md, /repairJoined/)
  assert.match(md, /https\?:\(\?\:/)
  assert.doesNotMatch(md, /rtl\?: boolean/)
})

test('مواضع Md بلا فرض rtl قسري', () => {
  const items = read('src/renderer/components/chat/items.tsx')
  assert.doesNotMatch(items, /<Md[^>]*rtl=/)
})

test('زر العودة لآخر رسالة مقاس من ارتفاع الكاتب لا رقم ثابت', () => {
  const chat = read('src/renderer/components/Chat.tsx')
  assert.match(chat, /ResizeObserver\(\(\) => setComposerH\(el\.offsetHeight\)\)/)
  assert.match(chat, /style=\{\{ bottom: composerH \+ 10 \}\}/)
  const css = read('src/renderer/styles.css')
  assert.doesNotMatch(css, /\.back-to-latest \{ position: absolute; bottom: 180px/)
  assert.match(css, /\.prose-nt a \{[^}]*unicode-bidi: isolate/)
})

test('النموذج يولّد عنوان المحادثة عند أول رسالة', () => {
  const loop = read('src/main/agent/loop.ts')
  assert.match(loop, /generateTitle\(s, active, opts\.userText, signal\)/)
  assert.match(loop, /s\.title === derivedTitle/)
  assert.match(loop, /titlePromise/)
})

test('تبديل محادثات البناء حر أثناء العمل وحارس تحكم السطح واحد', () => {
  const store = read('src/renderer/lib/store.ts')
  assert.doesNotMatch(store, /Stop the running task first, then switch session/)
  assert.match(store, /agentBusy\(\)/)
  const loop = read('src/main/agent/loop.ts')
  assert.match(loop, /anyOtherAgentRunning\(s\.id\)/)
})
