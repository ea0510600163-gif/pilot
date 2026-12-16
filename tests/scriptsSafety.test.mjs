import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { get as httpGet } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'nt-scripts-'))
const siteRoot = join(tmp, 'site')
mkdirSync(join(siteRoot, 'nested'), { recursive: true })
writeFileSync(join(siteRoot, 'index.html'), 'SITE-INDEX')
writeFileSync(join(siteRoot, 'nested', 'page.html'), 'SITE-PAGE')
writeFileSync(join(tmp, 'secret-outside.txt'), 'OUTSIDE-SECRET')
const port = 20000 + (process.pid % 25000)

const server = spawn(process.execPath, [join(ROOT, 'scripts', 'preview-server.mjs'), siteRoot, String(port)], { cwd: ROOT })
const serving = new Promise((resolvePromise, rejectPromise) => {
  const timer = setTimeout(() => rejectPromise(new Error('preview-server did not start')), 8000)
  server.stdout.setEncoding('utf8')
  server.stdout.on('data', (chunk) => {
    if (String(chunk).includes('serving')) { clearTimeout(timer); resolvePromise() }
  })
  server.once('error', (e) => { clearTimeout(timer); rejectPromise(e) })
})

after(() => {
  server.kill()
  rmSync(tmp, { recursive: true, force: true })
})

function rawGet(path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpGet({ host: '127.0.0.1', port, path }, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => resolvePromise({ status: res.statusCode, body }))
    })
    req.on('error', rejectPromise)
  })
}

test('خادم المعاينة يخدم الجذر الافتراضي النسبي بعد تثبيت المسار المطلق', async () => {
  await serving
  const index = await rawGet('/index.html')
  assert.equal(index.status, 200)
  assert.match(index.body, /SITE-INDEX/)
  const nested = await rawGet('/nested/page.html')
  assert.equal(nested.status, 200)
  assert.match(nested.body, /SITE-PAGE/)
})

test('خادم المعاينة يرفض اجتياز المسار الخام بأي صيغة', async () => {
  await serving
  for (const p of ['/../secret-outside.txt', '/%2e%2e/secret-outside.txt', '/nested/../../secret-outside.txt']) {
    const r = await rawGet(p)
    assert.notEqual(r.status, 200, p)
    assert.doesNotMatch(r.body, /OUTSIDE-SECRET/)
  }
  const backslash = await rawGet('/%2e%2e%5csecret-outside.txt')
  assert.equal(backslash.status, 403)
  assert.doesNotMatch(backslash.body, /OUTSIDE-SECRET/)
  const missing = await rawGet('/missing.txt')
  assert.equal(missing.status, 404)
})

test('خادم المعاينة لا يتبع رابطاً داخل الجذر إلى خارجه بعد التحقق الحقيقي', async () => {
  await serving
  const outsideDir = join(tmp, 'outside')
  mkdirSync(outsideDir, { recursive: true })
  writeFileSync(join(outsideDir, 'secret2.txt'), 'LINK-SECRET')
  let rawPath
  try {
    symlinkSync(outsideDir, join(siteRoot, 'linkdir'), 'junction')
    rawPath = '/linkdir/secret2.txt'
  } catch {
    symlinkSync(join(outsideDir, 'secret2.txt'), join(siteRoot, 'link.txt'), 'file')
    rawPath = '/link.txt'
  }
  const r = await rawGet(rawPath)
  assert.equal(r.status, 403)
  assert.doesNotMatch(r.body, /LINK-SECRET/)
})

test('make-ico بلا مقاسات يرفض ولا يمس ملف الخرج', () => {
  const out = join(tmp, 'empty.ico')
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'make-ico.mjs'), out], { cwd: ROOT, encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.equal(existsSync(out), false)
  const dup = spawnSync(process.execPath, [join(ROOT, 'scripts', 'make-ico.mjs'), '16', '16', out], { cwd: ROOT, encoding: 'utf8' })
  assert.notEqual(dup.status, 0)
  assert.equal(existsSync(out), false)
})

test('make-ico يكتب ICO صحيحاً من مجلد build مهما كان مجلد العمل', () => {
  const out = join(tmp, 'ok.ico')
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'make-ico.mjs'), '16', '32', out], { cwd: tmp, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const buf = readFileSync(out)
  assert.equal(buf.readUInt16LE(2), 1)
  assert.equal(buf.readUInt16LE(4), 2)
  const expected = 6 + 32 + readFileSync(join(ROOT, 'build', 'icon-16.png')).length + readFileSync(join(ROOT, 'build', 'icon-32.png')).length
  assert.equal(buf.length, expected)
})

test('فحص تحليل الفوترة يعمل بلا علم تجريبي ويغطي كل ملفات billing الحالية', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-billing-parse.mjs')], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /All billing files parse as browser modules/)
  const jsFiles = readdirSync(join(ROOT, 'billing')).filter((f) => f.endsWith('.js'))
  assert.ok(jsFiles.length > 0)
  for (const f of jsFiles) assert.match(r.stdout, new RegExp(f.replace('.', '\\.')))
  const src = readFileSync(join(ROOT, 'scripts', 'check-billing-parse.mjs'), 'utf8')
  assert.match(src, /recursive: true/)
  assert.match(src, /vacuous/)
})

test('تنزيل مخزون اللعبة محمي ضد معرّفات وأسمة غير آمنة', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'download-game-stock.mjs'), 'utf8')
  assert.match(src, /function safeModelId\(raw\) \{/)
  assert.match(src, /\.replace\(\/\[\^a-zA-Z0-9-\]\+\/g, '-'\)/)
  assert.match(src, /if \(!id \|\| id\.length > 100 \|\| \/\^\(con\|prn\|aux\|nul\|com\[1-9\]\|lpt\[1-9\]\)\$\/i\.test\(id\)\) return null/)
  assert.match(src, /if \(!safeId\) \{ console\.warn\('unsafe model id skipped:', m\.id\)/)
  assert.match(src, /seenIds\.has\(safeId\)/)
  assert.match(src, /seenIds\.add\(safeId\)/)
  assert.match(src, /modelUrl\.protocol !== 'https:'/)
  assert.match(src, /typeof m\.license !== 'string' \|\| !m\.license\.includes\('CC0'\)/)
  assert.match(src, /buf\.subarray\(0, 4\)\.toString\(\) !== 'glTF'/)
  assert.match(src, /const MAX_MODEL_BYTES = 8 \* 1024 \* 1024/)
  assert.match(src, /if \(buf\.length > MAX_MODEL_BYTES\) \{ console\.warn\('model over size cap skipped:', m\.id, buf\.length\); failed\+\+; return null \}/)
})

test('قائمة verify-agent-fixes محدّثة وتشير كلها إلى ملفات موجودة', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'verify-agent-fixes.mjs'), 'utf8')
  const files = [...src.matchAll(/'(tests\/[\w./-]+\.test\.mjs)'/g)].map((m) => m[1])
  assert.ok(files.length >= 11, `expected expanded subset, got ${files.length}`)
  for (const need of ['tests/core/permission.test.mjs', 'tests/accountSync.test.mjs', 'tests/scriptsSafety.test.mjs', 'tests/trustedLocal.test.mjs'])
    assert.ok(files.includes(need), `subset missing ${need}`)
  for (const f of files) assert.equal(existsSync(join(ROOT, f)), true, f)
})
