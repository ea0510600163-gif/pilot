import { app, BrowserWindow, desktopCapturer, screen, session } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { log } from '../logger'
import { errMsg } from '../util/index'
import { pickPrimarySource } from './geometry'

const PARTITION = 'nt-screen-stream'
const FRAME_WAIT_MS = 120
const START_TIMEOUT_MS = 15_000

export interface StreamFrame {
  bgra: Buffer
  width: number
  height: number
}

function capturePage(): string {
  const file = join(app.getPath('userData'), 'nt-screen-stream.html')
  writeFileSync(file, '<!doctype html><meta charset="utf-8"><title>capture</title>')
  return file
}

function streamScript(sourceId: string, w: number, h: number): string {
  return `(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: ${JSON.stringify(sourceId)}, minWidth: ${w}, maxWidth: ${w}, minHeight: ${h}, maxHeight: ${h}, maxFrameRate: 30 } } })
  const video = document.createElement('video')
  video.muted = true
  video.srcObject = stream
  await video.play()
  const canvas = new OffscreenCanvas(${w}, ${h})
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  window.__ntGrab = async () => {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, ${FRAME_WAIT_MS})
      video.requestVideoFrameCallback(() => { clearTimeout(timer); resolve() })
    })
    ctx.drawImage(video, 0, 0, ${w}, ${h})
    return new Uint8Array(ctx.getImageData(0, 0, ${w}, ${h}).data.buffer)
  }
  return video.videoWidth + 'x' + video.videoHeight
})()`
}

class ScreenStream {
  private win: BrowserWindow | null = null
  private starting: Promise<boolean> | null = null
  private ready = false
  private width = 0
  private height = 0

  start(width: number, height: number): Promise<boolean> {
    if (this.ready && this.width === width && this.height === height && this.win && !this.win.isDestroyed()) return Promise.resolve(true)
    if (this.starting) return this.starting
    this.stop()
    this.width = width
    this.height = height
    this.starting = Promise.race([
      this.open(width, height),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('screen stream start timed out')), START_TIMEOUT_MS))
    ])
      .then(() => {
        this.ready = true
        return true
      })
      .catch((e) => {
        log.warn('تعذّر تشغيل بث الشاشة السريع؛ يُستخدم الالتقاط العادي', errMsg(e))
        this.stop()
        return false
      })
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  private async open(width: number, height: number): Promise<void> {
    const primaryId = String(screen.getPrimaryDisplay().id)
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    const source = pickPrimarySource(sources, primaryId)
    if (!source) throw new Error('primary display source not found')
    const ses = session.fromPartition(PARTITION)
    const win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
    })
    this.win = win
    ses.setPermissionRequestHandler((wc, permission, callback) => callback(permission === 'media' && wc.id === win.webContents.id))
    ses.setPermissionCheckHandler((wc, permission) => permission === 'media' && wc?.id === win.webContents.id)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    await win.loadFile(capturePage())
    const size = String(await win.webContents.executeJavaScript(streamScript(source.id, width, height)))
    if (size !== `${width}x${height}`) log.info(`بث الشاشة يعمل بمقاس ${size} (المطلوب ${width}x${height})`)
  }

  async grab(width: number, height: number): Promise<StreamFrame | null> {
    if (!this.ready || !this.win || this.win.isDestroyed()) return null
    if (width !== this.width || height !== this.height) return null
    const rgba = (await this.win.webContents.executeJavaScript('window.__ntGrab()')) as Uint8Array
    if (!(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) throw new Error(`screen stream frame has ${rgba?.length ?? 0} bytes, expected ${width * height * 4}`)
    const bgra = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
    for (let i = 0; i < bgra.length; i += 4) {
      const r = bgra[i]
      bgra[i] = bgra[i + 2]
      bgra[i + 2] = r
    }
    return { bgra, width, height }
  }

  stop(): void {
    this.ready = false
    const win = this.win
    this.win = null
    if (win && !win.isDestroyed()) win.destroy()
  }
}

export const screenStream = new ScreenStream()
