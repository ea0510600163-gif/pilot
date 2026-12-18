import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NT_DB_TEST_DIR ??= mkdtempSync(join(tmpdir(), 'nt-test-db-'))

const stub = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), format: 'module', shortCircuit: true })
const ELECTRON_STUB = `
export const app = { getPath: () => process.env.NT_DB_TEST_DIR, getAppPath: () => process.env.NT_DB_TEST_DIR, isPackaged: false, getPreferredSystemLanguages: () => ['en-US'], getLocale: () => 'en-US' }
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s), 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') }
export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
export const shell = { openExternal: async () => {}, openPath: async () => '' }
export class BrowserWindow { static getAllWindows() { return [] } }
export const session = { fromPartition: () => ({ cookies: { get: async () => [], flushStore: async () => {} }, clearStorageData: async () => {} }), defaultSession: { cookies: { get: async () => [], flushStore: async () => {} } } }
export const ipcMain = { handle: () => {}, on: () => {}, once: () => {} }
export const nativeImage = { createFromPath: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) }
export const screen = { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 }, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [] }
export const globalShortcut = { register: () => true, unregisterAll: () => {} }
export class Tray { constructor() {} setToolTip() {} setContextMenu() {} on() {} destroy() {} }
export const Menu = { buildFromTemplate: () => ({}) }
export const systemPreferences = { getUserDefault: () => null, setUserDefault: () => {}, getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true }
export const clipboard = { readText: () => '', writeText: () => {}, readImage: () => ({ isEmpty: () => true }) }
export const powerMonitor = { on: () => {}, once: () => {} }
export const net = { request: () => ({ on() {}, write() {}, end() {} }) }
export const protocol = { registerSchemesAsPrivileged: () => {}, handle: () => {} }
export const utilityProcess = { fork: () => ({ on() {}, postMessage() {}, kill() {} }) }
export const crashReporter = { start: () => {} }
export const desktopCapturer = { getSources: async () => [] }
export class WebContentsView { constructor() { this.webContents = { on() {}, once() {}, session: {} } } setBounds() {} }
export default { app, safeStorage, dialog, shell, BrowserWindow, session, ipcMain, nativeImage, screen, globalShortcut, Tray, Menu, WebContentsView, systemPreferences, clipboard, powerMonitor, net, protocol, utilityProcess, crashReporter, desktopCapturer }
`

const { registerHooks } = await import('node:module')
const ROOT = new URL('../..', import.meta.url).href
const TYPE_ONLY = new Set(['Tool', 'ToolContext', 'ToolResult', 'Settings', 'ProjectInfo', 'ModelInfo', 'TodoItem', 'FileDiff', 'ImageData', 'Phase', 'Block', 'Msg', 'LlmResult', 'ToolSchema', 'ResolvedTarget'])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return stub(ELECTRON_STUB)
    let s = specifier
    if (s.startsWith('@shared/')) s = ROOT + '/src/shared/' + s.slice('@shared/'.length) + '.ts'
    else if (s.startsWith('.') && !/\.(ts|mjs|js|json|cjs)$/.test(s)) s = new URL(s + '.ts', context.parentURL).href
    return nextResolve(s, context)
  },
  load(url, context, nextLoad) {
    const r = nextLoad(url, context)
    const raw = r.source
    const src = raw == null ? null : typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')
    if (src == null || !url.startsWith('file:') || !url.endsWith('.ts')) return r
    const fixed = src.replace(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g, (_m, names, spec) => {
      const keep = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .filter((n) => !TYPE_ONLY.has(n.replace(/^type\s+/, '')))
      return keep.length ? `import { ${keep.join(', ')} } from '${spec}'` : ''
    })
    return fixed === src ? r : { format: r.format, source: fixed, shortCircuit: true }
  }
})

