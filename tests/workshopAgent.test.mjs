import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

await import('./helpers/electronHooks.mjs')
const { ALL_TOOLS, getTool } = await import('../src/main/tools/registry.ts')
const { activeToolGroups, selectTools, groupOfTool, loadToolsTool, TOOL_GROUPS } = await import('../src/main/tools/toolGroups.ts')
const { formatComposerRefs } = await import('../src/shared/composerRefs.ts')
const { drawFunctionBody, parseTimelineText } = await import('../src/shared/montage.ts')
const { writeTimelineFile, resolveTimelineFrame } = await import('../src/main/tools/montage.ts')
const { setWindow } = await import('../src/main/bus.ts')
const { opaqueReasoning } = await import('../src/main/providers/types.ts')
const { callLlm } = await import('../src/main/providers/llm.ts')

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] })
const use = (name, input = {}) => ({ role: 'assistant', content: [{ type: 'tool_use', id: 'c_' + name, name, input }] })

test('مجموعات الأدوات: المحادثة الجديدة في الاستوديو ترسل الأدوات الأساسية فقط', () => {
  const groups = activeToolGroups([user('مرحبا')], 'studio', 'ask')
  assert.equal(groups.size, 0)
  const names = selectTools(ALL_TOOLS, groups).map((t) => t.name)
  for (const core of ['read_file', 'write_file', 'run_command', 'preview_open', 'skill_read', 'load_tools']) assert.ok(names.includes(core), core)
  for (const deferred of ['montage_frame', 'game_scene', 'computer', 'create_workflow']) assert.ok(!names.includes(deferred), deferred)
  assert.ok(names.length < ALL_TOOLS.length / 2 + 10)
})

test('مجموعات الأدوات: المهارات والموصلات المحددة في رسالة المستخدم تحمّل مجموعاتها من أول طلب', () => {
  const header = formatComposerRefs(['video-montage-pro', 'interactive-website'], ['instagram'])
  const groups = activeToolGroups([user(`${header}\nاصنع فيديو`)], 'studio', 'ask')
  assert.deepEqual([...groups].sort(), ['instagram', 'montage', 'site'])
  assert.ok(selectTools(ALL_TOOLS, groups).some((t) => t.name === 'montage_frame'))
})

test('مجموعات الأدوات: الاستخدام السابق وload_tools وskill_read ووضع الوكيل والخطة تحمّل مجموعاتها', () => {
  const groups = activeToolGroups([use('game_scene'), use('load_tools', { groups: ['publish'] }), use('skill_read', { id: 'app-builder' })], 'agent', 'plan')
  for (const g of ['game', 'publish', 'app', 'desktop', 'plan']) assert.ok(groups.has(g), g)
})

test('مجموعات الأدوات: كل أداة في مجموعة مسجّلة فعلاً، وكل أداة مؤجلة تبقى قابلة للتشغيل بالاسم', () => {
  for (const def of Object.values(TOOL_GROUPS)) for (const name of def.tools) assert.ok(getTool(name), name)
  assert.equal(groupOfTool('supabase_list_projects'), 'supabase')
})

test('load_tools: يقبل المجموعات المعروفة ويرفض المجهولة بنص يسرد البدائل', async () => {
  const okRun = await loadToolsTool.run({ groups: ['montage', 'nope'] }, {})
  assert.equal(okRun.isError ?? false, false)
  assert.match(okRun.content ?? okRun.text ?? String(okRun.output ?? ''), /montage_frame/)
  const bad = await loadToolsTool.run({ groups: ['nope'] }, {})
  assert.equal(bad.isError, true)
})

test('كود الرسم: الدوال المساعدة متاحة مجرّدة وعبر h، ويجوز إعادة تعريفها', () => {
  const h = { clamp: (v) => v, S: () => 0.5, E: (x) => x, L: () => 0, mix: () => '#000', R: (i) => i / 10, hex: () => [0, 0, 0], path: () => {}, glow: () => {} }
  const run = (code) => new Function('ctx', 't', 'W', 'H', 'h', 'scene', 'theme', drawFunctionBody(code))(null, 1, 10, 10, h, {}, {})
  assert.equal(run('return R(3) + h.S(t, 0, 1)'), 0.8)
  assert.equal(run('var S = 2; return S'), 2)
  assert.equal(run('const R = () => 7; return R()'), 7)
  assert.throws(() => run('return missingHelper(1)'), /missingHelper is not defined/)
  assert.equal(parseTimelineText(JSON.stringify({ scenes: [{ id: 'a', kind: 'draw', duration: 1, code: 'ctx.fillRect(R(1),0,W,H)' }] })).ok, true)
})

function captureFrameRequests(reply) {
  const seen = []
  setWindow({
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (ch, p) => {
        if (ch !== 'montage:frameRequest') return
        seen.push(p)
        queueMicrotask(() => resolveTimelineFrame(p.requestId, reply(p)))
      }
    }
  })
  return seen
}

test('montage_frame بلا مسار يصيّر إطار الخط الزمني عبر الواجهة ويحفظه ويعيده صورة', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-tl-frame-'))
  assert.equal(writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'eid', kind: 'draw', duration: 10, code: 'ctx.fillRect(0,0,W,H)' }] })).ok, true)
  const seen = captureFrameRequests(() => ({ scene: 'eid (draw)', data: Buffer.from([0xff, 0xd8, 0xff]).toString('base64') }))
  try {
    const r = await getTool('montage_frame').run({ at: 5 }, { cwd: () => dir, vision: true })
    assert.equal(r.isError ?? false, false, JSON.stringify(r))
    assert.equal(seen.length, 1)
    assert.equal(seen[0].at, 5)
    assert.equal(seen[0].timeline.scenes[0].id, 'eid')
    const saved = join(dir, '.agent', 'frames', 'timeline-5s.jpg')
    assert.equal(existsSync(saved), true)
    assert.deepEqual([...readFileSync(saved)], [0xff, 0xd8, 0xff])
    assert.equal(r.images?.[0]?.mediaType ?? r.attachments?.[0]?.mediaType ?? 'image/jpeg', 'image/jpeg')
  } finally {
    setWindow(null)
  }
})

test('montage_frame على مسار الخط الزمني يعيد خطأ المشهد الحقيقي بدل نجاح كاذب', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-tl-frame-err-'))
  writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'eid', kind: 'draw', duration: 10, code: 'ctx.fillRect(0,0,W,H)' }] }))
  captureFrameRequests(() => ({ scene: 'eid (draw)', error: 'خطأ في كود المشهد: Q is not defined' }))
  try {
    const r = await getTool('montage_frame').run({ path: '.agent/montage.json', at: 1 }, { cwd: () => dir, vision: false })
    assert.equal(r.isError, true)
    const text = JSON.stringify(r)
    assert.match(text, /eid \(draw\)/)
    assert.match(text, /Q is not defined/)
    const late = await getTool('montage_frame').run({ at: 99 }, { cwd: () => dir, vision: false })
    assert.match(JSON.stringify(late), /يتجاوز مدة الخط الزمني/)
  } finally {
    setWindow(null)
  }
})

test('التفكير المشفّر يُميَّز عن التفكير الحقيقي الطويل', () => {
  assert.equal(opaqueReasoning('rt1.prd1.' + 'Qm9vazEyMzQ1Njc4OTBhYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5eg=='), true)
  assert.equal(opaqueReasoning('أفكر في الخطوة التالية'), false)
  assert.equal(opaqueReasoning('x'.repeat(7000)), null)
})

test('HTTP 402 «can only afford N» يعيد الطلب مرة واحدة بميزانية يقدر عليها الرصيد', async () => {
  const budgets = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw)
      budgets.push(body.max_tokens ?? body.max_completion_tokens)
      if (budgets.length === 1) {
        res.writeHead(402, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'This request requires more credits, or fewer max_tokens. You requested up to 64000 tokens, but can only afford 12029.' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"choices":[{"delta":{"content":"تم"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const target = {
      provider: { id: 'p', name: 'p', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', apiStyle: 'openai', headers: {} },
      model: { id: 'm', tools: false, vision: false }
    }
    let text = ''
    const r = await callLlm({ system: 's', messages: [user('hi')], tools: [], target, signal: new AbortController().signal, maxTokens: 64000 }, { onText: (d) => (text += d), onThinking: () => {} })
    assert.deepEqual(budgets, [64000, Math.floor(12029 * 0.95)])
    assert.equal(text, 'تم')
    assert.equal(r.content.find((b) => b.type === 'text').text, 'تم')
  } finally {
    server.close()
  }
})

test('الوكلاء الفرعيون وأداة الاقتراحات ضمن الأدوات الأساسية في كل محادثة جديدة', () => {
  const names = selectTools(ALL_TOOLS, activeToolGroups([user('مرحبا')], 'studio', 'plan')).map((t) => t.name)
  for (const core of ['spawn_agent', 'send_message', 'task_output', 'task_stop', 'suggest_next']) assert.ok(names.includes(core), core)
})

test('مهارة التحكم بالكمبيوتر المحددة في الرسالة تحمّل مجموعة سطح المكتب، ووصف load_tools يشرح كل مجموعة', () => {
  const groups = activeToolGroups([user(`${formatComposerRefs(['computer-control'], [])}\nافتح الآلة الحاسبة`)], 'studio', 'ask')
  assert.ok(groups.has('desktop'))
  assert.match(loadToolsTool.description, /desktop \(real mouse\/keyboard control/)
})

test('suggest_next: يقبل حتى ثلاث خطوات ويرفض القائمة الفارغة', async () => {
  const tool = getTool('suggest_next')
  const okRun = await tool.run({ suggestions: [{ label: 'انشره', prompt: 'انشر الموقع' }, { label: 'اختبره', prompt: 'اختبر كل الصفحات' }] }, {})
  assert.equal(okRun.isError ?? false, false)
  assert.match(okRun.content, /2 buttons/)
  const bad = await tool.run({ suggestions: [{ label: ' ', prompt: '' }] }, {})
  assert.equal(bad.isError, true)
})
