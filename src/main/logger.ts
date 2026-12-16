import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'

const secrets = new Set<string>()
const MAX_SECRETS = 512
export const registerSecret = (s: string) => {
  if (!s || s.length <= 8) return
  secrets.add(s)
  while (secrets.size > MAX_SECRETS) {
    const oldest = secrets.values().next().value
    if (oldest === undefined) break
    secrets.delete(oldest)
  }
}

export function redact(text: string): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join('[redacted]')
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
  out = out.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization|ticket|token|secret)\s*[:=]\s*)("[^"]*"|\S+)/gi, '$1[redacted]')
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]')
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]')
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
  out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[redacted]')
  return out
}

let dir = ''
let stdout = false
const MAX = 2 * 1024 * 1024
const MAX_LINE = 16 * 1024
let writeCounter = 0

export function initLogger(userData: string, packaged: boolean): void {
  dir = join(userData, 'logs')
  stdout = !packaged
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    try { process.stderr.write(`logger init failed: ${String(e)}\n`) } catch {}
  }
}

function file() {
  if (!dir) return null
  const f = join(dir, 'app.log')
  writeCounter++
  if (writeCounter % 50 === 0) {
    try {
      if (existsSync(f) && statSync(f).size > MAX) {
        for (let i = 3; i >= 1; i--) {
          const from = i === 1 ? f : join(dir, `app.${i - 1}.log`)
          const to = join(dir, `app.${i}.log`)
          if (existsSync(to) && i === 3) unlinkSync(to)
          if (existsSync(from)) renameSync(from, to)
        }
      }
    } catch {}
  }
  return f
}

function writeStdout(line: string) {
  try { process.stdout.write(line) } catch {}
}

function write(level: string, msg: string, extra?: unknown) {
  const rawLine = `${new Date().toISOString()} [${level}] ${redact(msg)}${extra !== undefined ? ' ' + redact(safeJson(extra)) : ''}\n`
  const line = rawLine.length > MAX_LINE ? `${rawLine.slice(0, MAX_LINE)}…\n` : rawLine
  const f = file()
  if (f) { try { appendFileSync(f, line) } catch {} }
  if (stdout) writeStdout(line)
}

const safeJson = (x: unknown) => {
  try {
    if (typeof x === 'string') return x
    if (x instanceof Error) return x.stack ?? x.message
    return JSON.stringify(x)
  } catch {
    return String(x)
  }
}

export const log = {
  info: (m: string, x?: unknown) => write('info', m, x),
  warn: (m: string, x?: unknown) => write('warn', m, x),
  error: (m: string, x?: unknown) => write('error', m, x)
}
