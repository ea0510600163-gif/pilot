import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

test('حزمة package: سكربتات الاختبار تمر عبر register-hooks والتجاوزات مثبّتة', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts.test, /register-hooks/)
  assert.match(pkg.scripts.test, /tests\/core\//)
  assert.match(pkg.scripts['test:all'], /register-hooks/)
  assert.match(pkg.scripts['check:billing'], /check-billing-parse/)
  assert.equal(pkg.scripts['verify:agent-fixes'], 'node scripts/verify-agent-fixes.mjs')
  assert.ok(pkg.overrides.undici)
  assert.ok(pkg.overrides['node-gyp'].undici)
  assert.ok(pkg.overrides.ajv['fast-uri'])
  assert.match(pkg.engines.node, />=\s*22/)
  assert.equal(pkg.main, './out/main/index.js')
})

test('إعداد electron-vite: المداخل موجودة والخارجي الوحيد better-sqlite3', () => {
  const cfg = read('electron.vite.config.ts')
  assert.match(cfg, /external: \['better-sqlite3'\]/)
  assert.match(cfg, /gumroad-mcp/)
  assert.match(cfg, /vendor-react/)
  for (const p of ['src/main/index.ts', 'src/main/integrations/gumroadServer.ts', 'src/renderer/index.html', 'src/renderer/hud.html'])
    assert.equal(existsSync(join(ROOT, p)), true, p)
})

test('لا نسخة مولّدة ضالة من إعداد electron-vite في جذر المستودع', () => {
  const strays = readdirSync(ROOT).filter((f) => /^electron\.vite\.config\..+\.mjs$/.test(f))
  assert.deepEqual(strays, [])
})

test('إعداد electron-builder: فك ضغط sqlite وبروتوكول nt-studio وهدف نشر github', () => {
  const yml = read('electron-builder.yml')
  assert.match(yml, /asarUnpack:\s*\n\s*- "\*\*\/node_modules\/better-sqlite3\/\*\*"/)
  assert.match(yml, /schemes:\s*\n\s*- nt-studio/)
  assert.match(yml, /provider: github/)
  assert.match(yml, /@ffmpeg-installer\/win32-x64\/ffmpeg\.exe/)
  assert.match(yml, /assets\/game-stock/)
  assert.equal(existsSync(join(ROOT, 'build', 'icon.ico')), true)
  assert.equal(existsSync(join(ROOT, 'assets', 'game-stock')), true)
})

test('تكافؤ صرامة tsconfig بين العقدتين مع resolveJsonModule للويب', () => {
  const node = JSON.parse(read('tsconfig.node.json'))
  const web = JSON.parse(read('tsconfig.web.json'))
  for (const cfg of [node, web]) {
    assert.equal(cfg.compilerOptions.strict, true)
    assert.equal(cfg.compilerOptions.noUnusedLocals, true)
    assert.equal(cfg.compilerOptions.noUnusedParameters, true)
    assert.equal(cfg.compilerOptions.skipLibCheck, true)
  }
  assert.equal(web.compilerOptions.resolveJsonModule, true)
  assert.equal(node.compilerOptions.resolveJsonModule, true)
  assert.equal(web.compilerOptions.jsx, 'react-jsx')
  assert.equal(node.compilerOptions.lib.includes('DOM'), false)
})
