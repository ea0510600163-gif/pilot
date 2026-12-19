import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).href
const TYPE_ONLY = new Set([
  'Tool',
  'ToolContext',
  'ToolResult',
  'Settings',
  'ProjectInfo',
  'ModelInfo',
  'TodoItem',
  'FileDiff',
  'ImageData',
  'Phase'
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../account' && context.parentURL?.endsWith('/tools/montage.ts')) {
      return nextResolve('data:text/javascript,export const accountAccessToken = async () => "montage-test-token"', context)
    }
    if (specifier === '../_shared/billing.ts' && context.parentURL?.endsWith('/nt-photos/index.ts')) {
      return nextResolve('data:text/javascript,export const verifiedUser = async (request) => request.headers.get("authorization") === "Bearer montage-test-token"', context)
    }
    let s = specifier
    if (s.startsWith('@shared/')) s = new URL('src/shared/' + s.slice('@shared/'.length) + '.ts', ROOT).href
    else if (s.startsWith('@/')) s = new URL('src/renderer/' + s.slice(2) + '.ts', ROOT).href
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'(\.\/types|\.\/providers\/types)'/g, (_m, names, spec) => {
      const keep = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')))
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

const montageMod = await import(ROOT + '/src/main/tools/montage.ts')
const { montageTools, parseTimeline, writeTimelineFile, ffmpegResolution, montagePreviewUrl, resolveAssetToken, readExportClips, writeExportFrames, finishExportJob, prepareTimelineExport, failExportJob } =
  montageMod
const { layers, sceneStartTimes, timelineDuration, splitScene, sourceTime } = await import(ROOT + '/src/shared/montage.ts')
const { DEFAULT_SKILL_FILES } = await import(ROOT + '/src/main/agent/skills.ts')
const engine = await import(ROOT + '/src/renderer/lib/montageEngine.ts')

const tool = (name) => montageTools.find((t) => t.name === name)
const ctxFor = (cwd, vision = false) => ({ signal: AbortSignal.timeout(120000), cwd: () => cwd, vision })

function fixture() {
  return mkdtempSync(join(tmpdir(), 'nt-montage-'))
}

const bundled = ffmpegResolution()
const FFMPEG_DIR = process.env.NT_TEST_FFMPEG_DIR || ''
if (FFMPEG_DIR) process.env.PATH = FFMPEG_DIR + ';' + (process.env.PATH || '')
const systemFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const ffmpegReady = !!bundled.ffmpeg || !!FFMPEG_DIR || systemFfmpeg
const mediaSkip = ffmpegReady ? false : 'لا ffmpeg مدمج ولا في PATH — اختبارات الوسائط الحقيقية تُتخطى'
const ffmpegBin = bundled.ffmpeg || 'ffmpeg'

function genClip(dir, name = 'clip.mp4', withAudio = true) {
  const out = join(dir, name)
  if (withAudio) {
    execFileSync(
      ffmpegBin,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=30:duration=6',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=1000:duration=6',
        '-filter_complex',
        '[1:a]volume=-24dB[a]',
        '-map',
        '0:v',
        '-map',
        '[a]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        out
      ],
      { stdio: 'ignore' }
    )
  } else {
    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out],
      { stdio: 'ignore' }
    )
  }
  return out
}

test('stock videos use the authenticated search, cache the results and import a playable attributed clip', { skip: mediaSkip }, async (t) => {
  const dir = fixture()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bytes = readFileSync(genClip(dir, 'sample.mp4', false))
  const url = 'https://cdn.pixabay.com/video/sample.mp4'
  const page = 'https://pixabay.com/videos/id-42/'
  let handle
  let providerRequests = 0
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const requested = new URL(target)
    if (requested.pathname === '/functions/v1/nt-photos') return handle(new Request(requested, init))
    if (requested.origin === 'https://pixabay.com' && requested.pathname === '/api/videos/') {
      providerRequests++
      assert.equal(requested.searchParams.get('video_type'), 'film')
      assert.equal(requested.searchParams.get('q'), 'coffee beans roasting')
      return Response.json({ hits: [{ id: 42, pageURL: page, user: 'Creator', duration: 6, videos: { medium: { url, width: 640, height: 360, size: bytes.length } } }] })
    }
    assert.equal(requested.href, url)
    downloads++
    return new Response(bytes)
  })
  globalThis.Deno = { env: { get: () => 'test-key' }, serve: (handler) => { handle = handler } }
  t.after(() => { delete globalThis.Deno })
  await import('../supabase/functions/nt-photos/index.ts')
  const request = new Request('https://example.com', { method: 'POST', body: JSON.stringify({ kind: 'video', query: 'coffee beans roasting' }) })
  assert.equal((await handle(request)).status, 401)
  assert.equal(providerRequests, 0)
  const stock = tool('stock_videos')
  const input = { query: 'Coffee beans roasting', orientation: 'landscape' }
  const result = await stock.run(input, ctxFor(dir))
  assert.equal(result.isError, undefined, result.content)
  const [asset] = JSON.parse(result.content).clips
  assert.equal(asset.duration, 6)
  assert.equal(asset.src, 'media/pixabay-42.mp4')
  assert.equal(asset.page, page)
  assert.equal(asset.author, 'Creator')
  assert.deepEqual(readFileSync(join(dir, asset.src)), bytes)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, `${asset.src}.json`), 'utf8')), asset)
  const listed = await tool('montage_timeline').run({ action: 'media' }, ctxFor(dir))
  assert.ok(JSON.parse(listed.content).includes(asset.src), listed.content)
  const repeat = await stock.run(input, ctxFor(dir))
  assert.equal(repeat.isError, undefined, repeat.content)
  const portrait = await stock.run({ ...input, orientation: 'portrait' }, ctxFor(dir))
  assert.deepEqual(JSON.parse(portrait.content).clips, [])
  assert.equal(providerRequests, 1)
  assert.equal(downloads, 1)
})

test('bundled ffmpeg: الثنائي المدمج مع التطبيق موجود فعلياً على القرص (صفر تنزيل وقت التشغيل)', () => {
  assert.ok(bundled.ffmpeg, 'ffmpeg غير مدمج — node_modules/@ffmpeg-installer غير مثبّت')
  assert.ok(existsSync(bundled.ffmpeg))
  assert.ok(bundled.ffprobe && existsSync(bundled.ffprobe), 'ffprobe غير مدمج')
  const v = execFileSync(bundled.ffmpeg, ['-version'], { encoding: 'utf8' })
  assert.match(v, /ffmpeg version/)
})

test('parseTimeline: حد أدنى صالح يُطبَّع مرة واحدة (1920x1080@30، مدة 3، خط 72، قطع مباشر)', () => {
  const r = parseTimeline(JSON.stringify({ scenes: [{ kind: 'text', text: 'مرحبا' }] }))
  assert.equal(r.ok, true, r.error)
  assert.equal(r.value.width, 1920)
  assert.equal(r.value.height, 1080)
  assert.equal(r.value.fps, 30)
  assert.equal(r.value.scenes[0].duration, 3)
  assert.equal(r.value.scenes[0].fontSize, 72)
  assert.equal(r.value.scenes[0].transitionIn, 'none')
  assert.match(r.value.scenes[0].id, /^scene-1$/)
})

test('agent edits can be undone and redone after a timeline refresh', async () => {
  const { workshopDraft } = await import('../src/renderer/lib/workshopDraft.ts')
  const writes = []
  const draft = workshopDraft(
    null,
    JSON.stringify,
    async (text) => {
      writes.push(text)
      return { ok: true }
    },
    assert.fail
  )
  draft.load({ scenes: [1] }, 0, true)
  draft.load({ scenes: [2] }, 0, true)
  draft.undo()
  await draft.flush()
  draft.redo()
  await draft.flush()
  assert.deepEqual(
    writes.map((s) => JSON.parse(s).scenes),
    [[1], [2]]
  )
})

test('sequential cuts, overlays and sound have independent clocks', () => {
  const video = {
    id: 'v',
    kind: 'clip',
    src: 'a.mp4',
    duration: 4,
    trimStart: 2,
    speed: 2,
    motion: [
      { at: 0, x: 0, y: 0, rotation: 0, scale: 1, opacity: 1 },
      { at: 4, x: 0.1, y: 0, rotation: 30, scale: 2, opacity: 0 }
    ]
  }
  const [a, b] = splitScene(video, 1, 'b')
  assert.equal(sourceTime(b, 0.5), 5)
  assert.deepEqual(engine.pose(b, 0.5), engine.pose(video, 1.5))
  assert.equal(engine.pose(video, 2).scale, 1.5)
  const tl = {
    scenes: [
      a,
      b,
      { id: 'title', kind: 'text', start: 1, duration: 1 },
      { id: 'music', kind: 'audio', src: 'm.wav', start: 2, duration: 4 }
    ]
  }
  assert.deepEqual(sceneStartTimes(tl), [0, 1, 1, 2])
  assert.equal(timelineDuration(tl), 6)
  assert.deepEqual(
    engine.activeLayers(tl, 1).map((sc) => sc.id),
    ['b', 'title']
  )
  assert.deepEqual(
    engine.activeLayers(tl, 2).map((sc) => sc.id),
    ['b', 'music']
  )
  assert.equal(layers(tl)[1].start, 1)
  assert.equal(parseTimeline(JSON.stringify(tl)).ok, true)
  for (const edit of [
    { speed: 0 },
    { motion: [{ at: 0 }] },
    { start: -2 },
    { volume: 4 },
    { motion: video.motion.slice().reverse() }
  ]) {
    assert.equal(parseTimeline(JSON.stringify({ scenes: [{ ...video, ...edit }] })).ok, false)
  }
})

test('parseTimeline: يرفض JSON تالفاً وkind وduration سالبة ومعرّفات مكررة وأبعاد/fps صفرية وtransitions وvolume وcodec خاطئة', () => {
  const bad = [
    ['{broken', /JSON غير صالح/],
    [JSON.stringify({}), /scenes/],
    [JSON.stringify({ scenes: [{ kind: 'hologram', duration: 2 }] }), /kind غير معروف/],
    [JSON.stringify({ scenes: [{ duration: -1 }] }), /duration/],
    [
      JSON.stringify({
        scenes: [
          { id: 'a', duration: 1 },
          { id: 'a', duration: 1 }
        ]
      }),
      /id مكرر/
    ],
    [JSON.stringify({ width: 0, scenes: [] }), /width/],
    [JSON.stringify({ fps: 0, scenes: [] }), /fps/],
    [JSON.stringify({ scenes: [{ duration: 1, transitionIn: 'unknown-transition' }] }), /transitionIn/],
    [JSON.stringify({ scenes: [{ duration: 1, text: 42 }] }), /text يجب أن يكون نصاً/],
    [JSON.stringify({ scenes: [], audio: { volume: 5 } }), /audio\.volume/],
    [JSON.stringify({ scenes: [], render: { codec: 'prores' } }), /render\.codec/],
    [JSON.stringify({ preset: 'tv', scenes: [] }), /preset/]
  ]
  for (const [content, re] of bad) {
    const r = parseTimeline(content)
    assert.equal(r.ok, false, content)
    assert.match(r.error, re, content)
  }
})

test('writeTimelineFile: يكتب الصيغة القانونية ويحفظ الحقول الزائدة، ولا يمس القرص عند الرفض', () => {
  const dir = fixture()
  try {
    const bad = writeTimelineFile(dir, JSON.stringify({ scenes: [{ duration: -2 }] }))
    assert.equal(bad.ok, false)
    assert.equal(existsSync(join(dir, '.agent', 'montage.json')), false)
    const content = JSON.stringify({
      width: 1080,
      height: 1920,
      fps: 30,
      preset: 'shorts',
      captions: { src: 'captions.srt' },
      scenes: [{ id: 's1', kind: 'clip', src: 'public/a.mp4', duration: 4, trimStart: 1.5 }]
    })
    const good = writeTimelineFile(dir, content)
    assert.equal(good.ok, true, good.message)
    assert.match(good.message, /\(1 مشاهد/)
    const saved = JSON.parse(readFileSync(join(dir, '.agent', 'montage.json'), 'utf8'))
    assert.equal(saved.captions.src, 'captions.srt')
    assert.equal(saved.scenes[0].trimStart, 1.5)
    assert.equal(saved.scenes[0].fontSize, 72)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_timeline: قراءة غائبة توجيهية، كتابة وقراءة، وملف تالف خطأ صريح لا يُمحى', async () => {
  const dir = fixture()
  try {
    const missing = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(missing.isError, undefined, missing.content)
    assert.match(missing.content, /لا يوجد خط زمني بعد/)
    const write = await tool('montage_timeline').run(
      {
        action: 'write',
        content: JSON.stringify({
          preset: 'shorts',
          width: 1080,
          height: 1920,
          scenes: [{ id: 'a', kind: 'text', text: 'عنوان', duration: 2 }]
        })
      },
      ctxFor(dir)
    )
    assert.equal(write.isError, undefined, write.content)
    const read = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(JSON.parse(read.content).scenes[0].text, 'عنوان')
    writeFileSync(join(dir, '.agent', 'montage.json'), '{corrupt')
    const corrupt = await tool('montage_timeline').run({ action: 'read' }, ctxFor(dir))
    assert.equal(corrupt.isError, true)
    assert.match(corrupt.content, /تالف أو غير صالح/)
    assert.equal(readFileSync(join(dir, '.agent', 'montage.json'), 'utf8'), '{corrupt')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('media import preserves originals, handles duplicate names and maps source audio', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const file = join(dir, 'clip.mp4')
    const result = await montageMod.importMedia(dir, [file, file])
    assert.deepEqual(result.errors, [])
    assert.equal(result.items.length, 2)
    const [a, b] = result.items
    assert.notEqual(a.src, b.src)
    assert.deepEqual(readFileSync(join(dir, a.src)), readFileSync(file))
    const listed = await tool('montage_timeline').run({ action: 'media' }, ctxFor(dir))
    assert.equal(JSON.parse(listed.content).length, 2)
    assert.equal(
      writeTimelineFile(
        dir,
        JSON.stringify({
          scenes: [
            { ...a, volume: 0 },
            { ...b, speed: 2, duration: b.duration / 2 }
          ]
        })
      ).ok,
      true
    )
    const job = await prepareTimelineExport(dir, {})
    assert.equal(job.ok, true, job.message)
    assert.equal(job.job.tracks.length, 1)
    assert.equal(job.job.tracks[0].start, a.duration)
    failExportJob(job.job.jobId, 'done')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_probe: ملف مفقود خطأ، ووسائط مولّدة حقيقية تُقرأ', async () => {
  const dir = fixture()
  try {
    const missing = await tool('montage_probe').run({ path: 'nope.mp4' }, ctxFor(dir))
    assert.equal(missing.isError, true)
    assert.match(missing.content, /غير موجود/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage_probe: وسائط مولّدة حقيقية — أبعاد/codec/مدة مقروءة فعلاً، وملف تالف خطأ صريح', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const r = await tool('montage_probe').run({ path: 'clip.mp4' }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /640x360/)
    assert.match(r.content, /h264/)
    assert.match(r.content, /aac/)
    assert.match(r.content, /المدة:.*6\.0/)
    writeFileSync(join(dir, 'bad.mp4'), 'this is not media at all')
    const corrupt = await tool('montage_probe').run({ path: 'bad.mp4' }, ctxFor(dir))
    assert.equal(corrupt.isError, true, corrupt.content)
    assert.match(corrupt.content, /تعذّر قراءة بيانات الوسائط/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  'montage_frame: إطار حقيقي ببايتات JPEG، وقت خارج المدة مرفوض، امتداد وهروب مرفوضان، وبقايا ملف قديم لا تُباع كنجاح',
  { skip: mediaSkip },
  async () => {
    const dir = fixture()
    try {
      genClip(dir)
      const okFrame = await tool('montage_frame').run({ path: 'clip.mp4', at: 2, out: '.agent/frames/f.jpg' }, ctxFor(dir, true))
      assert.equal(okFrame.isError, undefined, okFrame.content)
      const bytes = readFileSync(join(dir, '.agent', 'frames', 'f.jpg'))
      assert.ok(bytes.length > 1000)
      assert.equal(bytes[0], 0xff)
      assert.equal(bytes[1], 0xd8)
      assert.equal(okFrame.images?.length, 1)
      assert.equal(okFrame.images[0].mediaType, 'image/jpeg')
      const beyond = await tool('montage_frame').run({ path: 'clip.mp4', at: 999 }, ctxFor(dir))
      assert.equal(beyond.isError, true)
      assert.match(beyond.content, /يتجاوز مدة الملف/)
      const badExt = await tool('montage_frame').run({ path: 'clip.mp4', at: 1, out: 'frame.mp4' }, ctxFor(dir))
      assert.equal(badExt.isError, true)
      assert.match(badExt.content, /امتداد الإطار غير صالح/)
      const escape = await tool('montage_frame').run({ path: 'clip.mp4', at: 1, out: '../outside.jpg' }, ctxFor(dir))
      assert.equal(escape.isError, true)
      assert.match(escape.content, /خارج المشروع/)
      writeFileSync(join(dir, '.agent', 'frames', 'stale.jpg'), 'SENTINEL')
      const stale = await tool('montage_frame').run({ path: 'clip.mp4', at: 3, out: '.agent/frames/stale.jpg' }, ctxFor(dir))
      assert.equal(stale.isError, undefined, stale.content)
      assert.notEqual(readFileSync(join(dir, '.agent', 'frames', 'stale.jpg'), 'utf8'), 'SENTINEL')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

test('montage_loudness: نغمة مولّدة هادئة تُقاس برقم حقيقي، وملف بلا صوت خطأ صريح', { skip: mediaSkip }, async () => {
  const dir = fixture()
  try {
    genClip(dir)
    const r = await tool('montage_loudness').run({ path: 'clip.mp4' }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    const m = /الجهارة المدمجة \(مقاسة\): (-?[\d.]+) LUFS/.exec(r.content)
    assert.ok(m, r.content)
    const lufs = Number(m[1])
    assert.ok(lufs >= -48 && lufs <= -42, `LUFS=${lufs}`)
    assert.match(r.content, /ذروة حقيقية \(مقاسة\):/)
    assert.match(r.content, /الحكم:/)
    genClip(dir, 'silent.mp4', false)
    const noAudio = await tool('montage_loudness').run({ path: 'silent.mp4' }, ctxFor(dir))
    assert.equal(noAudio.isError, true)
    assert.match(noAudio.content, /بلا تدفق صوتي/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  'montage_normalize: من -24dB إلى هدف -14 LUFS مقاساً بعد الكتابة، ومساواة المصدر/الناتج مرفوضة',
  { skip: mediaSkip },
  async () => {
    const dir = fixture()
    try {
      genClip(dir)
      const same = await tool('montage_normalize').run({ path: 'clip.mp4', out: 'clip.mp4' }, ctxFor(dir))
      assert.equal(same.isError, true)
      assert.match(same.content, /تختلف عن path/)
      const escape = await tool('montage_normalize').run({ path: 'clip.mp4', out: '../x.mp4' }, ctxFor(dir))
      assert.equal(escape.isError, true)
      assert.match(escape.content, /خارج المشروع/)
      const r = await tool('montage_normalize').run({ path: 'clip.mp4', out: 'out/norm.mp4', targetLufs: -14 }, ctxFor(dir))
      assert.equal(r.isError, undefined, r.content)
      assert.match(r.content, /قبل: .* LUFS/)
      const after = /بعد \(مقاس\): (-?[\d.]+) LUFS/.exec(r.content)
      assert.ok(after, r.content)
      const lufs = Number(after[1])
      assert.ok(lufs >= -15.5 && lufs <= -12.5, `after LUFS=${lufs}`)
      assert.match(r.content, /نوع التطبيع في التمرير الثاني:/)
      assert.ok(existsSync(join(dir, 'out', 'norm.mp4')))
      const probe = await tool('montage_probe').run({ path: 'out/norm.mp4' }, ctxFor(dir))
      assert.match(probe.content, /h264/)
      assert.match(probe.content, /aac/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

test('repeated preview requests reuse one lower-resolution video with audio', { skip: mediaSkip }, async () => {
  const dir = fixture()
  let proxy
  try {
    const source = join(dir, 'clip.mp4')
    execFileSync(ffmpegBin, [
      '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=960x540:r=30:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-threads', '1', '-c:v', 'libx264', '-c:a', 'aac', source
    ])
    const requests = await Promise.all([montagePreviewUrl(dir, source), montagePreviewUrl(dir, source)])
    assert.equal(requests[0], requests[1])
    proxy = resolveAssetToken(new URL(requests[0]).hostname)
    assert.ok(proxy && proxy !== source)
    assert.equal(await montagePreviewUrl(dir, source), requests[0])
    const original = await tool('montage_probe').run({ path: source }, ctxFor(dir))
    const preview = await tool('montage_probe').run({ path: proxy }, ctxFor(dir))
    assert.match(original.content, /960x540/)
    assert.match(preview.content, /85[24]x480.*30\.00fps/)
    assert.match(preview.content, /aac/)
  } finally {
    if (proxy && proxy !== join(dir, 'clip.mp4')) rmSync(proxy, { force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('montage streams trimmed clips to a real MP4 and mixes two audio tracks', { skip: mediaSkip }, async () => {
  const dir = fixture()
  let jobId
  try {
    const wavPath = join(dir, 'music.wav')
    execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=3', wavPath], { stdio: 'ignore' })
    genClip(dir)
    const outAbs = join(dir, 'out', 'assembled.mp4')
    const timeline = writeTimelineFile(dir, JSON.stringify({
      width: 320, height: 180, fps: 15,
      scenes: [
        { id: 'first', kind: 'clip', src: 'clip.mp4', duration: 1, trimStart: 0.1, speed: 1.25, volume: 0 },
        { id: 'second', kind: 'clip', src: 'clip.mp4', duration: 1, trimStart: 0.35, speed: 0.75, volume: 0 },
        { id: 'bed', kind: 'audio', duck: true, src: 'music.wav', start: 0.2, duration: 1.7, volume: 0.8, fadeIn: 0.3, fadeOut: 0.5 },
        { id: 'narrator', kind: 'audio', voice: 'test', src: 'clip.mp4', trimStart: 0.1, duration: 0.5, start: 1, speed: 2 }
      ]
    }))
    assert.equal(timeline.ok, true, timeline.message)
    const prepared = await prepareTimelineExport(dir, { out: 'out/assembled.mp4' })
    assert.equal(prepared.ok, true, prepared.message)
    jobId = prepared.job.jobId
    assert.equal(prepared.job.frameCount, 30)
    for (let i = 0; i < prepared.job.frameCount; i++) {
      const packets = await readExportClips(jobId, i)
      assert.equal(packets.length, 1)
      assert.equal(packets[0].id, i < 15 ? 'first' : 'second')
      assert.deepEqual([...packets[0].data.subarray(0, 2)], [0xff, 0xd8])
      assert.deepEqual(await writeExportFrames(jobId, [{ i, data: packets[0].data }]), { ok: true, written: 1, skipped: 0 })
    }
    const r = await finishExportJob(jobId)
    assert.equal(existsSync(join(dir, '.agent', 'montage-frames')), false)
    assert.equal(r.ok, true, r.message)
    assert.ok(existsSync(outAbs) && readFileSync(outAbs).length > 10000)
    const probe = await tool('montage_probe').run({ path: 'out/assembled.mp4' }, ctxFor(dir))
    assert.equal(probe.isError, undefined, probe.content)
    assert.match(probe.content, /320x180/)
    assert.match(probe.content, /h264/)
    assert.match(probe.content, /aac/)
    const loud = await tool('montage_loudness').run({ path: 'out/assembled.mp4' }, ctxFor(dir))
    assert.equal(loud.isError, undefined, loud.content)
    assert.match(loud.content, /الجهارة المدمجة \(مقاسة\): -?\d/)
  } finally {
    if (jobId) await failExportJob(jobId, 'test cleanup')
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prepareTimelineExport preflight (مسار زر التصدير اليدوي): غياب الخط الزمني ومشاهد فارغة وأصل مفقود وcodec/امتداد غير متطابق — أخطاء صريحة بلا ادعاء تصيير، ومسار مختار من المستخدم خارج المشروع مسموح', async () => {
  const dir = fixture()
  try {
    const missing = await prepareTimelineExport(dir, {})
    assert.equal(missing.ok, false)
    assert.match(missing.message, /لا يوجد خط زمني/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [] }))
    const empty = await prepareTimelineExport(dir, {})
    assert.equal(empty.ok, false)
    assert.match(empty.message, /بلا مشاهد/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 'c', kind: 'clip', src: 'nope.mp4', duration: 2 }] }))
    const missingAsset = await prepareTimelineExport(dir, {})
    assert.equal(missingAsset.ok, false)
    assert.match(missingAsset.message, /أصل غير موجود/)

    writeTimelineFile(dir, JSON.stringify({ scenes: [{ id: 't', kind: 'text', text: 'x', duration: 1 }] }))
    const mismatch = await prepareTimelineExport(dir, { codec: 'vp9', out: 'out/x.mp4' })
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.message, /لا يناسب codec=vp9/)
    const escape = await prepareTimelineExport(dir, { out: '../outside.mp4' })
    assert.equal(escape.ok, false)
    assert.match(escape.message, /خارج المشروع/)
    const chosen = await prepareTimelineExport(dir, { out: join(dir, '..', 'outside-chosen.mp4'), userChosen: true })
    assert.equal(chosen.ok, true, chosen.ok ? '' : chosen.message)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('أدوات المونتاج السبع مسجلة بلا أداة تصدير للنموذج، والمهارة تصف المحرك المدمج بلا أي تثبيت', () => {
  assert.deepEqual(montageTools.map((t) => t.name).sort(), [
    'montage_analyze',
    'montage_frame',
    'montage_loudness',
    'montage_normalize',
    'montage_probe',
    'montage_timeline',
    'stock_videos'
  ])
  const skill = DEFAULT_SKILL_FILES['video-montage-pro']
  assert.ok(skill)
  for (const needle of [
    'Nothing to install',
    'montage_loudness',
    'Export video button',
    'trimStart',
    'motion',
    'ask_user',
    'action=media'
  ])
    assert.ok(skill.includes(needle), `skill missing: ${needle}`)
  assert.ok(
    !skill.includes('npm install -D') && !skill.includes('npm install remotion') && !skill.includes('@ffmpeg-installer/ffmpeg`'),
    'المهارة يجب ألا تأمر بتثبيت أي شيء'
  )
  assert.ok(!skill.includes('Remotion compositions'), 'المهارة يجب ألا ترجع إلى Remotion')
})

test('Creative desk validates styles, reads timed captions, interpolates motion, and flags uncovered frames',async()=>{
 const {movements,movement,reviewEdit,readCaptions,duckWindows}=await import('../src/shared/editing.ts')
 const cues=readCaptions('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nأهلاً\n\n00:03.000 --> 00:04.000\nPilot')
 assert.equal(cues[0].duration,1.5)
 assert.equal(readCaptions('1\r\n00:00:01,020 --> 00:00:04,000\r\nنص')[0].start,1.02)
 assert.throws(()=>readCaptions('1\n00:00:03,000 --> 00:00:01,000\nخطأ'))
 assert.deepEqual(reviewEdit({scenes:cues,fps:30,height:1080}).gaps,[{from:0,to:1},{from:2.5,to:3}])
 for(const name of movements){
  const scene={...cues[0],easing:'spring',motion:movement(name,2)}
  for(const at of [0,.05,.45,.75,1,2]){const p=engine.pose(scene,at);assert.ok(p.scale>0&&p.opacity>=0&&p.opacity<=1)}
  assert.ok(parseTimeline(JSON.stringify({scenes:[scene]})).ok,name)
 }
 for(const edit of [{mask:'unknown'},{blur:-1},{duck:'yes'},{anchorX:2},{reveal:'other'}])assert.equal(parseTimeline(JSON.stringify({scenes:[{...cues[0],...edit}]})).ok,false)
 assert.deepEqual(duckWindows({id:'music',duck:true,start:2,duration:5},[{id:'v',voice:'noura',start:1,duration:2},{id:'x',voice:'upload',start:5,duration:5}]),[{from:0,to:1},{from:3,to:5}])
 const dir=fixture()
 assert.equal(writeTimelineFile(dir,JSON.stringify({scenes:cues})).ok,true)
 const report=await tool('montage_timeline').run({action:'review'},ctxFor(dir))
 assert.equal(JSON.parse(report.content).gaps.length,2)
})

test('montage_analyze detects a cut and silence in real encoded media',{skip:mediaSkip},async()=>{
 const dir=fixture()
 const path=join(dir,'shots.mp4')
 execFileSync(ffmpegBin,['-y','-f','lavfi','-i','color=black:s=320x180:r=25:d=1','-f','lavfi','-i','color=white:s=320x180:r=25:d=1','-f','lavfi','-i','anullsrc=r=44100:cl=stereo','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a','-t','2','-c:v','libx264','-c:a','aac',path],{stdio:'ignore'})
 const result=await tool('montage_analyze').run({path},ctxFor(dir))
 assert.ok(!result.isError,result.content)
 const report=JSON.parse(result.content)
 assert.ok(report.shots.some(s=>Math.abs(s.from-1)<0.05),result.content)
 assert.ok(report.silenceStart.length&&report.blackStart.length,result.content)
})
