import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ROBOT_POSES } from '../src/shared/types.ts'
import { HudConversation } from '../src/main/desktop/hudConversation.ts'
import { flightPoint, entryPoint, hudLayout, hudTipOffset, hudTrackingPose, actionUsesSystemCursor, virtualGlideMs, resolveContact, PET_HEIGHT } from '../src/main/desktop/hudRules.ts'

test('كل وضعية يختارها النموذج لها صورة PNG شفافة', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8')
  const images = new Set()
  for (const name of ROBOT_POSES) {
    const data = readFileSync(new URL('../src/renderer/assets/robot/' + name + '.png', import.meta.url))
    assert.equal(data.toString('ascii', 1, 4), 'PNG')
    assert.equal(data[25], 6)
    assert.ok(data.readUInt32BE(16) >= 1024, name)
    assert.equal(data.readUInt32BE(20), data.readUInt32BE(16), name)
    images.add(createHash('sha256').update(data).digest('hex'))
    assert.ok(css.includes(`[data-pose='${name}'] .pet-sprite { animation: pet-${name} `), name)
    assert.ok(css.includes(`@keyframes pet-${name} {`), name)
  }
  assert.equal(images.size, ROBOT_POSES.length)
})

test('فتح الترس أو تمديد الرد يحفظ مكان الجسم عبر حواف الشاشة', () => {
  const work = { x: -400, y: 34, width: 1200, height: 820 }
  for (const x of [-400, 175, 795]) for (const y of [34, 285, 644, 850]) {
    const point = { x, y }
    const anchor = ({ bounds, centerX, panelBelow }) => [bounds.x + centerX, bounds.y + (panelBelow ? 0 : bounds.height - PET_HEIGHT)]
    const folded = hudLayout(work, point, 0)
    for (const height of [34, 76, 220]) {
      const open = hudLayout(work, point, height)
      assert.deepEqual(anchor(open), anchor(folded))
      assert.ok(open.bounds.x >= work.x && open.bounds.y >= work.y)
      assert.ok(open.bounds.x + open.bounds.width <= work.x + work.width)
      assert.ok(open.bounds.y + open.bounds.height <= work.y + work.height)
    }
  }
})

test('رأس القلم واليد عند نقطة النقر مع انعكاس الاتجاه اليساري', () => {
  assert.deepEqual(hudTipOffset('pen', false), { x: -52, y: 54 })
  assert.deepEqual(hudTipOffset('pen', true), { x: 52, y: 54 })
  assert.deepEqual(hudTipOffset('pointer', false), { x: -53, y: -36 })
  assert.deepEqual(hudTipOffset('pointer', true), { x: 53, y: -36 })
  assert.deepEqual(hudTipOffset('hero', false), { x: 24, y: 22 })
  assert.equal(hudTrackingPose('left_click_drag', ''), 'pen')
  assert.equal(hudTrackingPose('left_click', 'pen'), 'pen')
  assert.equal(hudTrackingPose('left_click', ''), 'pointer')
  assert.equal(hudTrackingPose('invoke_element', ''), 'pointer')
  assert.equal(hudTrackingPose('set_value', ''), 'pointer')
  assert.equal(hudTrackingPose('set_value', 'keyboard'), 'keyboard')
  assert.equal(hudTrackingPose('left_click', 'keyboard'), 'keyboard')
  assert.equal(hudTrackingPose('type', ''), '')
})

test('تصنيف مؤشر النظام يشمل الفعل الفيزيائي بلا إحداثيات ويستثني المباشر وmouse_move الافتراضي', () => {
  for (const kind of ['left_click', 'click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'repeat_click', 'click_sequence', 'left_click_drag', 'drag', 'left_mouse_down', 'left_mouse_up', 'scroll']) {
    assert.equal(actionUsesSystemCursor(kind, false), true, kind)
    assert.equal(actionUsesSystemCursor(kind, true), true, kind)
  }
  assert.equal(actionUsesSystemCursor('type', true), true)
  assert.equal(actionUsesSystemCursor('type', false), false)
  assert.equal(actionUsesSystemCursor('mouse_move', true), false)
  assert.equal(actionUsesSystemCursor('mouse_move', false), false)
  assert.equal(actionUsesSystemCursor('move_sequence', true), false)
  for (const kind of ['invoke_element', 'set_value', 'wait_for', 'key', 'hold_key', 'screenshot', 'cursor_position']) {
    assert.equal(actionUsesSystemCursor(kind, true), false, kind)
  }
})

test('جهة التلامس تُحفظ للمقطع وتتجه للداخل عند الحواف', () => {
  const work = { x: 0, y: 0, width: 1366, height: 738 }
  const rightward = resolveContact({ x: 900, y: 300 }, { x: 400, y: 300 }, 'pointer', work)
  assert.equal(rightward.flipped, true)
  assert.deepEqual(rightward.center, { x: 847, y: 336 })
  const leftward = resolveContact({ x: 500, y: 300 }, { x: 900, y: 300 }, 'pointer', work)
  assert.equal(leftward.flipped, false)
  assert.deepEqual(leftward.center, { x: 553, y: 336 })
  const nearLeft = resolveContact({ x: 20, y: 300 }, { x: 10, y: 320 }, 'pointer', work)
  assert.equal(nearLeft.flipped, false)
  assert.equal(nearLeft.center.x, 73)
  const nearRight = resolveContact({ x: 1346, y: 300 }, { x: 1360, y: 320 }, 'pointer', work)
  assert.equal(nearRight.flipped, true)
  assert.equal(nearRight.center.x, 1293)
  for (const pose of ['pointer', 'pen']) {
    const tip = { x: 640, y: 360 }
    for (const from of [{ x: 100, y: 360 }, { x: 1200, y: 360 }, { x: 640, y: 100 }]) {
      const r = resolveContact(tip, from, pose, work)
      assert.deepEqual({ x: r.center.x + r.offset.x, y: r.center.y + r.offset.y }, tip)
    }
  }
})

test('مسارات بايلوت تنتهي عند الهدف نفسه من الجهتين دون تجاوز', () => {
  const start = { x: 20, y: 50 }
  const end = { x: 320, y: 50 }
  for (const arc of [-1, 0, 1]) {
    assert.deepEqual(flightPoint(start, end, 0, arc), start)
    assert.deepEqual(flightPoint(start, end, 1.2, arc), end)
    assert.equal(Math.sign(flightPoint(start, end, .5, arc).y - 50), arc)
  }
})

test('مدة الانزلاق الافتراضي تتناسب مع المسافة وتقف عند حد أعلى', () => {
  assert.ok(virtualGlideMs(0, 0, 0, 0) >= 60)
  const near = virtualGlideMs(0, 0, 100, 100)
  const far = virtualGlideMs(0, 0, 900, 600)
  assert.ok(near < far)
  assert.ok(far <= 200)
  assert.ok(virtualGlideMs(0, 0, 5000, 5000) <= 200)
})

test('نقطة اللمس تبقى مرجع التموضع في الاتجاهين: العكس ينفي الإزاحة الأفقية فقط', () => {
  for (const pose of ['pen', 'pointer']) {
    const normal = hudTipOffset(pose, false)
    const flipped = hudTipOffset(pose, true)
    assert.equal(flipped.x, -normal.x)
    assert.equal(flipped.y, normal.y)
  }
})

test('الوصول لحواف الشاشة أثناء التتبع يبقي النافذة داخل مساحة العمل', () => {
  const work = { x: 0, y: 0, width: 1366, height: 738 }
  for (const point of [{ x: 1366, y: 300 }, { x: 0, y: 300 }, { x: 1366, y: 738 }]) {
    const { bounds, centerX } = hudLayout(work, point, 0, true)
    assert.ok(bounds.x >= work.x && bounds.y >= work.y)
    assert.ok(bounds.x + bounds.width <= work.x + work.width)
    assert.ok(bounds.y + bounds.height <= work.y + work.height)
    assert.ok(centerX >= 0 && centerX <= bounds.width)
  }
})

test('دخول الروبوت يمر بمنتصف الشاشة ويعود إلى مكان المستخدم', () => {
  const work = { x: 0, y: 20, width: 1440, height: 900 }
  const home = { x: 170, y: 650 }
  assert.ok(entryPoint(work, home, 0).x > work.width)
  assert.equal(entryPoint(work, home, 0.6).x, work.width / 2)
  const end = entryPoint(work, home, 1)
  assert.ok(Math.hypot(end.x - home.x, end.y - home.y) < 0.01)
})

test('يبقى السؤال موجهاً للجلسة المالكة حتى الرد ويحفظ النص الكامل عند الانتهاء', () => {
  const chat = new HudConversation()
  const add = e => chat.apply({ sessionId: 'a', ...e }, 'a', () => true)
  add({ t: 'text_reset' })
  add({ t: 'text_delta', text: 'أفتح ' })
  add({ t: 'text_delta', text: 'الرسام' })
  assert.equal(chat.message, 'أفتح الرسام')
  add({ t: 'ask', askId: 'q1', question: 'أي لون؟' })
  add({ t: 'status', phase: 'waiting' })
  add({ t: 'ask', askId: 'q2', question: 'أي حجم؟' })
  assert.equal(add({ t: 'run_end', sessionId: 'b', reason: 'done' }), false)
  assert.deepEqual(chat.ask, ['q1', 'أي لون؟'])
  add({ t: 'ask_answered', askId: 'q1', value: 'أزرق' })
  assert.deepEqual(chat.ask, ['q2', 'أي حجم؟'])
  const final = 'أنجزت الرسم. '.repeat(90)
  add({ t: 'assistant_done', text: final })
  add({ t: 'run_end', reason: 'done' })
  assert.equal(chat.status, 'done')
  assert.equal(chat.message, final)
  assert.equal(chat.ask, undefined)
  const turn = chat.turn
  add({ t: 'text_reset' })
  assert.ok(chat.turn > turn)
  assert.equal(chat.message, '')
})

test('جهة اليد المنعكسة تصل للعرض وCleanup التلامس لا يعتمد على CSS وحده', () => {
  const hud = readFileSync(new URL('../src/main/desktop/floatingHud.ts', import.meta.url), 'utf8')
  assert.match(hud, /contactFlipped/)
  assert.match(hud, /face: reach/)
  assert.match(hud, /pendingTouch/)
  assert.match(hud, /chat\.status === 'acting'/)
  const overlay = readFileSync(new URL('../src/renderer/components/computer/HudOverlay.tsx', import.meta.url), 'utf8')
  assert.match(overlay, /motion\.face/)
  assert.match(overlay, /setTimeout\(\(\) => setTouch\(null\), 550\)/)
  const controller = readFileSync(new URL('../src/main/desktop/controller.ts', import.meta.url), 'utf8')
  assert.match(controller, /inputEpoch/)
  assert.match(controller, /'dragPath'/)
  assert.doesNotMatch(controller, /dragSegments/)
  assert.match(controller, /actionUsesSystemCursor\(kind, !!target\)/)
  assert.doesNotMatch(controller, /win32Worker\.call<any>\('drag'/)
  assert.doesNotMatch(controller, /'keyboard'\), \{\n        method,\n        usesSystemCursor: false,\n        verified: directVerified/)
})

test('clear() يمسح النص والسؤال والحالة عند حذف الشات', () => {
  const chat = new HudConversation()
  const add = e => chat.apply({ sessionId: 'a', ...e }, 'a', () => true)
  add({ t: 'text_reset' })
  add({ t: 'text_delta', text: 'نص قديم باقٍ' })
  add({ t: 'ask', askId: 'q1', question: 'سؤال؟' })
  const turn = chat.turn
  chat.clear()
  assert.equal(chat.sessionId, '')
  assert.equal(chat.message, '')
  assert.equal(chat.activity, '')
  assert.equal(chat.tool, '')
  assert.equal(chat.ask, undefined)
  assert.equal(chat.status, 'idle')
  assert.equal(chat.isRunning, false)
  assert.ok(chat.turn > turn)
})

test('لا تبقى رسالة جلسة منتهية عالقة إذا ضاع حدث نهايتها', () => {
  const chat = new HudConversation()
  chat.apply({ sessionId: 'old', t: 'text_reset' }, null, () => true)
  chat.apply({ sessionId: 'old', t: 'text_delta', text: 'فتحت المفكرة' }, null, () => true)
  assert.equal(chat.apply({ sessionId: 'new', t: 'text_reset' }, null, () => true), false)
  assert.equal(chat.apply({ sessionId: 'new', t: 'text_reset' }, null, () => false), true)
  chat.apply({ sessionId: 'new', t: 'text_delta', text: 'أفتح Excel' }, null, () => false)
  assert.equal(chat.sessionId, 'new')
  assert.equal(chat.message, 'أفتح Excel')
})

test('نافذة الروبوت لا تعيد توجيه الماوس إلا والمؤشر فوقها ويتيح سحبه في الاستوديو أثناء العمل', () => {
  const hud = readFileSync(new URL('../src/main/desktop/floatingHud.ts', import.meta.url), 'utf8')
  assert.equal((hud.match(/forward: true/g) || []).length, 1)
  assert.match(hud, /const forward = ignore && this\.cursorNear && this\.animKind !== 'track' && \(this\.docked \|\| this\.chat\.status !== 'acting'\)/)
  assert.match(hud, /getCursorScreenPoint/)
})

test('صوت الروبوت يُعلن من العملية الرئيسية لا من نافذة الروبوت المخفية', () => {
  const controller = readFileSync(new URL('../src/main/desktop/controller.ts', import.meta.url), 'utf8')
  for (const event of ['start', 'paused', 'takeover']) assert.match(controller, new RegExp(`floatingHud\\.announce\\('${event}'\\)`))
  assert.match(controller, /await floatingHud\.announce\('start'\)/)
  assert.match(controller, /if \(wasEngaged && \(reason === 'done' \|\| reason === 'error'\)\) floatingHud\.announce\(reason\)/)
  const hud = readFileSync(new URL('../src/main/desktop/floatingHud.ts', import.meta.url), 'utf8')
  assert.match(hud, /if \(!this\.voice\) return/)
  assert.match(hud, /send\('computer:voice', \{ event, lang: this\.lang, playbackId \}\)/)
  const app = readFileSync(new URL('../src/renderer/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /await speak\(cue\.event, cue\.lang\)/)
  assert.match(app, /voiceStarted\(cue\.playbackId, playing\)/)
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  assert.match(main, /autoplayPolicy: 'no-user-gesture-required'/)
  const ipc = readFileSync(new URL('../src/shared/ipc.ts', import.meta.url), 'utf8')
  assert.match(ipc, /'computer:voice'/)
})

test('لا تُقلَّص مخرجات الأدوات القديمة إلا تحت ضغط سياق حقيقي', () => {
  const loop = readFileSync(new URL('../src/main/agent/loop.ts', import.meta.url), 'utf8')
  assert.match(loop, /const SOFT_SHRINK_RATIO = 0\.5/)
  assert.match(loop, /if \(tokens > win \* SOFT_SHRINK_RATIO\) \{\r?\n\s+trimmed = shrinkOld\(s\.messages\) \|\| trimmed/)
  assert.match(loop, /const shrunk = estimateTokens\(system, s\.messages, toolsChars\) > win \* SOFT_SHRINK_RATIO && shrinkOld\(s\.messages\)/)
  const proxy = readFileSync(new URL('../supabase/functions/nt-chat/index.ts', import.meta.url), 'utf8')
  assert.match(proxy, /const CONTEXT_WINDOW_TOKENS = 1_000_000/)
  assert.doesNotMatch(proxy, /512_000/)
})

test('صوت التحكم يُشغّل فوراً في كل تفعيل ويبلّغ رفض المتصفح', async t => {
  const { stripTypeScriptTypes } = await import('node:module')
  const voice = readFileSync(new URL('../src/renderer/lib/robotVoice.ts', import.meta.url), 'utf8')
    .replace(/const FILES = .*\n/, "const FILES = { '../assets/voice/ar/start-1.mp3': 'start-1.mp3' }\n")
  const { speak } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(voice)))
  let rejectPlayback = false
  const events = []
  t.mock.method(console, 'warn', (_, error) => events.push(error.message))
  const audio = {
    pause() {},
    play() {
      events.push(this.src)
      return rejectPlayback ? Promise.reject(new Error('autoplay denied')) : Promise.resolve()
    }
  }
  const prevAudio = globalThis.Audio
  const prevWindow = globalThis.window
  globalThis.Audio = function () { return audio }
  globalThis.window = {
    clearTimeout() {},
    setTimeout() { assert.fail('start must play without a cue delay') }
  }
  try {
    const first = speak('start', 'ar')
    assert.deepEqual(events, ['start-1.mp3'])
    assert.equal(await first, true)
    assert.equal(await speak('start', 'ar'), true)
    rejectPlayback = true
    assert.equal(await speak('start', 'ar'), false)
    rejectPlayback = false
    assert.equal(await speak('start', 'ar'), true)
    assert.deepEqual(events, ['start-1.mp3', 'start-1.mp3', 'start-1.mp3', 'autoplay denied', 'start-1.mp3'])
  } finally {
    globalThis.Audio = prevAudio
    globalThis.window = prevWindow
  }
})

test('صوت بداية التحكم يتنقل بين كل تسجيلاته بلا تكرار متتالٍ', async () => {
  const { stripTypeScriptTypes } = await import('node:module')
  const files = Array.from({ length: 6 }, (_, i) => `'../assets/voice/ar/start-${i + 1}.mp3': 'start-${i + 1}.mp3'`).join(', ')
  const voice = readFileSync(new URL('../src/renderer/lib/robotVoice.ts', import.meta.url), 'utf8')
    .replace(/const FILES = .*\n/, `const FILES = { ${files} }\n`)
  const { speak, warmVoice } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(voice)))
  const created = []
  const played = []
  const prevAudio = globalThis.Audio
  const prevWindow = globalThis.window
  globalThis.Audio = function () {
    const audio = { pause() {}, play() { played.push(this.src); return Promise.resolve() } }
    created.push(audio)
    return audio
  }
  globalThis.window = { clearTimeout() {}, setTimeout() { assert.fail('start must play without a cue delay') } }
  try {
    warmVoice('ar')
    assert.equal(created.length, 6)
    for (let i = 0; i < 120; i++) assert.equal(await speak('start', 'ar'), true)
    assert.equal(created.length, 6)
    assert.equal(new Set(played).size, 6)
    for (let i = 1; i < played.length; i++) assert.notEqual(played[i], played[i - 1])
  } finally {
    globalThis.Audio = prevAudio
    globalThis.window = prevWindow
  }
})
