import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BILLING_SITE } from '../src/shared/accountService.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const origin = BILLING_SITE.replace(/\/$/, '')
const legacyOrigin = 'https://ea0510600163-gif.github.io/pilot-billing'
const pages = 'sign-in|plans|download|terms|privacy|account|ar|guide|ar-guide'
const html = [
  'index.html', 'download.html', 'privacy.html', 'terms.html', 'sign-in.html', 'plans.html', 'account.html',
  'google3df1b5df44f969b4.html', 'ar.html', 'guide.html', 'ar-guide.html'
]
const scripts = [
  'account.js', 'agent-demo.js', 'app.js', 'auth-flow.js', 'catalog.js', 'config.js', 'download.js', 'effects.js', 'home.js',
  'sign-in.js', 'site-language.js'
]
const files = [
  ...html.map(file => ({ file, clean: true })),
  ...scripts.map(file => ({ file, clean: true })),
  { file: 'llms.txt', clean: true },
  { file: 'llms-full.txt', clean: true },
  { file: 'robots.txt', clean: true },
  { file: 'sitemap.xml', clean: true },
  { file: 'styles.css', clean: false }
]
const dist = join(root, 'dist')
mkdirSync(dist, { recursive: true })
const output = mkdtempSync(join(dist, 'pilot-pages-'))
for (const { file, clean } of files) {
  let body = readFileSync(join(root, 'billing', file), 'utf8').replaceAll(legacyOrigin, origin)
  if (clean) body = body.replace(new RegExp(`\\b(${pages})\\.html\\b`, 'g'), '$1')
  writeFileSync(join(output, file), body)
}
mkdirSync(join(output, 'assets/fonts'), { recursive: true })
copyFileSync(join(root, 'billing/favicon.ico'), join(output, 'favicon.ico'))
const assets = ['icon.png', 'favicon-48.png', 'apple-touch-icon.png', 'hero.jpg', 'pilot-windows.png', 'fonts/GEIST-OFL.txt', ...Array.from(
  readFileSync(join(output, 'styles.css'), 'utf8').matchAll(/\.\/assets\/(fonts\/[\w-]+\.woff2)/g), match => match[1]
)]
for (const asset of new Set(assets)) copyFileSync(join(root, 'billing/assets', asset), join(output, 'assets', asset))
const supabase = 'https://odtsddwvillhlzrvsvqt.supabase.co'
writeFileSync(join(output, '_headers'), `/*
  Content-Security-Policy: default-src 'self'; connect-src 'self' ${supabase} https://cloudflareinsights.com; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self' https://static.cloudflareinsights.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/sign-in
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
/account
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
/plans
  Cache-Control: no-cache
/config.js
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`)
writeFileSync(join(output, '_redirects'), '/index.html / 301\n')
writeFileSync(join(output, '404.html'), '<!DOCTYPE html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Pilot | 404</title><link rel="stylesheet" href="/styles.css"></head><body><main class="wrap"><h1>Page not found</h1><p lang="ar" dir="rtl">الصفحة غير موجودة</p><a href="/" class="button primary">Back to Pilot</a></main></body></html>')
console.log(output)
