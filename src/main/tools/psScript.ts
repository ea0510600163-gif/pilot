import { spawn } from 'child_process'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { windowsSystemPaths } from '../util/index'

const NON_ASCII_RE = /[^\x00-\x7F]/
const ASCII_PATH_RE = /^[\x20-\x7E]*$/

const isAsciiPath = (p: string): boolean => ASCII_PATH_RE.test(String(p ?? ''))

export function needsScriptFile(command: string): boolean {
  const cmd = String(command ?? '')
  if (cmd.length > 8000) return true
  if (/[\r\n]/.test(cmd)) return true
  if (NON_ASCII_RE.test(cmd)) return true
  if ((cmd.match(/"/g) ?? []).length >= 2) return true
  if (/@'|@"/.test(cmd)) return true
  return false
}

export function scriptPrelude(): string {
  return [
    '$ErrorActionPreference = "Continue"',
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    "$PSDefaultParameterValues['*:Encoding'] = 'utf8'",
    '$env:PYTHONIOENCODING = "utf-8"',
    '$env:PYTHONUTF8 = "1"',
    'try { & chcp.com 65001 > $null } catch { }',
    "$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path",
    '$ProgressPreference = "SilentlyContinue"'
  ].join('\n')
}

export function killTree(pid: number) {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      tk.on('error', () => {})
      tk.unref()
    } else process.kill(-pid, 'SIGKILL')
  } catch {
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
}

interface PowerShellChoice {
  file: string
  switches: string[]
  pwsh: boolean
}

function resolveWindowsPowerShell(): PowerShellChoice {
  const sys = windowsSystemPaths()
  const switches = ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass']
  const pwsh = sys.pwsh.find((p) => existsSync(p))
  if (pwsh) return { file: pwsh, switches, pwsh: true }
  return { file: sys.powershell && existsSync(sys.powershell) ? sys.powershell : 'powershell.exe', switches, pwsh: false }
}

export function shellFacts(commandTimeoutSec: number): string {
  const sh = resolveWindowsPowerShell()
  const dialect = sh.pwsh
    ? `run_command shell: PowerShell 7 (${sh.file}). ";" chains statements; "&&" / "||" run the next command only after the previous native command succeeded / failed.`
    : `run_command shell: Windows PowerShell 5.1 (${sh.file}); PowerShell 7 is not installed in its standard folder. PowerShell 7 syntax — "&&" / "||" chains, the ternary "a ? b : c", "??", ForEach-Object -Parallel — does not parse in 5.1: ";" chains statements and "if ($LASTEXITCODE -eq 0) { … }" gates on success. Double quotes embedded in an argument passed to a native program (python -c, node -e, a JSON argument) are stripped before the program receives them, so inline code containing quotes arrives altered; the same code saved with write_file and run as a file arrives intact.`
  return `${dialect} Every call is a fresh process that starts in the bound project folder (or the workspace root when none is bound), so variables, functions and cd from an earlier call are gone; file tools resolve relative paths from the same folder. Commands containing quotes, line breaks or non-ASCII text run from a UTF-8 script file, so Arabic text and paths pass intact. A chained command reports the exit code of its last native command. Foreground calls are stopped at timeout_sec (default ${commandTimeoutSec}s, at most 1800s); servers and watchers run with background=true.`
}

function writableDir(dir: string): boolean {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const probe = join(dir, `nt-probe-${process.pid}-${Date.now()}.tmp`)
    writeFileSync(probe, 'ok', 'utf8')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function pickAsciiTempDir(preferred?: string): string {
  const base = preferred || tmpdir()
  if (isAsciiPath(base) && writableDir(base)) return base
  const systemTemp = windowsSystemPaths().temp
  if (systemTemp && writableDir(systemTemp)) return systemTemp
  return base
}

interface ShellPlan {
  file: string
  args: string[]
  cleanup?: () => void
  usedScriptFile: boolean
}

let scriptSeq = 0

export function buildShellPlan(command: string, opts: { platform?: NodeJS.Platform; tmpDir?: string } = {}): ShellPlan {
  const platform = opts.platform ?? process.platform
  const cmd = String(command ?? '')
  if (platform !== 'win32') return { file: 'bash', args: ['-lc', cmd], usedScriptFile: false }

  const sh = resolveWindowsPowerShell()

  const exitGuard = 'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\nif (-not $?) { exit 1 }'
  const body = `${scriptPrelude()}\n${cmd}\n${exitGuard}\n`
  if (needsScriptFile(cmd)) {
    let scriptPath = ''
    try {
      const dir = pickAsciiTempDir(opts.tmpDir)
      scriptPath = join(dir, `nt-cmd-${process.pid}-${++scriptSeq}-${Date.now().toString(36)}.ps1`)
      writeFileSync(scriptPath, '\uFEFF' + body, 'utf8')
      return {
        file: sh.file,
        args: [...sh.switches, '-File', scriptPath],
        usedScriptFile: true,
        cleanup: () => {
          try {
            unlinkSync(scriptPath)
          } catch {}
        }
      }
    } catch (e) {
      if (scriptPath) {
        try { unlinkSync(scriptPath) } catch {}
      }
      throw new Error(`تعذّر إنشاء ملف السكربت المؤقت المطلوب لتشغيل الأمر بأمان: ${(e as Error).message}`)
    }
  }
  return { file: sh.file, args: [...sh.switches, '-Command', body], usedScriptFile: false }
}

export function decodeConsoleText(buf: Buffer | string): string {
  if (typeof buf === 'string') return buf
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    const legacy = new TextDecoder('windows-1256').decode(buf)
    const bad = (s: string) => (s.match(/\uFFFD/g) ?? []).length
    return bad(legacy) < bad(utf8) ? legacy : utf8
  } catch {
    return utf8
  }
}

interface SafeRunResult {
  code: number
  stdout: string
  stderr: string
  usedScriptFile: boolean
}

const MAX_STREAM_BYTES = 4_000_000

export function runShell(
  command: string,
  opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string>; platform?: NodeJS.Platform } = {}
): Promise<SafeRunResult> {
  let plan: ShellPlan
  try {
    plan = buildShellPlan(command, { platform: opts.platform })
  } catch (e) {
    return Promise.resolve({ code: 1, stdout: '', stderr: (e as Error).message, usedScriptFile: true })
  }
  return new Promise((resolve) => {
    const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...(opts.env ?? {}) } as Record<string, string>
    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let outTrunc = false
    let errTrunc = false
    const outText = () => decodeConsoleText(Buffer.concat(out)) + (outTrunc ? '\n[... output truncated at 4000000 bytes ...]' : '')
    const errText = () => decodeConsoleText(Buffer.concat(err)) + (errTrunc ? '\n[... output truncated at 4000000 bytes ...]' : '')
    let child: ReturnType<typeof spawn> | null = null
    let settled = false
    const finish = (code: number, stdout: string, stderr: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      plan.cleanup?.()
      resolve({ code, stdout, stderr, usedScriptFile: plan.usedScriptFile })
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      child = spawn(plan.file, plan.args, { cwd: opts.cwd, env, windowsHide: true })
    } catch (e) {
      return finish(1, '', `تعذّر تشغيل الأوامر: ${(e as Error).message}`)
    }
    const cap = (list: Buffer[], d: Buffer, get: () => number, set: (n: number) => void, mark: () => void) => {
      const room = MAX_STREAM_BYTES - get()
      if (room <= 0) { mark(); return }
      if (d.length <= room) { list.push(d); set(get() + d.length) }
      else { list.push(d.subarray(0, room)); set(MAX_STREAM_BYTES); mark() }
    }
    child.stdout?.on('data', (d: Buffer) => cap(out, d, () => outBytes, (n) => { outBytes = n }, () => { outTrunc = true }))
    child.stderr?.on('data', (d: Buffer) => cap(err, d, () => errBytes, (n) => { errBytes = n }, () => { errTrunc = true }))
    child.on('error', (e) => finish(1, outText(), `تعذّر تشغيل الأوامر: ${e.message}`))
    child.on('close', (code: number | null) => finish(code ?? 1, outText(), errText()))
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (child?.pid) killTree(child.pid)
        else { try { child?.kill() } catch {} }
        finish(124, outText(), `انتهت المهلة (${opts.timeoutMs}ms) — أُوقف الأمر.`)
      }, opts.timeoutMs)
    }
  })
}
