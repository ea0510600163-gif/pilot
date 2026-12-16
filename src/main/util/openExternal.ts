import { execFile, spawn } from 'child_process'
import { existsSync } from 'fs'
import { shell } from 'electron'
import { BROWSERS, type BrowserSpec } from '@shared/browsers'
import { log } from '../logger'
import { getSettings } from '../store/providers'
import { externalUrlVerdict } from './externalUrl'

const APP_PATHS = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths'
const REG_VALUE = /REG_(?:EXPAND_)?SZ\s+(.+)$/m

const pathCache = new Map<string, string | null>()

function queryRegistry(hive: 'HKCU' | 'HKLM', exe: string, view32: boolean): Promise<string | null> {
  const args = ['query', `${hive}\\${APP_PATHS}\\${exe}`, '/ve']
  if (view32) args.push('/reg:32')
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      const found = err ? null : REG_VALUE.exec(String(stdout))?.[1]?.trim().replace(/^"|"$/g, '')
      resolve(found && existsSync(found) ? found : null)
    })
  })
}

async function browserPath(spec: BrowserSpec): Promise<string | null> {
  if (pathCache.has(spec.id)) return pathCache.get(spec.id) ?? null
  let found: string | null = null
  for (const [hive, view32] of [['HKCU', false], ['HKLM', false], ['HKLM', true]] as const) {
    found = await queryRegistry(hive, spec.exe, view32)
    if (found) break
  }
  if (found) pathCache.set(spec.id, found)
  return found
}

export async function installedBrowserIds(): Promise<string[]> {
  const rows = await Promise.all(BROWSERS.map(async (b) => ((await browserPath(b)) ? b.id : null)))
  return rows.filter((id): id is string => id !== null)
}

function launch(exe: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false })
    child.once('error', (e) => resolve(String(e)))
    child.once('spawn', () => {
      child.unref()
      resolve(null)
    })
  })
}

export async function openExternalUrl(raw: string): Promise<string | null> {
  const verdict = externalUrlVerdict(raw)
  if (!verdict.ok) {
    log.warn('رُفض فتح رابط خارجي', verdict.reason)
    return `${verdict.reason}: ${raw}`
  }
  const { externalBrowser, externalBrowserPrivate } = getSettings()
  const spec = BROWSERS.find((b) => b.id === externalBrowser)
  if (spec) {
    const exe = await browserPath(spec)
    if (!exe) return `المتصفح المختار (${spec.name}) غير مثبّت أو غير مسجّل في النظام — غيّره من الإعدادات > النظام`
    const failure = await launch(exe, externalBrowserPrivate === true ? [spec.privateArg, verdict.url] : [verdict.url])
    if (failure) {
      log.warn('تعذّر تشغيل المتصفح المختار', failure)
      return `تعذّر تشغيل ${spec.name}: ${failure}`
    }
    return null
  }
  try {
    await shell.openExternal(verdict.url)
    return null
  } catch (e) {
    log.warn('تعذّر فتح رابط خارجي', String(e))
    return `تعذّر فتح الرابط: ${String(e)}`
  }
}
