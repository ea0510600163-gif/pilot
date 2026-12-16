import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('../..', import.meta.url).href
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

const { appTools } = await import(ROOT + '/src/main/tools/app.ts')

const tool = (name) => appTools.find((t) => t.name === name)
const ctxFor = (cwd) => ({ signal: AbortSignal.timeout(60000), cwd: () => cwd })

function fixture(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nt-app-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content)
  }
  return dir
}

const FLUTTER_FULL = {
  'pubspec.yaml': 'name: demo\n',
  'lib/main.dart': 'void main() {}\n',
  'ios/Podfile': "platform :ios, '13.0'\n",
  'ios/Runner/AppDelegate.swift': 'import UIKit\n',
  'android/build.gradle': '// root\n',
  'android/app/build.gradle.kts': '// app\n',
  'web/index.html': '<!doctype html>\n'
}

test('app_targets: مجلد فارغ لا يدّعي أي منصة مكتشفة', async () => {
  const dir = fixture()
  try {
    const r = await tool('app_targets').run({}, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.doesNotMatch(r.content, /^✅/m)
    assert.match(r.content, /⬜ iOS: غير مُعدّ/)
    assert.match(r.content, /⬜ Android: غير مُعدّ/)
    assert.match(r.content, /⬜ Windows: غير مُعدّ/)
    assert.match(r.content, /⬜ Web: غير مُعدّ/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('app_targets: pubspec.yaml وحده جزئي لا مكتشف — بلا مجلدات منصات مولّدة', async () => {
  const dir = fixture({ 'pubspec.yaml': 'name: demo\n', 'lib/main.dart': 'void main() {}\n' })
  try {
    const r = await tool('app_targets').run({}, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /⚠️ iOS: جزئي/)
    assert.match(r.content, /⚠️ Android: جزئي/)
    assert.doesNotMatch(r.content, /^✅ iOS/m)
    assert.doesNotMatch(r.content, /^✅ Android/m)
    assert.match(r.content, /Flutter: pubspec\.yaml/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('app_targets: مشروع Flutter كامل الملفات يُكتشف iOS وAndroid وWeb بأدلته وWindows غير مُعدّ', async () => {
  const dir = fixture(FLUTTER_FULL)
  try {
    const r = await tool('app_targets').run({}, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /✅ iOS: مكتشف — Flutter، دليل الملفات: ios\/Podfile/)
    assert.match(r.content, /✅ Android: مكتشف — Flutter، دليل الملفات: android\/app\/build\.gradle\.kts/)
    assert.match(r.content, /✅ Web: مكتشف/)
    assert.match(r.content, /⬜ Windows: غير مُعدّ/)
    assert.match(r.content, /Xcode: غير متاح على هذا الجهاز/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('app_targets: يرفض الهروب خارج المشروع والملف والمجلد الغائب، ويكشف مشروعاً في مجلد فرعي', async () => {
  const dir = fixture({ ...FLUTTER_FULL })
  try {
    const escape = await tool('app_targets').run({ path: '../outside' }, ctxFor(dir))
    assert.equal(escape.isError, true)
    assert.match(escape.content, /خارج المشروع/)
    const missing = await tool('app_targets').run({ path: 'nope' }, ctxFor(dir))
    assert.equal(missing.isError, true)
    assert.match(missing.content, /غير موجود/)
    const file = await tool('app_targets').run({ path: 'pubspec.yaml' }, ctxFor(dir))
    assert.equal(file.isError, true)
    assert.match(file.content, /ليس مجلداً/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const sub = fixture(Object.fromEntries(Object.entries(FLUTTER_FULL).map(([k, v]) => [`apps/mobile/${k}`, v])))
  try {
    const r = await tool('app_targets').run({ path: 'apps/mobile' }, ctxFor(sub))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /✅ iOS: مكتشف/)
    assert.match(r.content, /✅ Android: مكتشف/)
  } finally {
    rmSync(sub, { recursive: true, force: true })
  }
})

test('app_targets: Electron بلا نقطة دخول جزئي ومعها مكتشف، وTauri بـ tauri.conf.json مكتشف', async () => {
  const bare = fixture({ 'package.json': JSON.stringify({ devDependencies: { electron: '^30.0.0' } }) })
  try {
    const r = await tool('app_targets').run({}, ctxFor(bare))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /⚠️ Windows: جزئي/)
    assert.doesNotMatch(r.content, /^✅ Windows/m)
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
  const electron = fixture({
    'package.json': JSON.stringify({ devDependencies: { electron: '^30.0.0' }, main: 'electron/main.js' }),
    'electron/main.js': 'const { app } = require("electron")\n'
  })
  try {
    const r = await tool('app_targets').run({}, ctxFor(electron))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /✅ Windows: مكتشف — دليل الملفات: electron\/main\.js/)
  } finally {
    rmSync(electron, { recursive: true, force: true })
  }
  const tauri = fixture({ 'src-tauri/tauri.conf.json': '{}\n', 'src-tauri/Cargo.toml': '[package]\n' })
  try {
    const r = await tool('app_targets').run({}, ctxFor(tauri))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /✅ Windows: مكتشف — دليل الملفات: src-tauri\/tauri\.conf\.json/)
  } finally {
    rmSync(tauri, { recursive: true, force: true })
  }
})

test('app_config: كتابة سليمة تُزيل تكرار المنصات وتُطبع التوقيع، والقراءة تعيدها', async () => {
  const dir = fixture()
  try {
    const write = await tool('app_config').run(
      {
        action: 'write',
        content: JSON.stringify({
          name: '  متجرنا  ',
          platforms: ['ios', 'ios', 'android'],
          bundleId: 'com.example.shop',
          packageName: 'com.example.shop',
          signing: { ios: 'missing', android: 'ready' }
        })
      },
      ctxFor(dir)
    )
    assert.equal(write.isError, undefined, write.content)
    assert.match(write.content, /المنصات: ios, android/)
    assert.match(write.content, /التوقيع: ios=missing، android=ready/)
    const state = JSON.parse(readFileSync(join(dir, '.agent', 'app.json'), 'utf8'))
    assert.deepEqual(state.platforms, ['ios', 'android'])
    assert.equal(state.name, 'متجرنا')
    const read = await tool('app_config').run({ action: 'read' }, ctxFor(dir))
    assert.equal(read.isError, undefined, read.content)
    assert.equal(JSON.parse(read.content).bundleId, 'com.example.shop')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('app_config: يرفض مفتاحاً مجهولاً ومعرّفات فاسدة وتوقيعاً مدّعى ومنصة وهمية والفراغ — ولا يكتب ملفاً', async () => {
  const dir = fixture()
  try {
    const cases = [
      [{ sparkle: true }, /مفاتيح غير معروفة/],
      [{ bundleId: 'not a bundle' }, /bundleId/],
      [{ packageName: 'Com.Example.App' }, /packageName/],
      [{ signing: { ios: 'store-ready' } }, /missing أو ready/],
      [{ signing: { mars: 'ready' } }, /مفتاح توقيع غير معروف/],
      [{ platforms: ['mars'] }, /platforms/],
      [{}, /فارغ/]
    ]
    for (const [obj, re] of cases) {
      const r = await tool('app_config').run({ action: 'write', content: JSON.stringify(obj) }, ctxFor(dir))
      assert.equal(r.isError, true, JSON.stringify(obj))
      assert.match(r.content, re)
    }
    assert.equal(existsSync(join(dir, '.agent', 'app.json')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('app_config: ملف تالف يُقرأ خطأً صريحاً وapp_targets يُبلّغ عنه، والكتابة تصلحه', async () => {
  const dir = fixture()
  try {
    mkdirSync(join(dir, '.agent'), { recursive: true })
    const target = join(dir, '.agent', 'app.json')
    writeFileSync(target, '{broken')
    const read = await tool('app_config').run({ action: 'read' }, ctxFor(dir))
    assert.equal(read.isError, true)
    assert.match(read.content, /تالف/)
    assert.equal(readFileSync(target, 'utf8'), '{broken')
    const targets = await tool('app_targets').run({}, ctxFor(dir))
    assert.equal(targets.isError, undefined, targets.content)
    assert.match(targets.content, /تالف/)
    const write = await tool('app_config').run(
      { action: 'write', content: JSON.stringify({ platforms: ['web'], signing: { web: 'missing' } }) },
      ctxFor(dir)
    )
    assert.equal(write.isError, undefined, write.content)
    const after = await tool('app_targets').run({}, ctxFor(dir))
    assert.match(after.content, /⚠️ Web: مُعدّ في \.agent\/app\.json فقط دون ملفات دالة/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
