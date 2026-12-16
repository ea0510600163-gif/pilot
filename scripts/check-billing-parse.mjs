import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import vm from 'node:vm'

if (!vm.SourceTextModule && !process.env.NT_BILLING_PARSE_REEXEC) {
  const res = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env: { ...process.env, NT_BILLING_PARSE_REEXEC: '1' }
  })
  process.exit(res.status ?? 1)
}

const rootDir = fileURLToPath(new URL('../billing/', import.meta.url))
const files = readdirSync(rootDir, { recursive: true }).filter((x) => x.endsWith('.js')).sort()
if (!files.length) {
  console.error('no billing .js files found under billing/ — refusing a vacuous pass')
  process.exit(1)
}

let failed = 0
for (const f of files) {
  const rel = f.split('\\').join('/')
  try {
    new vm.SourceTextModule(readFileSync(join(rootDir, f), 'utf8'))
    console.log('OK   ', rel)
  } catch (e) {
    failed++
    console.error('FAIL ', rel, '-', String(e.message).split('\n')[0])
  }
}
if (failed) {
  console.error(`${failed} billing file(s) do not parse as browser modules`)
  process.exit(1)
}
console.log('All billing files parse as browser modules')
