import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).href
const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase'])

registerHooks({
  resolve(specifier, context, nextResolve) {
    let s = specifier
    if (s.startsWith('@shared/')) s = new URL('src/shared/' + s.slice('@shared/'.length) + '.ts', ROOT).href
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

const { gameTools, listStock, stockFileFor, importStockFile, searchStock, resolveStockPreview } = await import(ROOT + '/src/main/tools/game.ts')
const { DEFAULT_SKILL_FILES } = await import(ROOT + '/src/main/agent/skills.ts')

const tool = (name) => gameTools.find((t) => t.name === name)
const ctxFor = (cwd) => ({ signal: AbortSignal.timeout(30000), cwd: () => cwd })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nt-game-'))
  mkdirSync(join(dir, 'public', 'assets'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'public', 'assets', 'hero.glb'), Buffer.alloc(2048))
  writeFileSync(join(dir, 'public', 'assets', 'skin.ktx2'), Buffer.alloc(512))
  writeFileSync(join(dir, 'public', 'assets', 'jump.ogg'), Buffer.alloc(64))
  writeFileSync(join(dir, 'src', 'main.ts'), 'export {}\n')
  writeFileSync(join(dir, 'index.html'), '<title>x</title>\n')
  return dir
}

test('stock: المخزون المدمج حقيقي — مانيفيست وملفات .glb ببصمة glTF على القرص وفئات متنوعة', () => {
  const stock = listStock()
  assert.ok(stock.length >= 80, `عدد مجسمات المخزون ${stock.length}`)
  const cats = new Set(stock.map((s) => s.category))
  for (const c of ['character', 'animal', 'nature']) assert.ok(cats.has(c), `فئة مفقودة ${c}`)
  for (const item of stock) {
    assert.equal(item.license, 'CC0 1.0')
    const found = stockFileFor(item.id)
    assert.ok(found, `ملف مفقود للمجسم ${item.id}`)
    const head = readFileSync(found.abs).subarray(0, 4).toString()
    assert.equal(head, 'glTF', `${item.id} ليس ملف glb صالحاً`)
  }
  assert.ok(stock.some((s) => s.rigged && s.animations.length), 'يجب وجود شخصيات متحركة بمقاطع مسماة')
  assert.ok(stock.length >= 700, `المخزون الكامل المدمج ${stock.length}`)
  for (const item of stock) {
    assert.ok(item.description && item.description.trim(), `وصف مفقود للمجسم ${item.id}`)
    assert.ok(Array.isArray(item.tags) && item.tags.length > 0, `وسوم مفقودة للمجسم ${item.id}`)
  }
})

test('searchStock: بحث بالوصف يرتّب الأنسب أولاً ويلتقط المرادفات والفئات ويحترم الحد', () => {
  const dino = searchStock('dinosaur')
  assert.ok(dino.length > 0, 'بحث dinosaur يجب أن يجد مجسمات')
  assert.ok(dino.some((h) => /dino|trex|rex|raptor|stego|tricera|ptero/i.test(h.item.id + h.item.name)), 'نتائج الديناصورات مفقودة')
  assert.equal(dino[0].score >= dino[dino.length - 1].score, true, 'الترتيب تنازلي بالمطابقة')
  const chair = searchStock('wooden chair')
  assert.ok(chair.length > 0)
  assert.equal(chair[0].item.category === 'furniture' || /chair|stool|table|bench/i.test(chair[0].item.name), true, `أفضل نتيجة ${chair[0].item.id}`)
  const walk = searchStock('animated walk')
  assert.ok(walk.some((h) => h.item.animations.some((a) => /walk/i.test(a))), 'البحث عن حركة walk')
  assert.deepEqual(searchStock('   '), [], 'استعلام فارغ بلا نتائج')
  assert.equal(searchStock('dinosaur', 3).length, 3, 'الحد يُحترم')
  assert.deepEqual(searchStock('zzzzqqqq-not-a-thing'), [], 'كلمات لا وجود لها بلا نتائج')
})

test('game_assets list/import: سرد المخزون واستيراد فعلي ينسخ الملف للمشروع ويرفض id مجهولاً', async () => {
  const dir = fixture()
  try {
    const list = await tool('game_assets').run({ action: 'list', category: 'nature' }, ctxFor(dir))
    assert.equal(list.isError, undefined, list.content)
    assert.match(list.content, /\[nature\]/)
    const first = listStock().find((s) => s.category === 'nature')
    const imp = await tool('game_assets').run({ action: 'import', id: first.id }, ctxFor(dir))
    assert.equal(imp.isError, undefined, imp.content)
    assert.match(imp.content, new RegExp(`public/models/${first.file}`))
    const copied = join(dir, 'public', 'models', first.file)
    assert.ok(existsSync(copied))
    assert.equal(readFileSync(copied).subarray(0, 4).toString(), 'glTF')
    const direct = importStockFile(dir, 'no-such-model')
    assert.equal(direct.ok, false)
    const bad = await tool('game_assets').run({ action: 'import', id: 'no-such-model' }, ctxFor(dir))
    assert.equal(bad.isError, true)
    assert.match(bad.content, /غير معروف/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('game_assets search/preview: بحث فعلي بالوصف، ومعاينة بلا id أو id مجهول خطأ صريح فوري', async () => {
  const dir = fixture()
  try {
    const noQuery = await tool('game_assets').run({ action: 'search' }, ctxFor(dir))
    assert.equal(noQuery.isError, true)
    assert.match(noQuery.content, /query/)
    const found = await tool('game_assets').run({ action: 'search', query: 'dinosaur' }, ctxFor(dir))
    assert.equal(found.isError, undefined, found.content)
    assert.match(found.content, /نتائج البحث عن "dinosaur"/)
    assert.match(found.content, /action=preview/)
    const none = await tool('game_assets').run({ action: 'search', query: 'zzzzqqqq-not-a-model' }, ctxFor(dir))
    assert.equal(none.isError, undefined)
    assert.match(none.content, /لا نتائج/)
    const noId = await tool('game_assets').run({ action: 'preview' }, ctxFor(dir))
    assert.equal(noId.isError, true)
    assert.match(noId.content, /id/)
    const unknown = await tool('game_assets').run({ action: 'preview', id: 'no-such-model' }, ctxFor(dir))
    assert.equal(unknown.isError, true)
    assert.match(unknown.content, /غير معروف/)
    assert.equal(resolveStockPreview('no-such-request', 'x'), false, 'رد واجهة لمهمة غير قائمة يُرفض')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('game_assets scan: جرد حقيقي بأحجام، ورفض الهروب خارج المشروع والمسار غير المجلد', async () => {
  const dir = fixture()
  try {
    const r = await tool('game_assets').run({ action: 'scan' }, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /hero\.glb/)
    assert.match(r.content, /main\.ts/)
    const escape = await tool('game_assets').run({ action: 'scan', path: '../outside' }, ctxFor(dir))
    assert.equal(escape.isError, true)
    assert.match(escape.content, /خارج المشروع/)
    const file = await tool('game_assets').run({ action: 'scan', path: 'src/main.ts' }, ctxFor(dir))
    assert.equal(file.isError, true)
    assert.match(file.content, /ليس مجلداً/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('game_scene: كتابة وقراءة بمخطط المشهد، وتطبيع افتراضات التحويل، ورفض التالف والمسارات الهاربة', async () => {
  const dir = fixture()
  try {
    const missing = await tool('game_scene').run({ action: 'read' }, ctxFor(dir))
    assert.equal(missing.isError, undefined, missing.content)
    assert.match(missing.content, /لا يوجد ملف مشهد/)

    const write = await tool('game_scene').run({
      action: 'write',
      content: JSON.stringify({
        title: 'سباق',
        entry: 'src/main.ts',
        objects: [
          { id: 'hero', model: 'public/models/hero.glb' },
          { id: 'tree', model: 'public/models/tree.glb', position: [2, 0, -3], rotation: [0, 1.2, 0], scale: 2 }
        ],
        stages: { loop: { status: 'done' } }
      })
    }, ctxFor(dir))
    assert.equal(write.isError, undefined, write.content)
    const read = await tool('game_scene').run({ action: 'read' }, ctxFor(dir))
    const saved = JSON.parse(read.content)
    assert.equal(saved.objects.length, 2)
    assert.deepEqual(saved.objects[0].position, [0, 0, 0])
    assert.equal(saved.objects[0].scale, 1)
    assert.equal(saved.stages, undefined, 'حقول خط الإنتاج القديمة تُسقط في الصيغة القانونية')

    const badJson = await tool('game_scene').run({ action: 'write', content: '{broken' }, ctxFor(dir))
    assert.equal(badJson.isError, true)
    assert.match(badJson.content, /JSON غير صالح/)
    const escapePath = await tool('game_scene').run({
      action: 'write',
      content: JSON.stringify({ objects: [{ id: 'x', model: '../secret.glb', position: [0, 0, 0] }] })
    }, ctxFor(dir))
    assert.equal(escapePath.isError, true)
    assert.match(escapePath.content, /model يجب أن يكون مساراً نسبياً/)
    const dup = await tool('game_scene').run({
      action: 'write',
      content: JSON.stringify({ objects: [{ id: 'x', model: 'a.glb' }, { id: 'x', model: 'b.glb' }] })
    }, ctxFor(dir))
    assert.equal(dup.isError, true)
    assert.match(dup.content, /id مكرر/)
    const badVec = await tool('game_scene').run({
      action: 'write',
      content: JSON.stringify({ objects: [{ id: 'x', model: 'a.glb', position: [1, 2] }] })
    }, ctxFor(dir))
    assert.equal(badVec.isError, true)
    assert.match(badVec.content, /position يجب أن يكون/)

    writeFileSync(join(dir, '.agent', 'game.json'), '{corrupt')
    const corrupt = await tool('game_scene').run({ action: 'read' }, ctxFor(dir))
    assert.equal(corrupt.isError, true, corrupt.content)
    assert.match(corrupt.content, /تالف أو غير صالح/)
    assert.equal(readFileSync(join(dir, '.agent', 'game.json'), 'utf8'), '{corrupt')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('أدوات اللعبة مسجلتان فقط (assets/scene)، والمهارة تصف المخزون المدمج بلا خطوط إنتاج', () => {
  assert.deepEqual(gameTools.map((t) => t.name).sort(), ['game_assets', 'game_scene'])
  const skill = DEFAULT_SKILL_FILES['game-3d-pro']
  assert.ok(skill)
  for (const needle of ['game_assets', 'game_scene', 'CC0', 'SkeletonUtils', 'public/models'])
    assert.ok(skill.includes(needle), `skill missing: ${needle}`)
  assert.ok(!skill.includes('game_stage'), 'المهارة يجب ألا تذكر خط الإنتاج الملغي')
  assert.ok(!skill.includes('Engineering pipeline'), 'المهارة يجب ألا تذكر خط الإنتاج الملغي')
})
