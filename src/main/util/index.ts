import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { realpathSync, writeFileSync, unlinkSync, existsSync } from 'fs'
import { constants as osConstants, setPriority, tmpdir } from 'os'
import { isAbsolute, join, resolve } from 'path'
import { log } from '../logger'

export function lowerProcessPriority(pid: number | undefined): void {
  if (!pid) return
  try {
    setPriority(pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') log.warn('Process priority', error)
  }
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(abortError())
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      res()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      rej(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export function abortError(): Error {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}
export const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError'

export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v) },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e) }
    )
  })
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Z0-9]|\r(?!\n)/g
export const stripAnsi = (s: string) => s.replace(ANSI, '')

export function clip(text: string, max = 24000, headRatio = 0.4): string {
  if (text.length <= max) return text
  const head = Math.floor(max * headRatio)
  const tail = max - head
  return `${text.slice(0, head)}\n\n[... ${text.length - max} حرفاً مقتطعاً ...]\n\n${text.slice(text.length - tail)}`
}

export function resolvePath(base: string, p: string): string {
  const clean = p.replace(/^["']|["']$/g, '')
  return isAbsolute(clean) ? resolve(clean) : resolve(base, clean)
}

function canonSegments(p: string): string[] | null {
  const out: string[] = []
  for (const raw of p.replace(/\\/g, '/').split('/')) {
    if (!raw) continue
    let seg = raw
    try { seg = decodeURIComponent(raw) } catch {}
    if (seg.includes('/') || seg.includes('\\') || seg.includes('\u0000')) return null
    for (;;) {
      const t = seg.replace(/ +$/, '')
      if (t === '..') return null
      const u = t.replace(/\.+$/, '').replace(/ +$/, '')
      if (u === '..') return null
      if (u === seg) break
      seg = u
    }
    if (!seg) continue
    out.push(seg)
  }
  return out
}

function canonPath(p: string): string | null {
  const segs = canonSegments(p)
  if (segs === null) return null
  const prefix = p.replace(/\\/g, '/').startsWith('/') ? '/' : ''
  const joined = prefix + segs.join('/')
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() || '/'
  if (!isAbsolute(p)) return norm(joined)
  const rootFixed = (s: string) => (/^[a-z]:$/i.test(s) ? `${s}/` : s)
  try { return norm(realpathSync(rootFixed(joined))) } catch {}
  for (let i = segs.length - 1; i >= 1; i--) {
    try {
      const head = norm(realpathSync(rootFixed(prefix + segs.slice(0, i).join('/'))))
      return `${head}/${segs.slice(i).join('/').toLowerCase()}`
    } catch {}
  }
  return norm(joined)
}

export function underDir(dir: string, cwd: string): boolean {
  const base = canonPath(dir)
  const c = canonPath(cwd)
  if (base === null || c === null) return false
  return c === base || c.startsWith(`${base}/`)
}

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}

export function windowsSystemPaths(): { temp: string; cmd: string; powershell: string; pwsh: string[] } {
  const root = process.env.SystemRoot || process.env.windir || ''
  const programDirs = [...new Set([process.env.ProgramW6432, process.env.ProgramFiles].filter((d): d is string => !!d))]
  return {
    temp: root ? join(root, 'Temp') : '',
    cmd: root ? join(root, 'System32', 'cmd.exe') : '',
    powershell: root ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '',
    pwsh: programDirs.flatMap((d) => [join(d, 'PowerShell', '7', 'pwsh.exe'), join(d, 'PowerShell', '7-preview', 'pwsh.exe')])
  }
}

function resolveWinCmd(cmd: string): string {
  if (process.platform !== 'win32') return cmd
  if (/^[A-Za-z]:[\\/]/.test(cmd) || cmd.startsWith('\\\\')) return cmd
  const sys = windowsSystemPaths()
  const low = cmd.toLowerCase().replace(/\.exe$/, '')
  const candidates = low === 'powershell' ? [sys.powershell] : low === 'pwsh' ? sys.pwsh : low === 'cmd' ? [sys.cmd] : []
  return candidates.find((p) => p && existsSync(p)) ?? cmd
}

export function exec(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number; shell?: boolean; lowPriority?: boolean } = {}
): Promise<ExecResult> {
  return new Promise((res) => {
    const realCmd = resolveWinCmd(cmd)
    const useShell = cmd === 'git' ? false : opts.shell
    const child = execFile(
      realCmd,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeout ?? 30000,
        shell: useShell,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8'
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
        res({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err ? err.message : '') })
      }
    )
    if (opts.lowPriority) child.once('spawn', () => lowerProcessPriority(child.pid))
  })
}

export const uid = (p = '') => p + randomBytes(9).toString('hex')

export function slugify(s: string): string {
  const x = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return x || 'project'
}

export function safeCommitMessage(s: string, max = 120): string {
  const cleaned = s
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[&|<>^"'`$;(){}[\]!*?~\\#%]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const out = [...cleaned].slice(0, max).join('')
  return out || 'checkpoint'
}

export function commitMessageArgs(s: string, max = 200): { args: string[]; cleanup?: () => void } {
  const trimmed = [...s.trim()].slice(0, max).join('') || 'checkpoint'
  try {
    const f = join(tmpdir(), `${uid('nt-commit-')}.txt`)
    writeFileSync(f, trimmed, 'utf8')
    return {
      args: ['-F', f],
      cleanup: () => { try { unlinkSync(f) } catch {} }
    }
  } catch {
    return { args: ['-m', safeCommitMessage(trimmed, max)] }
  }
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
