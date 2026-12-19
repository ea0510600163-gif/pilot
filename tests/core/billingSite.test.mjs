import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const BILLING = join(ROOT, 'billing')
const read = (name) => readFileSync(join(BILLING, name), 'utf8')
const flow = await import('../../billing/auth-flow.js')
const { BILLING_SITE, ACCOUNT_PUBLISHABLE_KEY } = await import('../../src/shared/accountService.ts')

const CODE = 'abcdefghijklmnopqrstuvwx'
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXRlc3QtdmFsdWU'
const REJECTED_KEY_MARKER = 'sb_' + 'publishable_'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
    map
  }
}

function listFiles(dir) {
  return readdirSync(dir, { recursive: true }).map((name) => join(dir, String(name))).filter((path) => statSync(path).isFile())
}

test('readAuthCallback: يقرأ code وtoken_hash وimplicit ويرفض القيم غير الصالحة', () => {
  const pkce = flow.parseAuthCallback(`https://x.test/sign-in?code=${CODE}`)
  assert.equal(pkce.code, CODE)
  assert.equal(pkce.present, true)
  assert.equal(flow.parseAuthCallback('https://x.test/sign-in?code=short').code, null)
  assert.equal(flow.parseAuthCallback('https://x.test/sign-in?code=' + 'a'.repeat(16) + '<script>').code, null)

  const otp = flow.parseAuthCallback(`https://x.test/sign-in?token_hash=${CODE}&type=magiclink`)
  assert.equal(otp.tokenHash, CODE)
  assert.equal(otp.type, 'magiclink')
  assert.equal(flow.parseAuthCallback(`https://x.test/sign-in?token_hash=${CODE}&type=recovery`).type, null)

  const implicit = flow.parseAuthCallback(`https://x.test/sign-in#access_token=${TOKEN}&refresh_token=${TOKEN}&expires_in=3600&expires_at=1900000000&type=magiclink&token_type=bearer`)
  assert.equal(implicit.accessToken, TOKEN)
  assert.equal(implicit.refreshToken, TOKEN)
  assert.equal(implicit.expiresIn, 3600)
  assert.equal(implicit.expiresAt, 1900000000)
  assert.equal(implicit.present, true)

  const failed = flow.parseAuthCallback('https://x.test/sign-in?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
  assert.equal(failed.error, 'access_denied')
  assert.equal(failed.present, true)
  assert.equal(flow.parseAuthCallback('https://x.test/sign-in?plan=plus').present, false)
})

test('withoutCallbackParams: يمسح رموز الدخول من العنوان ويحتفظ بالباقة ووسوم التطبيق', () => {
  const cleaned = flow.withoutCallbackParams(`https://x.test/sign-in?code=${CODE}&plan=plus&lang=en#desktop=1&state=${'s'.repeat(43)}&port=49152&access_token=${TOKEN}&refresh_token=${TOKEN}`)
  const url = new URL(cleaned)
  assert.equal(url.searchParams.get('code'), null)
  assert.equal(url.searchParams.get('plan'), 'plus')
  assert.equal(url.searchParams.get('lang'), 'en')
  const hash = new URLSearchParams(url.hash.slice(1))
  assert.equal(hash.get('access_token'), null)
  assert.equal(hash.get('refresh_token'), null)
  assert.equal(hash.get('desktop'), '1')
  assert.equal(hash.get('port'), '49152')
})

test('isEmail وvalidPort يرفضان المدخلات الملتبسة', () => {
  assert.equal(flow.isEmail('a@b.co'), true)
  assert.equal(flow.isEmail(' a@b.co '), false)
  assert.equal(flow.isEmail('a@b'), false)
  assert.equal(flow.isEmail('x'.repeat(250) + '@b.co'), false)
  assert.equal(flow.isEmail(null), false)
  assert.equal(flow.validPort('49152'), true)
  assert.equal(flow.validPort('0'), false)
  assert.equal(flow.validPort('70000'), false)
  assert.equal(flow.validPort('abc'), false)
})

test('sessionFromToken: يتطلب بريدًا مؤكدًا وrefresh_token ويحسب الانتهاء', () => {
  const user = { id: 'u-1', email: 'a@b.co', email_confirmed_at: '2026-01-01' }
  const ok = flow.sessionFromToken({ access_token: 'a', refresh_token: 'r', expires_in: 600, user })
  assert.equal(ok.email, 'a@b.co')
  assert.equal(ok.id, 'u-1')
  assert.ok(Math.abs(ok.expires_at - (Math.floor(Date.now() / 1000) + 600)) < 5)
  assert.equal(flow.sessionFromToken({ access_token: 'a', refresh_token: 'r', user: { ...user, email_confirmed_at: null } }), null)
  assert.equal(flow.sessionFromToken({ access_token: 'a', user }), null)
  assert.equal(flow.sessionFromToken(null), null)
})

test('restoreSession: يعيد الجلسة السارية ويجدد المنتهية ويمسح المرفوضة ويحتفظ بالمحفوظة عند انقطاع الشبكة', async () => {
  const storage = memoryStorage()
  const valid = { access_token: 'a', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, email: 'a@b.co', id: 'u-1' }
  flow.storeBrowserSession(storage, valid)
  assert.deepEqual(await flow.restoreSession(storage), valid)

  const originalFetch = globalThis.fetch
  try {
    flow.storeBrowserSession(storage, { ...valid, expires_at: Math.floor(Date.now() / 1000) - 10 })
    globalThis.fetch = async (url, options) => {
      assert.match(String(url), /grant_type=refresh_token/)
      assert.equal(JSON.parse(options.body).refresh_token, 'r')
      return Response.json({ access_token: 'a2', refresh_token: 'r2', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u-1', email: 'a@b.co', email_confirmed_at: '2026-01-01' } })
    }
    const renewed = await flow.restoreSession(storage)
    assert.equal(renewed.access_token, 'a2')
    assert.equal(flow.readBrowserSession(storage).refresh_token, 'r2')

    flow.storeBrowserSession(storage, { ...flow.readBrowserSession(storage), expires_at: Math.floor(Date.now() / 1000) - 10 })
    globalThis.fetch = async () => new Response('revoked', { status: 400 })
    assert.equal(await flow.restoreSession(storage), null)
    assert.equal(flow.readBrowserSession(storage), null)

    flow.storeBrowserSession(storage, { ...valid, expires_at: Math.floor(Date.now() / 1000) - 10 })
    globalThis.fetch = async () => { throw new TypeError('fetch failed') }
    assert.equal(await flow.restoreSession(storage), null)
    assert.equal(flow.readBrowserSession(storage).refresh_token, 'r')
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(flow.clearSessionIfUnchanged(storage, { refresh_token: 'other' }).refresh_token, 'r')
  assert.equal(flow.clearSessionIfUnchanged(storage, { refresh_token: 'r' }), null)
  assert.equal(flow.readBrowserSession(storage), null)
})

test('مفتاح API العام موحّد بين التطبيق والموقع ولا يظهر أي مفتاح آخر', () => {
  const config = read('config.js')
  assert.ok(config.includes(`PUBLISHABLE_KEY = '${ACCOUNT_PUBLISHABLE_KEY}'`))
  assert.ok(BILLING_SITE.startsWith('https://'))
  const files = listFiles(BILLING).concat(listFiles(join(ROOT, 'src', 'shared')), listFiles(join(ROOT, 'tests', 'core')))
  for (const file of files) {
    if (!/\.(js|html|mjs|ts|txt|xml)$/.test(file)) continue
    const body = readFileSync(file, 'utf8')
    assert.equal(body.includes(REJECTED_KEY_MARKER), file.endsWith('config.js'), relative(ROOT, file) + ' references the rejected publishable key')
  }
})

test('كل صفحات الموقع تحمل عنوانًا ووصفًا وكانونيكال وOpen Graph ومصادر سكربت موجودة', () => {
  const pages = readdirSync(BILLING).filter((name) => name.endsWith('.html') && name.startsWith('google') === false)
  assert.ok(pages.includes('account.html'))
  for (const page of pages) {
    const body = read('' + page)
    assert.match(body, /^ar(?:-|\.)/.test(page) ? /<html lang="ar" dir="rtl">/ : /<html lang="en" dir="ltr">/, page)
    assert.match(body, /<title>[^<]{6,}<\/title>/, page)
    assert.match(body, /<meta name="description" content="[^"]{40,}"/, page)
    assert.match(body, /<link rel="canonical" href="https:\/\/ea0510600163-gif\.github\.io\/pilot-billing\//, page)
    assert.match(body, /<meta property="og:image" content="https:\/\/ea0510600163-gif\.github\.io\/pilot-billing\/assets\/pilot-windows\.png">/, page)
    assert.match(body, /<meta name="twitter:card" content="summary_large_image">/, page)
    for (const [, src] of body.matchAll(/<script type="module" src="\.\/([\w.-]+\.js)/g)) assert.ok(existsSync(join(BILLING, src)), page + ' -> ' + src)
    for (const [, href] of body.matchAll(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)/g)) assert.ok(existsSync(join(BILLING, href)), page + ' -> ' + href)
    for (const [, target] of body.matchAll(/<a [^>]*href="\.\/([\w.-]+\.html)"/g)) assert.ok(existsSync(join(BILLING, target)), page + ' -> ' + target)
  }
  for (const page of ['sign-in.html', 'account.html']) assert.match(read(page), /<meta name="robots" content="noindex/, page)
  assert.doesNotMatch(read('index.html'), /<meta name="robots" content="noindex/)
  for (const js of readdirSync(BILLING).filter((name) => name.endsWith('.js'))) {
    for (const [, spec] of read('' + js).matchAll(/from '(\.\/[\w.-]+\.js)(?:\?v=\d+)?'/g)) assert.ok(existsSync(join(BILLING, spec)), js + ' -> ' + spec)
  }
})

test('sign-in.js يدعم كل مسارات الدخول ويحمي من إعادة الإرسال المتكررة', () => {
  const body = read('sign-in.js')
  for (const marker of ['tokenHash', 'accessToken', 'refreshToken', 'rateLimited', 'invalidEmail', 'sameBrowser', 'resendAt', 'claimWelcome', 'create_account_bridge_ticket', 'desktopState', 'launchState']) {
    assert.ok(body.includes(marker), 'sign-in.js missing ' + marker)
  }
  assert.ok(body.includes('withoutCallbackParams(location.href)'))
  assert.match(read('sign-in.html'), /id="open-account"/)
  assert.match(read('sign-in.html'), /id="auth-status"/)
  const home = read('home.js')
  assert.match(home, /token_hash/)
  assert.match(home, /access_token/)
})

test('بناء Cloudflare Pages: لا noindex عام، ولا مسارات github.io، وsitemap بروابط نظيفة', () => {
  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-pages.mjs')], { cwd: ROOT, encoding: 'utf8' }).trim().split(/\r?\n/).pop()
  const origin = BILLING_SITE.replace(/\/$/, '')
  const headers = readFileSync(join(output, '_headers'), 'utf8')
  const global = headers.split(/\n(?=\/)/)[0]
  assert.doesNotMatch(global, /X-Robots-Tag: noindex/)
  assert.match(headers, /\/sign-in\n  X-Robots-Tag: noindex/)
  assert.match(headers, /\/account\n  X-Robots-Tag: noindex/)
  assert.match(headers, /Content-Security-Policy: [^\n]*connect-src 'self' https:\/\/odtsddwvillhlzrvsvqt\.supabase\.co/)
  assert.ok(existsSync(join(output, 'account.html')))
  assert.ok(existsSync(join(output, 'auth-flow.js')))
  assert.ok(existsSync(join(output, 'google3df1b5df44f969b4.html')))
  assert.ok(existsSync(join(output, '404.html')))
  assert.match(readFileSync(join(output, '404.html'), 'utf8'), /noindex/)
  const sitemap = readFileSync(join(output, 'sitemap.xml'), 'utf8')
  assert.ok(sitemap.includes(`<loc>${origin}/plans</loc>`), sitemap)
  assert.ok(sitemap.includes(`<loc>${origin}/</loc>`))
  assert.doesNotMatch(sitemap, /\.html</)
  assert.doesNotMatch(sitemap, /github\.io/)
  assert.ok(readFileSync(join(output, 'robots.txt'), 'utf8').includes(`${origin}/sitemap.xml`))
  for (const page of ['index.html', 'plans.html', 'download.html', 'sign-in.html', 'account.html', 'privacy.html', 'terms.html']) {
    const body = readFileSync(join(output, page), 'utf8')
    assert.doesNotMatch(body, /github\.io/, page)
    assert.doesNotMatch(body, /\.html"/, page + ' keeps .html links')
  }
  assert.match(readFileSync(join(output, 'sign-in.js'), 'utf8'), /'\.\/sign-in'/u)
  assert.match(readFileSync(join(output, '_redirects'), 'utf8'), /\/index\.html \/ 301/)
})

test('annual checkout retains the chosen cycle and verifies the email before navigating', () => {
  const plans = read('app.js')
  const login = read('sign-in.js')
  assert.match(plans, /signIn\.searchParams\.set\('period', period\)/)
  assert.match(login, /plan: wantedPlan, period, lang/)
  assert.match(login, /new URLSearchParams\(\{ plan, period \}\)/)
  assert.match(plans, /hash\.get\('period'\) === 'year'/)
  assert.match(plans, /if \(plans\.length && !yearlyReady\) period = 'month'/)
  assert.doesNotMatch(plans, /autoCheckout/)
  assert.match(plans, /saved\.email !== account\.email/)
  assert.match(read('account.js'), /\/functions\/v1\/billing-wallet/)
  assert.match(read('account.html'), /id="account-refresh"/)
})

test('plan economics include payment fees once per transaction and all yearly credits', async () => {
  const { scenarios } = await import('../../scripts/pricing.mjs')
  const rows = scenarios()
  assert.equal(rows.length, 18)
  const annual = rows.filter(row => row.plan === 'Pro' && row.months === 12)
  assert.equal(annual[0].credits, 72000)
  assert.equal(annual[0].fullCost, '64.224000')
  assert.deepEqual(annual.map(row => row.profit100), ['8.070320', '7.583584', '-5.480000'])
  assert.equal(rows.filter(row => Number(row.profit100) < 0).length, 1)
})
