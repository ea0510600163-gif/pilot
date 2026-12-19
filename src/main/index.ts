import { handleAccountLink } from './account'
import { BrowserWindow, app, dialog, protocol, session } from 'electron'
import { autoUpdater } from 'electron-updater'
import { join, resolve } from 'path'
import { flushAll, getWindow, send, setActivitySink, setWindow } from './bus'
import { ensureFingerprint } from './env/fingerprint'
import { registerIpc } from './ipc'
import { initLogger, log } from './logger'
import { preview } from './preview/index'
import { desktopController } from './desktop/controller'
import { floatingHud } from './desktop/floatingHud'
import { flushPreviewCookies } from './preview/logins'
import { initIntegrations, shutdownIntegrations } from './integrations/hub'
import { db, flushOnQuit } from './store/db'
import { scheduleAccountChatPull } from './accountSync'
import { ensureMadarProvider, getSettings, syncOpencodeCatalog, refreshProviderCatalogs, warmSecrets } from './store/providers'
import { allLive } from './agent/session'
import { processes } from './tools/processes'
import { stopGameServers } from './game/server'
import { ensureRoot } from './workspace/projects'
import { openExternalUrl } from './util/openExternal'
import { registerMontageAssetProtocol } from './tools/montage'
import { startCronScheduler } from './tools/cron'

const testUserData = process.env.NT_STUDIO_TEST_USER_DATA?.trim()
if (testUserData) app.setPath('userData', resolve(testUserData))

protocol.registerSchemesAsPrivileged([{ scheme: 'nt-asset', privileges: { standard: true, stream: true, supportFetchAPI: true, corsEnabled: true } }])

app.commandLine.appendSwitch('force-ui-direction', 'ltr')

const RTL_LOCALE = /^(ar|he|fa|ur|yi|dv|ps|sd|ug|ckb)\b/i

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  process.stderr.write('Pilot is already running; the second instance was closed. Quit the running instance before starting another (or use it — it was brought to front).\n')
  app.quit()
}

const startupAt = performance.now()
let winRef: BrowserWindow | null = null
let runtimeInitialized = false

function isAppOrigin(raw: string | undefined): boolean {
  if (!raw) return false
  try {
    const url = new URL(raw)
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.origin === new URL(devUrl).origin) return true
    if (url.protocol !== 'file:') return false
    const rendererDir = join(__dirname, '..', 'renderer').replace(/\\/g, '/').toLowerCase()
    const path = decodeURIComponent(url.pathname).replace(/\\/g, '/').toLowerCase()
    return path === `/${rendererDir}` || path.startsWith(`${rendererDir}/`) || path.startsWith(`/${rendererDir}/`)
  } catch {
    return false
  }
}

function deepLinkIn(argv: string[]): string | undefined {
  return argv.find((arg) => arg.toLowerCase().startsWith('nt-studio://'))
}

function configureSessionPermissions(ses: Electron.Session) {
  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const mediaTypes = (details as { mediaTypes?: Array<'video' | 'audio'> }).mediaTypes
    const audioOnly = !mediaTypes || mediaTypes.every((t) => t === 'audio')
    callback(permission === 'media' && audioOnly && isAppOrigin(details.requestingUrl))
  })
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    if (permission !== 'media') return false
    if (details.mediaType === 'video') return false
    return isAppOrigin(details.requestingUrl ?? requestingOrigin)
  })
}

const ZOOM_STEP = 0.5
const ZOOM_MIN = -3
const ZOOM_MAX = 4

function zoomIntent(input: Electron.Input): number | null {
  if (input.type !== 'keyDown' || input.alt || (!input.control && !input.meta)) return null
  if (input.key === '=' || input.key === '+') return 1
  if (input.key === '-') return -1
  if (input.key === '0') return 0
  return null
}

function applyZoom(intent: number) {
  const win = winRef
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
  const level = intent === 0 ? 0 : win.webContents.getZoomLevel() + intent * ZOOM_STEP
  win.webContents.setZoomLevel(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level)))
}

let update: import('@shared/ipc').AppUpdate = null
let checking = false
let installing = false
let lastCheck = 0

function publishUpdate(next: typeof update) {
  update = next
  send('app:update', next)
}

async function checkForUpdates() {
  if (!app.isPackaged || checking || update?.phase === 'ready') return
  checking = true
  lastCheck = Date.now()
  try {
    const result = await autoUpdater.checkForUpdates()
    if (result?.downloadPromise) await result.downloadPromise
  } catch (error) {
    log.warn('تعذّر تحديث Pilot', String(error))
    if (update) publishUpdate({ ...update, phase: 'failed' })
  } finally {
    checking = false
  }
}

function watchUpdates() {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-available', ({ version }) => publishUpdate({ version, phase: 'downloading', percent: 0 }))
  autoUpdater.on('update-not-available', () => publishUpdate(null))
  autoUpdater.on('download-progress', ({ percent }) => {
    const value = Math.max(0, Math.min(99, Math.floor(percent)))
    if (update?.phase === 'downloading' && value !== update.percent) publishUpdate({ ...update, percent: value })
  })
  autoUpdater.on('update-downloaded', ({ version }) => publishUpdate({ version, phase: 'ready', percent: 100 }))
  autoUpdater.on('error', (error) => {
    log.warn('خطأ في تحديث Pilot', String(error))
    if (update) publishUpdate({ ...update, phase: 'failed' })
    installing = false
  })
  app.on('browser-window-focus', (_event, win) => {
    if (win === winRef && Date.now() - lastCheck > 60_000) void checkForUpdates()
  })
  setInterval(() => void checkForUpdates(), 15 * 60_000).unref()
  void checkForUpdates()
}

function initializeRuntime() {
  try {
    const n = db().sweepOrphans?.()
    if (n) log.info('نُظّفت سجلات قاعدة بيانات يتيمة', n)
  } catch (e) { log.warn('تعذّر تنظيف السجلات اليتيمة', String(e)) }
  watchUpdates()
  scheduleAccountChatPull()
  try { ensureRoot() } catch (e) { log.error('تعذّر إنشاء مساحة العمل', String(e)) }
  try { if (ensureMadarProvider()) send('providers:changed', null) } catch (e) { log.warn('تعذّر إضافة نموذج Pilot الافتراضي', String(e)) }
  try { syncOpencodeCatalog() } catch (e) { log.warn('تعذّر تحديث كتالوج OpenCode Go', String(e)) }
  try { warmSecrets() } catch (e) { log.warn('تعذّر تهيئة المفاتيح', String(e)) }
  try { initIntegrations() } catch (e) { log.warn('تعذّر استعادة التكاملات', String(e)) }
  try { startCronScheduler() } catch (e) { log.warn('تعذّر تشغيل مجدول المهام', String(e)) }
  void refreshProviderCatalogs()
    .then((changed) => { if (changed) send('providers:changed', null) })
    .catch((e) => log.warn('تعذّر تحديث كتالوجات المزوّدين', String(e)))
  void ensureFingerprint().catch((e) => log.warn('فشل فحص البيئة', String(e)))
}

function watchZoomShortcuts(win: BrowserWindow) {
  win.webContents.on('before-input-event', (event, input) => {
    const intent = zoomIntent(input)
    if (intent === null) return
    event.preventDefault()
    applyZoom(intent)
  })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1040,
    minHeight: 640,
    backgroundColor: '#1d1d1d',
    title: 'Pilot',
    icon: join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    show: false,
    frame: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  setWindow(win)
  winRef = win
  preview.attach(win)
  watchZoomShortcuts(win)
  win.once('ready-to-show', () => {
    win.show()
    log.info(`startup: main window visible in ${Math.round(performance.now() - startupAt)}ms`)
    if (runtimeInitialized) return
    runtimeInitialized = true
    setTimeout(initializeRuntime, 250)
  })
  const broadcastMax = (v: boolean) => send('window:state', { maximized: v })
  win.on('maximize', () => broadcastMax(true))
  win.on('unmaximize', () => broadcastMax(false))
  const syncDesktopHud = () => desktopController.broadcast()
  const syncStudio = () => floatingHud.syncStudio()
  win.on('move', syncStudio)
  win.on('resize', syncStudio)
  win.on('show', syncDesktopHud)
  win.on('hide', syncStudio)
  win.on('focus', syncDesktopHud)
  win.on('blur', syncDesktopHud)
  win.on('minimize', syncDesktopHud)
  win.on('restore', syncDesktopHud)
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    let allowed = false
    try {
      allowed = devUrl ? new URL(url).origin === new URL(devUrl).origin : url === win.webContents.getURL()
    } catch {
      allowed = false
    }
    if (!allowed) e.preventDefault()
  })
  win.on('closed', () => {
    if (getWindow() === win) setWindow(null)
    preview.detach()
    if (winRef === win) winRef = null
    floatingHud.destroy()
  })
  if (process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  if (!singleInstance) return
  initLogger(app.getPath('userData'), app.isPackaged)
  if (RTL_LOCALE.test(app.getLocale())) {
    log.info(`لغة النظام RTL (${app.getLocale()}): فُرض اتجاه الواجهة LTR لمنع عكس موضع المعاينة`)
  }
  try {
    registerIpc({
      updateState: async () => update,
      applyUpdate: async () => {
        if (update?.phase === 'failed') {
          void checkForUpdates()
          return 'started'
        }
        if (update?.phase !== 'ready' || installing) return 'unavailable'
        if (allLive().some(s => s.running)) return 'busy'
        installing = true
        autoUpdater.quitAndInstall(false, true)
        return 'started'
      }
    })
  } catch (e) {
    log.error('تعذّر تهيئة التطبيق (قاعدة البيانات)', String(e))
    dialog.showErrorBox('تعذّر فتح قاعدة البيانات', `${String(e)}\n\nراجع ملفات السجل في مجلد بيانات التطبيق ثم أعد المحاولة.`)
    app.quit()
    return
  }
  registerMontageAssetProtocol()
  app.on('session-created', (ses) => configureSessionPermissions(ses))
  configureSessionPermissions(session.defaultSession)
  try {
    const settings = getSettings()
    floatingHud.setLanguage(settings.language)
    floatingHud.setVoice(settings.robotVoice !== false)
  } catch (e) { log.warn('تعذّر قراءة لغة الواجهة', String(e)) }
  floatingHud.warm()
  setActivitySink((event) => floatingHud.onAgentEvent(event))
  if (!testUserData) {
    if (app.isPackaged) app.setAsDefaultProtocolClient('nt-studio')
    else app.setAsDefaultProtocolClient('nt-studio', process.execPath, [app.getAppPath()])
  }
  createWindow()
  const initialLink = deepLinkIn(process.argv)
  if (initialLink) void handleAccountLink(initialLink)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('second-instance', (_event, argv) => {
  const link = deepLinkIn(argv)
  if (link) void app.whenReady().then(() => handleAccountLink(link))
  const w = winRef
  if (w && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore()
    w.focus()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let quitFlushed = false
app.on('before-quit', (e) => {
  for (const s of allLive()) { s.pending.length = 0; s.abortAll() }
  flushAll()
  for (const s of allLive()) s.save()
  processes.killAll()
  stopGameServers()
  desktopController.shutdown()
  shutdownIntegrations()
  flushOnQuit()
  if (quitFlushed) return
  e.preventDefault()
  quitFlushed = true
  void (async () => {
    await Promise.allSettled([flushPreviewCookies().catch(() => {})])
    app.quit()
  })()
})

let crashCount = 0
let crashWindowStart = 0
process.on('uncaughtException', (e) => {
  const now = Date.now()
  if (now - crashWindowStart > 10_000) { crashWindowStart = now; crashCount = 0 }
  if (++crashCount > 20) {
    try { app.exit(1) } catch { process.exit(1) }
    return
  }
  try { log.error('uncaughtException', String(e?.stack ?? e)) } catch {}
})
process.on('unhandledRejection', (e) => log.error('unhandledRejection', String((e as Error)?.stack ?? e)))
