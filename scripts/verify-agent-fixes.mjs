import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const quick = process.argv.includes('--quick')

const testFiles = [
  'tests/core/desktopGuard.test.mjs',
  'tests/core/shellSafe.test.mjs',
  'tests/agentState.test.mjs',
  'tests/agentAccuracy.test.mjs',
  'tests/core/permission.test.mjs',
  'tests/accountSync.test.mjs',
  'tests/accountSyncSkew.test.mjs',
  'tests/batch6PermissionSymlink.test.mjs',
  'tests/toolExecutorLazy.test.mjs',
  'tests/trustedLocal.test.mjs',
  'tests/workerScriptGuard.test.mjs',
  'tests/hubDiscovery.test.mjs',
  'tests/montageFrames.test.mjs',
  'tests/dictationContract.test.mjs',
  'tests/scriptsSafety.test.mjs',
  'tests/configs.test.mjs'
]
const env = { ...process.env, ...(quick ? { NT_VERIFY_QUICK: '1' } : {}) }

const res = spawnSync(process.execPath, ['--import', './tests/register-hooks.mjs', '--test', ...testFiles], { cwd: ROOT, env, stdio: 'inherit' })
process.exit(res.status ?? 1)
