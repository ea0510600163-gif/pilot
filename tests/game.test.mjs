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

await import('./helpers/electronHooks.mjs')
const { gameTools } = await import(ROOT + '/src/main/tools/game.ts')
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

test('أدوات اللعبة الست مسجلة، والمهارة تصف المحرك والمكتبة بلا خطوط إنتاج', () => {
  assert.deepEqual(gameTools.map((t) => t.name).sort(), ['game_assets', 'game_create', 'game_inspect', 'game_library', 'game_play', 'game_scene'])
  const skill = DEFAULT_SKILL_FILES['game-3d-pro']
  assert.ok(skill)
  for (const needle of ['game_create', 'game_library', 'game_inspect', 'game_play', 'game_assets', 'game_scene', 'window.__game', '.agent/assets.json'])
    assert.ok(skill.includes(needle), `skill missing: ${needle}`)
  assert.ok(!skill.includes('game_stage'), 'المهارة يجب ألا تذكر خط الإنتاج الملغي')
  assert.ok(!skill.includes('Engineering pipeline'), 'المهارة يجب ألا تذكر خط الإنتاج الملغي')
})
