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
    if (s.startsWith('@shared/')) s = new URL('../../src/shared/' + s.slice('@shared/'.length) + '.ts', context.parentURL).href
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

const { siteTools } = await import(ROOT + '/src/main/tools/site.ts')

const tool = (name) => siteTools.find((t) => t.name === name)
const ctxFor = (cwd) => ({ signal: AbortSignal.timeout(5000), cwd: () => cwd })

const GOOD_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<title>منتجنا الجديد — صفحة رسمية</title>
<meta name="description" content="وصف تفصيلي للمنتج الجديد يشرح الفوائد الرئيسية والسعر وطريقة الطلب داخل المتجر الرسمي اليوم.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#123456">
<meta property="og:title" content="منتجنا الجديد">
<meta property="og:description" content="وصف المنتج">
<meta property="og:image" content="hero.webp">
<meta property="og:type" content="website">
<meta property="og:url" content="https://example.com/">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="https://example.com/">
<link rel="icon" href="favicon.svg">
<link rel="stylesheet" href="style.css">
</head>
<body>
<header><nav><a href="index.html">الرئيسية</a></nav></header>
<main>
<h1>منتجنا الجديد</h1>
<h2>المزايا</h2>
<img src="hero.webp" alt="صورة المنتج على خلفية بيضاء" width="800" height="600">
<button type="button">اطلب الآن</button>
<label for="email">البريد الإلكتروني</label>
<input id="email" type="email">
</main>
<footer>حقوق النشر</footer>
<script src="app.js"></script>
</body>
</html>
`

function fixture(html = GOOD_HTML) {
  const dir = mkdtempSync(join(tmpdir(), 'nt-site-'))
  writeFileSync(join(dir, 'index.html'), html)
  writeFileSync(join(dir, 'favicon.svg'), '<svg></svg>')
  writeFileSync(join(dir, 'style.css'), 'body{}')
  writeFileSync(join(dir, 'app.js'), 'void 0')
  writeFileSync(join(dir, 'hero.webp'), Buffer.alloc(64))
  return dir
}

test('site_audit: صفحة عربية سليمة تجتاز الفحوص الأساسية بلا ❌ وبعدّادات ملخص', async () => {
  const dir = fixture()
  try {
    const r = await tool('site_audit').run({}, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /✅ إعلان/)
    assert.match(r.content, /✅ عنوان الصفحة/)
    assert.match(r.content, /✅ وصف meta description/)
    assert.match(r.content, /✅ إعداد العرض viewport موجود ولا يمنع التكبير/)
    assert.match(r.content, /lang=ar/)
    assert.match(r.content, /dir=rtl/)
    assert.match(r.content, /✅ Open Graph كاملة/)
    assert.match(r.content, /✅ أيقونة favicon موجودة على القرص/)
    assert.match(r.content, /عدد <h1>: 1/)
    assert.match(r.content, /بلا alt: 0/)
    assert.match(r.content, /❌ 0 فاشل/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site_audit: وسوم معلّقة وقيم فارغة ومنع التكبير وتضارب اللغة مرفوضة لا ناجحة شكلاً', async () => {
  const broken = `<!doctype html>
<html lang="ar" dir="ltr">
<head>
<meta charset="utf-8">
<title></title>
<!-- <meta name="description" content="وصف معلّق لا يظهر للمتصفح أبداً مهما طال هذا النص هنا"> -->
<meta name="viewport" content="width=device-width, maximum-scale=1">
<meta name="theme-color" content="#12345">
</head>
<body>
<main><h1>أ</h1><h3>قفزة</h3>
<img src="missing.webp">
<span id="x"></span><span id="x"></span>
<input type="text">
</main>
</body>
</html>
`
  const dir = fixture(broken)
  try {
    const r = await tool('site_audit').run({}, ctxFor(dir))
    assert.equal(r.isError, undefined, r.content)
    assert.match(r.content, /❌ عنوان الصفحة <title> ناقص أو فارغ/)
    assert.match(r.content, /❌ وصف meta description ناقص/)
    assert.match(r.content, /❌ viewport يمنع التكبير/)
    assert.match(r.content, /⚠️ lang=ar لغة يمين-ليسار مع dir=ltr/)
    assert.match(r.content, /❌ theme-color=#12345/)
    assert.match(r.content, /❌ صور <img>: 1 — بلا alt: 1/)
    assert.match(r.content, /❌ مراجع محلية مكسورة \(1\): missing\.webp/)
    assert.match(r.content, /❌ معرّفات id مكررة: 1/)
    assert.match(r.content, /❌ حقول إدخال\/اختيار: 1/)
    assert.match(r.content, /⚠️ قفزات في ترتيب العناوين/)
    assert.match(r.content, /❌ [1-9]\d* فاشل/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site_audit: يرفض الهروب خارج المشروع والمسار غير الملف وغير HTML، ويدقق ناتج البناء dist', async () => {
  const dir = fixture()
  try {
    const escape = await tool('site_audit').run({ path: '../outside.html' }, ctxFor(dir))
    assert.equal(escape.isError, true)
    assert.match(escape.content, /خارج المشروع/)
    const missing = await tool('site_audit').run({ path: 'nope.html' }, ctxFor(dir))
    assert.equal(missing.isError, true)
    assert.match(missing.content, /غير موجود/)
    writeFileSync(join(dir, 'notes.txt'), 'x')
    const txt = await tool('site_audit').run({ path: 'notes.txt' }, ctxFor(dir))
    assert.equal(txt.isError, true)
    assert.match(txt.content, /ليس ملف HTML/)
    mkdirSync(join(dir, 'dist'), { recursive: true })
    writeFileSync(join(dir, 'dist', 'index.html'), GOOD_HTML.replaceAll('hero.webp', '../hero.webp').replaceAll('favicon.svg', '../favicon.svg').replaceAll('style.css', '../style.css').replaceAll('app.js', '../app.js'))
    const built = await tool('site_audit').run({ path: 'dist/index.html' }, ctxFor(dir))
    assert.equal(built.isError, undefined, built.content)
    assert.match(built.content, /تدقيق: .*dist/)
    assert.match(built.content, /❌ 0 فاشل/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site_tokens: كتابة سليمة تُزيل تكرار الألوان والخطوط وتُحفظ بميزانيات واتجاه، والقراءة تعيدها', async () => {
  const dir = fixture()
  try {
    const missing = await tool('site_tokens').run({ action: 'read' }, ctxFor(dir))
    assert.equal(missing.isError, undefined, missing.content)
    assert.match(missing.content, /لا يوجد ملف رموز موقع بعد/)
    const write = await tool('site_tokens').run(
      {
        action: 'write',
        content: JSON.stringify({
          colors: ['#123456', '#abcdef', '#123456'],
          fonts: ['IBM Plex Sans Arabic', 'IBM Plex Sans Arabic', 'Inter'],
          mode: 'dark',
          dir: 'rtl',
          lang: 'ar',
          breakpoints: { sm: '640px', md: 768 },
          budgets: { lcpMs: 2500, inpMs: 200, cls: 0.1, maxImageKb: 200 }
        })
      },
      ctxFor(dir)
    )
    assert.equal(write.isError, undefined, write.content)
    assert.match(write.content, /ألوان: 2، خطوط: 2، وضع: dark، اتجاه: rtl/)
    const state = JSON.parse(readFileSync(join(dir, '.agent', 'site.json'), 'utf8'))
    assert.deepEqual(state.colors, ['#123456', '#abcdef'])
    assert.deepEqual(state.fonts, ['IBM Plex Sans Arabic', 'Inter'])
    assert.equal(state.budgets.cls, 0.1)
    const read = await tool('site_tokens').run({ action: 'read' }, ctxFor(dir))
    assert.equal(read.isError, undefined, read.content)
    assert.equal(JSON.parse(read.content).mode, 'dark')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site_tokens: يرفض طول لون خاطئ وmode ومفتاحاً مجهولاً وميزانية cls مستحيلة وحقولاً فارغة', async () => {
  const dir = fixture()
  try {
    const badHex = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['#12345'] }) }, ctxFor(dir))
    assert.equal(badHex.isError, true)
    assert.match(badHex.content, /سداسية صحيحة الطول/)
    const badMode = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['#fff'], mode: 'neon' }) }, ctxFor(dir))
    assert.equal(badMode.isError, true)
    assert.match(badMode.content, /mode يجب أن يكون dark أو light/)
    const unknown = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['#fff'], sparkle: true }) }, ctxFor(dir))
    assert.equal(unknown.isError, true)
    assert.match(unknown.content, /مفاتيح غير معروفة/)
    const badCls = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['#fff'], budgets: { cls: 2 } }) }, ctxFor(dir))
    assert.equal(badCls.isError, true)
    assert.match(badCls.content, /cls يجب ألا تتجاوز 1/)
    const empty = await tool('site_tokens').run({ action: 'write', content: '{}' }, ctxFor(dir))
    assert.equal(empty.isError, true)
    assert.match(empty.content, /فارغة/)
    assert.equal(existsSync(join(dir, '.agent', 'site.json')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site_tokens: ملف تالف يُقرأ كخطأ صريح لا يُكتب فوقه بالقراءة، والكتابة تصلحه', async () => {
  const dir = fixture()
  try {
    mkdirSync(join(dir, '.agent'), { recursive: true })
    const target = join(dir, '.agent', 'site.json')
    writeFileSync(target, '{broken')
    const read = await tool('site_tokens').run({ action: 'read' }, ctxFor(dir))
    assert.equal(read.isError, true)
    assert.match(read.content, /تالف/)
    assert.equal(readFileSync(target, 'utf8'), '{broken')
    const invalidShape = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['red'] }) }, ctxFor(dir))
    assert.equal(invalidShape.isError, true)
    const repair = await tool('site_tokens').run({ action: 'write', content: JSON.stringify({ colors: ['#000000'] }) }, ctxFor(dir))
    assert.equal(repair.isError, undefined, repair.content)
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).colors[0], '#000000')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
