import { arch, cpus, release, totalmem } from 'os'
import { db } from '../store/db'
import { exec } from '../util/index'

export interface Fingerprint {
  ts: number
  os: string
  arch: string
  cpu: string
  ramGB: number
  tools: Record<string, string | null>
}

const PROBES: [string, string, string[]][] = [
  ['node', 'node', ['-v']],
  ['npm', 'npm', ['-v']],
  ['pnpm', 'pnpm', ['-v']],
  ['yarn', 'yarn', ['-v']],
  ['bun', 'bun', ['-v']],
  ['python', 'python', ['--version']],
  ['py', 'py', ['-V']],
  ['pip', 'pip', ['--version']],
  ['git', 'git', ['--version']],
  ['winget', 'winget', ['--version']],
  ['pwsh', 'pwsh', ['-v']],
  ['go', 'go', ['version']],
  ['dotnet', 'dotnet', ['--version']],
  ['java', 'java', ['-version']],
  ['cargo', 'cargo', ['--version']]
]

type Identity = Omit<Fingerprint, 'ts' | 'tools'>

let identityCache: Identity | null = null

function machineIdentity(): Identity {
  if (!identityCache) {
    const list = cpus()
    identityCache = {
      os: `${process.platform} ${release()}`,
      arch: arch(),
      cpu: `${list[0]?.model ?? 'cpu'} ×${list.length}`,
      ramGB: Math.round(totalmem() / 1024 ** 3)
    }
  }
  return identityCache
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function versionToken(text: string): string {
  return text.match(/\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/)?.[0] ?? ''
}

function validFingerprint(raw: unknown): Fingerprint | undefined {
  if (!isRecord(raw)) return undefined
  const { ts, os, arch: cpuArch, cpu, ramGB, tools } = raw
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return undefined
  if (typeof os !== 'string' || typeof cpuArch !== 'string' || typeof cpu !== 'string') return undefined
  if (typeof ramGB !== 'number' || !Number.isFinite(ramGB) || ramGB < 0) return undefined
  if (!isRecord(tools) || !Object.values(tools).every((v) => v === null || typeof v === 'string')) return undefined
  const id = machineIdentity()
  if (os !== id.os || cpuArch !== id.arch || cpu !== id.cpu || ramGB !== id.ramGB) return undefined
  return { ts, os, arch: cpuArch, cpu, ramGB, tools: tools as Fingerprint['tools'] }
}

let buildInflight: Promise<Fingerprint> | null = null

export function buildFingerprint(): Promise<Fingerprint> {
  if (buildInflight) return buildInflight
  buildInflight = (async (): Promise<Fingerprint> => {
    const sh = process.platform === 'win32'
    const results = await Promise.all(
      PROBES.map(async ([key, cmd, args]) => {
        const r = await exec(cmd, args, { shell: sh, timeout: 8000 })
        const out = (r.stdout + ' ' + r.stderr).trim().split('\n')[0]?.trim()
        return [key, r.code === 0 && out ? versionToken(out) : null] as const
      })
    )
    const fp: Fingerprint = {
      ts: Date.now(),
      ...machineIdentity(),
      tools: Object.fromEntries(results)
    }
    db().put('kv', 'fingerprint', fp)
    return fp
  })().finally(() => {
    buildInflight = null
  })
  return buildInflight
}

export const cachedFingerprint = (): Fingerprint | undefined => validFingerprint(db().get('kv', 'fingerprint'))

export async function ensureFingerprint(maxAgeMs = 12 * 3600_000): Promise<Fingerprint> {
  const c = cachedFingerprint()
  const age = c ? Date.now() - c.ts : NaN
  if (c && age >= 0 && age < maxAgeMs) return c
  return buildFingerprint()
}

export function fingerprintText(fp?: Fingerprint): string {
  if (!fp || !isRecord(fp.tools)) return '(لم تُفحص البيئة بعد)'
  const entries = Object.entries(fp.tools)
  const have = entries.filter(([, v]) => typeof v === 'string').map(([k, v]) => `${k} ${versionToken(String(v))}`.trim())
  const miss = entries.filter(([, v]) => typeof v !== 'string').map(([k]) => k)
  const pwsh = typeof fp.tools.pwsh === 'string' ? versionToken(fp.tools.pwsh) : ''
  return `${String(fp.os ?? '')} ${String(fp.arch ?? '')} | ${String(fp.cpu ?? '')} | ${Number(fp.ramGB) || 0}GB RAM\nمثبّت: ${have.join(', ') || 'لا شيء'}\nغير مثبّت: ${miss.join(', ') || 'لا شيء'}\nShell الافتراضي لأوامر PowerShell: Windows PowerShell 5.1${pwsh ? ' + PowerShell ' + pwsh : ''}`
}
