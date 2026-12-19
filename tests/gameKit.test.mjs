import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, relative } from 'node:path'

await import('./helpers/electronHooks.mjs')
const { inspectGlb, packGltf, parseGlb } = await import('../src/main/game/glb.ts')
const { serveGame, stopGameServers } = await import('../src/main/game/server.ts')
const { createGame, kitRoot } = await import('../src/main/game/kit.ts')
const { fetchAsset, insideRoot, readLedger, searchLibrary } = await import('../src/main/game/library.ts')
const { gameTools } = await import('../src/main/tools/game.ts')

const PNG_1PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201a5f8f0e30000000049454e44ae426082', 'hex')

function triangleGltf() {
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0])
  const buf = Buffer.from(positions.buffer)
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [1, 0, 0], scale: [2, 2, 2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: 'tex%20one.png' }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 3, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: buf.length }],
    buffers: [{ uri: `data:application/octet-stream;base64,${buf.toString('base64')}`, byteLength: buf.length }],
    animations: [{ name: 'Wave', samplers: [{ input: 0, output: 0 }], channels: [] }]
  }
}

test('packGltf embeds buffers and images into one valid GLB that inspectGlb measures', async () => {
  const requested = []
  const glb = await packGltf(triangleGltf(), async (uri) => {
    requested.push(uri)
    return PNG_1PX
  })
  assert.deepEqual(requested, ['tex one.png'])
  assert.equal(glb.readUInt32LE(0), 0x46546c67)
  assert.equal(glb.readUInt32LE(8), glb.length)
  assert.equal(glb.length % 4, 0)
  const { json, bin } = parseGlb(glb)
  assert.equal(json.buffers.length, 1)
  assert.equal(json.buffers[0].uri, undefined)
  assert.equal(json.images[0].uri, undefined)
  assert.equal(json.images[0].mimeType, 'image/png')
  const view = json.bufferViews[json.images[0].bufferView]
  assert.deepEqual(bin.subarray(view.byteOffset, view.byteOffset + view.byteLength), PNG_1PX)
  const r = inspectGlb(glb)
  assert.equal(r.triangles, 1)
  assert.equal(r.vertices, 3)
  assert.equal(r.images[0].bytes, PNG_1PX.length)
  assert.deepEqual(r.bounds.min, [1, 0, 0])
  assert.deepEqual(r.bounds.size, [4, 6, 0])
  assert.equal(r.animations[0].name, 'Wave')
})

test('parseGlb rejects files that are not GLB', () => {
  assert.throws(() => parseGlb(Buffer.from('not a glb at all, just text')), /glTF magic/)
})

test('game server serves files with game MIME types and refuses hidden or escaping paths', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pilot-game-serve-'))
  mkdirSync(join(root, '.agent'))
  mkdirSync(join(root, 'vendor'))
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>ok</title>')
  writeFileSync(join(root, 'vendor', 'rapier.wasm'), Buffer.from([0, 97, 115, 109]))
  writeFileSync(join(root, '.agent', 'memory.json'), '{"secret":true}')
  t.after(() => stopGameServers())
  const url = await serveGame(root)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(await serveGame(root), url)
  const index = await fetch(url)
  assert.equal(index.status, 200)
  assert.match(index.headers.get('content-type'), /text\/html/)
  const wasm = await fetch(url + 'vendor/rapier.wasm')
  assert.equal(wasm.headers.get('content-type'), 'application/wasm')
  assert.equal((await fetch(url + '.agent/memory.json')).status, 403)
  assert.equal((await fetch(url + '%2e%2e/%2e%2e/windows/win.ini')).status, 404)
  assert.equal((await fetch(url + 'missing.js')).status, 404)
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
})

test('createGame copies a self-contained kit whose imports all resolve, and reports failed downloads honestly', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pilot-game-create-'))
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => {
    throw new Error('offline in test')
  }
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const r = await createGame({ cwd, dir: 'game', signal: AbortSignal.timeout(60000) })
  const root = join(cwd, 'game')
  assert.equal(r.root, root)
  assert.equal(r.assets.length, 0)
  const manifest = JSON.parse(readFileSync(join(kitRoot(), 'template.json'), 'utf8'))
  assert.equal(r.failed.length, manifest.assets.length)
  assert.ok(r.failed.every((f) => /offline in test/.test(f.error)))
  for (const f of ['index.html', 'style.css', 'src/main.js', 'engine/core.js', 'vendor/three/three.module.js', 'vendor/three/three.core.js', 'vendor/three/LICENSE', 'vendor/rapier/rapier.mjs', 'vendor/rapier/LICENSE', 'vendor/three/addons/loaders/GLTFLoader.js'])
    assert.ok(existsSync(join(root, f)), `missing ${f}`)
  const importMap = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(readFileSync(join(root, 'index.html'), 'utf8'))[1]).imports
  const resolveSpecifier = (spec, from) => {
    if (spec.startsWith('.')) return join(dirname(from), spec)
    if (importMap[spec]) return join(root, importMap[spec])
    const prefix = Object.keys(importMap).find((k) => k.endsWith('/') && spec.startsWith(k))
    assert.ok(prefix, `bare import ${spec} in ${relative(root, from)} is not in the importmap`)
    return join(root, importMap[prefix], spec.slice(prefix.length))
  }
  const ours = [...readdirSync(join(root, 'engine')).map((f) => join(root, 'engine', f)), join(root, 'src', 'main.js')]
  for (const file of ours) {
    for (const m of readFileSync(file, 'utf8').matchAll(/^import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      const target = resolveSpecifier(m[1], file)
      assert.ok(existsSync(target), `${relative(root, file)} imports ${m[1]} → ${posix.normalize(relative(root, target))} which does not exist`)
    }
  }
  for (const a of ['hdri', 'hero', 'enemy', 'coin'])
    assert.match(readFileSync(join(root, 'src', 'main.js'), 'utf8'), new RegExp(`${a}: '\\./assets/`))
  await assert.rejects(createGame({ cwd, dir: 'game', signal: AbortSignal.timeout(60000) }), /already exists/)
  await assert.rejects(createGame({ cwd, dir: '../outside', signal: AbortSignal.timeout(60000) }), /escapes/)
})

test('library search reads the bundled KayKit catalog offline and fetchAsset refuses unknown ids', async () => {
  const hits = await searchLibrary({ query: 'knight', source: 'kaykit', limit: 5, signal: AbortSignal.timeout(10000) })
  assert.equal(hits[0].id, 'kaykit/adventures/knight')
  assert.equal(hits[0].kind, 'character')
  const skeletons = await searchLibrary({ query: 'skeleton', kind: 'character', source: 'kaykit', limit: 10, signal: AbortSignal.timeout(10000) })
  assert.ok(skeletons.length >= 4 && skeletons.every((h) => h.kind === 'character'))
  const cwd = mkdtempSync(join(tmpdir(), 'pilot-game-lib-'))
  await assert.rejects(fetchAsset({ cwd, gameDir: '.', id: 'kaykit/nope/nothing', resolution: '1k', signal: AbortSignal.timeout(10000) }), /unknown KayKit asset/)
  await assert.rejects(fetchAsset({ cwd, gameDir: '.', id: 'polyhaven/../../x', resolution: '1k', signal: AbortSignal.timeout(10000) }), /invalid Poly Haven id/)
  await assert.rejects(fetchAsset({ cwd, gameDir: '.', id: 'elsewhere/thing', resolution: '1k', signal: AbortSignal.timeout(10000) }), /unknown source/)
  assert.throws(() => insideRoot(cwd, '../x'), /escapes/)
  assert.deepEqual(readLedger(cwd), [])
})

test('classic scaffolds without downloads or WebGL vendors and realistic reports exact asset recovery paths', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pilot-game-templates-'))
  const realFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => {
    fetches++
    throw new Error('offline in test')
  }
  t.after(() => { globalThis.fetch = realFetch })
  const ctx = { sessionId: 'templates', signal: AbortSignal.timeout(60000), cwd: () => cwd }
  const tool = gameTools.find((x) => x.name === 'game_create')
  assert.match(JSON.stringify(await tool.run({ dir: '2d', template: 'classic' }, ctx)), /Game files created.*classic/)
  assert.equal(fetches, 0)
  assert.equal(existsSync(join(cwd, '2d', 'vendor')), false)
  assert.match(readFileSync(join(cwd, '2d', 'src', 'main.js'), 'utf8'), /getContext\('2d'\)/)
  const result = await tool.run({ dir: '3d', template: 'realistic' }, ctx)
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result), /forest_ground_04 at 1k/)
  assert.match(JSON.stringify(result), /kloofendal_48d_partly_cloudy_puresky at 2k/)
  assert.match(readFileSync(join(cwd, '3d', 'src', 'main.js'), 'utf8'), /assets\.pbrMaterial/)
})

test('game_inspect reports a real GLB written in the project and fails clearly on other files', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pilot-game-inspect-'))
  writeFileSync(join(cwd, 'tri.glb'), await packGltf(triangleGltf(), async () => PNG_1PX))
  writeFileSync(join(cwd, 'note.txt'), 'hello')
  const tool = gameTools.find((x) => x.name === 'game_inspect')
  const ctx = { sessionId: 't', signal: AbortSignal.timeout(10000), cwd: () => cwd }
  const ok = await tool.run({ path: 'tri.glb' }, ctx)
  assert.match(JSON.stringify(ok), /1 triangles/)
  assert.match(JSON.stringify(ok), /Wave/)
  assert.match(JSON.stringify(await tool.run({ path: 'note.txt' }, ctx)), /could not be read as GLB/)
  assert.match(JSON.stringify(await tool.run({ path: 'missing.glb' }, ctx)), /File not found/)
})
