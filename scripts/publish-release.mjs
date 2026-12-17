import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
const owner = builder.match(/^\s*owner:\s*(\S+)/m)?.[1]
const repo = builder.match(/^\s*repo:\s*(\S+)/m)?.[1]
const local = join(root, 'release', `Pilot Setup ${version}.exe`)
const exeName = `Pilot-Setup-${version}.exe`
const api = `https://api.github.com/repos/${owner}/${repo}`

function fail(message) {
  console.error(`✖ ${message}`)
  process.exit(1)
}

function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  const res = spawnSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' })
  const found = res.stdout?.match(/^password=(.+)$/m)?.[1]
  if (!found) fail('لا يوجد رمز GitHub: عيّن GH_TOKEN أو سجّل دخول git على github.com')
  return found
}

const auth = { authorization: `Bearer ${token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }

async function gh(path, init = {}) {
  const res = await fetch(path.startsWith('http') ? path : api + path, { ...init, headers: { ...auth, ...init.headers } })
  if (res.status === 404) return null
  if (!res.ok) fail(`${init.method ?? 'GET'} ${path} → HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.status === 204 ? {} : res.json()
}

function latestYml(data) {
  const sha512 = createHash('sha512').update(data).digest('base64')
  return `version: ${version}\nfiles:\n  - url: ${exeName}\n    sha512: ${sha512}\n    size: ${data.length}\npath: ${exeName}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`
}

async function upload(release, name, body, type) {
  const existing = release.assets.find((a) => a.name === name)
  if (existing?.state === 'uploaded' && existing.size === body.length) return console.log(`✓ ${name} موجود مسبقاً`)
  if (existing) await gh(`/releases/assets/${existing.id}`, { method: 'DELETE' })
  const url = release.upload_url.replace(/\{.*\}$/, '') + `?name=${encodeURIComponent(name)}`
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, { method: 'POST', headers: { ...auth, 'content-type': type }, body }).catch((e) => ({ ok: false, status: String(e) }))
    if (res.ok) return console.log(`✓ رُفع ${name} (${(body.length / 1048576).toFixed(1)} MB)`)
    console.warn(`… فشل رفع ${name} (محاولة ${attempt}): ${res.status}`)
    const stale = (await gh(`/releases/${release.id}`)).assets.find((a) => a.name === name)
    if (stale) await gh(`/releases/assets/${stale.id}`, { method: 'DELETE' })
  }
  fail(`تعذّر رفع ${name} بعد ثلاث محاولات`)
}

function versionMigration() {
  const dir = join(root, 'supabase', 'migrations')
  const has = readdirSync(dir).some((f) => f.includes('pilot_windows_version') && readFileSync(join(dir, f), 'utf8').includes(`'${version}'`))
  if (has) return null
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const file = join(dir, `${stamp}_pilot_windows_version_${version.replace(/\./g, '')}.sql`)
  writeFileSync(file, `create or replace function public.pilot_windows_version()\nreturns text language sql stable security invoker set search_path = ''\nas $$ select '${version}'::text $$;\n\nrevoke all on function public.pilot_windows_version() from public;\ngrant execute on function public.pilot_windows_version() to anon, authenticated;\n`)
  return file
}

if (!owner || !repo) fail('electron-builder.yml لا يحدد publish.owner/repo')
if (!existsSync(local)) fail(`المثبّت غير موجود: ${local} — شغّل npm run release`)
if (Date.now() - statSync(local).mtimeMs > 6 * 3600_000) fail(`المثبّت ${local} أقدم من 6 ساعات؛ أعد البناء أولاً`)

const exe = readFileSync(local)
const blockmap = existsSync(local + '.blockmap') ? readFileSync(local + '.blockmap') : null
const release =
  (await gh(`/releases/tags/v${version}`)) ??
  (await gh('/releases', { method: 'POST', body: JSON.stringify({ tag_name: `v${version}`, name: `Pilot ${version}`, draft: false, prerelease: false }) }))

await upload(release, exeName, exe, 'application/octet-stream')
if (blockmap) await upload(release, `${exeName}.blockmap`, blockmap, 'application/octet-stream')
await upload(release, 'latest.yml', Buffer.from(latestYml(exe)), 'text/yaml')

const download = `https://github.com/${owner}/${repo}/releases/download/v${version}/${exeName}`
let head = await fetch(download, { method: 'HEAD', redirect: 'follow' })
for (let attempt = 1; !head.ok && attempt <= 12; attempt++) {
  console.warn(`… رابط التحميل لم يُتح بعد (${head.status})، انتظار 10 ثوانٍ (${attempt}/12)`)
  await new Promise((r) => setTimeout(r, 10_000))
  head = await fetch(download, { method: 'HEAD', redirect: 'follow' })
}
if (!head.ok) fail(`رابط التحميل لا يعمل بعد دقيقتين (${head.status}): ${download}`)
console.log(`✓ رابط التحميل يعمل: ${download}`)

const migration = versionMigration()
console.log(migration
  ? `→ الخطوة الأخيرة: طبّق ${migration} على Supabase (SQL Editor أو MCP apply_migration) ليتحول زر التحميل في الموقع إلى ${version}.`
  : `→ هجرة رقم الإصدار ${version} موجودة؛ تأكد أنها مطبّقة على Supabase.`)
