import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { log } from '../logger'

export interface Win32WindowInfo {
  hwnd: number
  title: string
  process: string
  pid: number
  x: number
  y: number
  width: number
  height: number
  minimized: boolean
  maximized: boolean
  focused?: boolean
}

export interface Win32WindowContext {
  hwnd: number
  pid: number
  title: string
  className: string
  x: number
  y: number
  width: number
  height: number
  minimized: boolean
  visible: boolean
  focused: boolean
}

export interface Win32Classify {
  host: string
  delivery: string
  className: string
}

export interface Win32FocusResult {
  ok: boolean
  found: boolean
  focused: boolean
  activeTitle: string
  activeProc: string
}

export interface Win32UiElement {
  id: number
  role: string
  name: string
  cx: number
  cy: number
  x: number
  y: number
  width: number
  height: number
  enabled?: boolean
  invoke?: boolean
  setValue?: boolean
  readOnly?: boolean
  value?: string | null
  offscreen?: boolean
  ref?: string
  depth?: number
  focused?: boolean
  editable?: boolean
  hasMenu?: boolean
  actions?: string[]
  index?: number
  kind?: string
}

export interface Win32ElementState {
  status?: string
  found: boolean
  stale?: boolean
  matches?: number
  element?: Win32UiElement | null
}

export interface Win32DirectResult {
  status: 'invoked' | 'set' | 'unsupported' | 'ambiguous' | 'disabled' | 'readonly' | 'stale' | 'notfound' | 'timeout' | 'busy' | 'error'
  element?: Win32UiElement | null
  post?: Win32UiElement | null
  readBack?: string | null
  verified?: boolean
  matches?: number
  fgBefore?: string
  fgAfter?: string
  error?: string
}

export interface Win32HitResult {
  role: string
  name: string
  cx: number
  cy: number
  x: number
  y: number
  width: number
  height: number
}

export function windowMatchesQuery(title: string, proc: string, query: string): boolean {
  let q = String(query ?? '').trim().toLowerCase()
  if (!q) return false
  if (q.endsWith('.exe')) q = q.slice(0, -4)
  if (q === 'mspaint') q = 'paint'
  const t = String(title ?? '').toLowerCase()
  const p = String(proc ?? '').toLowerCase()
  if (p === q) return true
  if (q === 'paint' && p === 'mspaint') return true
  return t.includes(q)
}

import { PS_WORKER_SCRIPT } from './workerScript'

interface PendingReq {
  id: number
  resolve: (val: any) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class Win32Worker {
  private proc: ChildProcessWithoutNullStreams | null = null
  private readyPromise: Promise<void> | null = null
  private seq = 0
  private bootId = 0
  private callChain: Promise<unknown> = Promise.resolve()
  private inflight: PendingReq | null = null
  private buf = ''
  private scriptPath: string | null = null
  private bootErr = ''
  private bootToken = 0
  private bootReject: ((err: Error) => void) | null = null
  private booting = false
  private bootDestroyed = false

  async ensure(): Promise<void> {
    if (this.readyPromise && (this.booting || (this.proc && !this.proc.killed))) return this.readyPromise
    this.bootDestroyed = false
    this.booting = true
    this.readyPromise = (async () => {
      let lastErr: Error = new Error('تعذّر تشغيل محرك Win32')
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const token = ++this.bootToken
          try {
            await this.bootOnce(token)
            this.readyPromise = Promise.resolve()
            return
          } catch (e) {
            lastErr = e instanceof Error ? e : new Error(String(e))
            if (this.bootDestroyed) throw lastErr
          }
        }
        throw lastErr
      } finally {
        this.booting = false
      }
    })()
    return this.readyPromise
  }

  private bootOnce(token: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.bootReject = reject
      try {
        this.bootErr = ''
        const scriptPath = join(tmpdir(), `nt-studio-win32-worker-${process.pid}-${++this.bootId}-${Math.random().toString(36).slice(2, 10)}.ps1`)
        writeFileSync(scriptPath, '\uFEFF' + PS_WORKER_SCRIPT, 'utf8')
        this.scriptPath = scriptPath
        const child = spawn(
          'powershell.exe',
          ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
        )
        this.proc = child
        this.buf = ''
        let settled = false

        const bootTimer = setTimeout(() => {
          if (!settled) {
            settled = true
            if (this.proc === child) this.proc = null
            if (this.bootToken === token) this.readyPromise = null
            if (this.bootToken === token) this.bootReject = null
            reject(new Error('انتهت مهلة تشغيل محرك سطح المكتب Win32' + (this.bootErr ? `: ${this.bootErr.slice(-300)}` : '')))
            try { child.kill() } catch {}
          }
        }, 30_000)

        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          this.buf += chunk
          let idx: number
          while ((idx = this.buf.indexOf('\n')) >= 0) {
            const line = this.buf.slice(0, idx).trim()
            this.buf = this.buf.slice(idx + 1)
            if (!line || !line.startsWith('{')) continue
            try {
              const msg = JSON.parse(line)
              if (msg.ready && !settled) {
                settled = true
                if (this.bootToken === token) this.bootReject = null
                clearTimeout(bootTimer)
                resolve()
                continue
              }
              if (typeof msg.id === 'number') {
                const p = this.inflight
                if (p && msg.id === p.id) {
                  this.inflight = null
                  clearTimeout(p.timer)
                  if (msg.ok === false) p.reject(new Error(msg.error || 'فشل أمر Win32'))
                  else p.resolve(msg)
                }
              }
            } catch (e) {
              log.warn('رد غير صالح من محرك Win32', String(e))
            }
          }
        })

        child.stderr.setEncoding('utf8')
        child.stderr.on('data', (chunk: string) => {
          this.bootErr = (this.bootErr + String(chunk)).slice(-2000)
        })

        child.stdin.on('error', () => {})
        child.stdout.on('error', () => {})

        child.on('error', (e) => {
          if (!settled) {
            settled = true
            if (this.bootToken === token) this.bootReject = null
            clearTimeout(bootTimer)
            reject(e)
          }
          if (this.proc === child) {
            this.proc = null
            if (this.bootToken === token) this.readyPromise = null
            this.rejectPending('تعذّر الاتصال بمحرك Win32')
          }
        })

        child.on('exit', () => {
          const ownsCurrent = this.proc === child
          if (this.scriptPath === scriptPath) this.scriptPath = null
          try { unlinkSync(scriptPath) } catch {}
          if (ownsCurrent) {
            this.proc = null
            this.readyPromise = null
            this.rejectPending('أُغلق محرك Win32')
          }
          if (!settled) {
            settled = true
            if (this.bootToken === token) this.bootReject = null
            clearTimeout(bootTimer)
            reject(new Error('توقف محرك Win32 أثناء الإقلاع'))
          }
        })
      } catch (e) {
        if (this.bootToken === token) this.bootReject = null
        if (this.scriptPath) {
          try { unlinkSync(this.scriptPath) } catch {}
          this.scriptPath = null
        }
        this.proc = null
        this.readyPromise = null
        this.rejectPending('تعذّر تشغيل محرك Win32')
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  async call<T = any>(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 10000): Promise<T> {
    const run = this.callChain.then(() => this.callOnce<T>(cmd, payload, timeoutMs))
    this.callChain = run.then(() => undefined, () => undefined)
    return run
  }

  private async callOnce<T = any>(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 10000): Promise<T> {
    await this.ensure()
    if (!this.proc || this.proc.killed) throw new Error('محرك Win32 غير متاح')
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.inflight?.id === id) this.inflight = null
        reject(new Error(`انتهت مهلة أمر سطح المكتب (${cmd})`))
        this.scheduleProbe()
      }, timeoutMs)
      this.inflight = { id, resolve, reject, timer }
      const line = JSON.stringify({ ...payload, id, cmd }) + '\n'
      const failWrite = (e: Error) => {
        if (this.inflight?.id !== id) return
        this.inflight = null
        clearTimeout(timer)
        reject(e)
      }
      try {
        this.proc!.stdin.write(line, 'utf8', (e) => { if (e) failWrite(e) })
      } catch (e) {
        failWrite(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  private scheduleProbe(): void {
    const probe = () => this.probeOnce()
    this.callChain = this.callChain.then(probe, probe)
  }

  private async probeOnce(): Promise<void> {
    if (!this.proc || this.proc.killed) return
    const id = ++this.seq
    await new Promise<void>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout>
      const finish = (destroyWorker: boolean) => {
        if (done) return
        done = true
        if (this.inflight?.id === id) this.inflight = null
        clearTimeout(timer)
        if (destroyWorker) {
          try { this.destroy() } catch {}
        }
        resolve()
      }
      timer = setTimeout(() => finish(true), 13000)
      this.inflight = { id, resolve: () => finish(false), reject: () => finish(true), timer }
      try {
        this.proc!.stdin.write(JSON.stringify({ id, cmd: 'cursor' }) + '\n', 'utf8', (e) => { if (e) finish(true) })
      } catch {
        finish(true)
      }
    })
  }

  private rejectPending(message: string) {
    const p = this.inflight
    this.inflight = null
    if (p) {
      clearTimeout(p.timer)
      p.reject(new Error(message))
    }
  }

  private cleanupScript() {
    const f = this.scriptPath
    this.scriptPath = null
    if (f) { try { unlinkSync(f) } catch {} }
  }

  restart() {
    this.destroy()
  }

  destroy() {
    this.bootToken++
    this.bootDestroyed = true
    const bootReject = this.bootReject
    this.bootReject = null
    if (bootReject) bootReject(new Error('أُوقف محرك Win32'))
    this.rejectPending('أُوقف محرك Win32')
    this.cleanupScript()
    const child = this.proc
    this.proc = null
    this.readyPromise = null
    if (child) {
      try { child.stdin?.write('{"id":0,"cmd":"exit"}\n') } catch {}
      try { child.stdin?.end() } catch {}
      try { child.stdout?.removeAllListeners() } catch {}
      try { child.stderr?.removeAllListeners() } catch {}
      try { child.unref() } catch {}
      try { child.kill() } catch {}
    }
  }
}

export const win32Worker = new Win32Worker()
export const uiWorker = new Win32Worker()
