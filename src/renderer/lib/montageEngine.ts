import { layers, sourceTime, type MontageTimeline, type MontageScene, type MotionPoint } from '@shared/montage'

import { duckWindows } from '@shared/editing'

export type EngineAssets = Map<string, HTMLVideoElement | HTMLImageElement | ImageBitmap>

export function pose(sc: MontageScene, t: number): MotionPoint {
  const points = sc.motion
  const at = t + (sc.motionOffset ?? 0)
  if (!points?.length) return { at, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }
  const i = points.findIndex((p) => p.at >= at)
  if (i <= 0) return { ...points[i < 0 ? points.length - 1 : i], at }
  const a = points[i - 1],
    b = points[i]
  const u = (at - a.at) / (b.at - a.at)
  const k =
    sc.easing === 'spring'
      ? 1 - (1 - u) ** 3 * Math.cos(3 * Math.PI * u)
      : sc.easing === 'easeIn'
        ? u ** 3
        : sc.easing === 'easeOut'
          ? 1 - (1 - u) ** 3
          : sc.easing === 'linear'
            ? u
            : u * u * (3 - 2 * u)
  const mix = (key: keyof MotionPoint) => a[key] + (b[key] - a[key]) * k
  return {
    at,
    x: mix('x'),
    y: mix('y'),
    scale: Math.max(0.001, mix('scale')),
    rotation: mix('rotation'),
    opacity: Math.max(0, Math.min(1, mix('opacity')))
  }
}

export function activeLayers(tl: MontageTimeline, t: number) {
  return layers(tl).filter((sc) => t >= sc.start! && t < sc.start! + sc.duration)
}

export function paint(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, tl: MontageTimeline, t: number, assets: EngineAssets) {
  const { width: w, height: h } = tl
  const pixelScale = ctx.getTransform().a
  ctx.fillStyle = 'black'
  ctx.fillRect(0, 0, w, h)
  for (const sc of activeLayers(tl, t)) {
    if (sc.kind === 'audio') continue
    const local = t - sc.start!
    const p = pose(sc, local)
    const u = sc.transitionDuration ? Math.min(1, local / sc.transitionDuration) : 1
    const progress = u * u * (3 - 2 * u)
    const scale = p.scale * (sc.transitionIn === 'zoom' ? 0.8 + progress * 0.2 : 1)
    ctx.save()
    try {
      ctx.globalAlpha = p.opacity * (sc.transitionIn === 'fade' || sc.transitionIn === 'zoom' ? progress : 1)
      if (sc.transitionIn === 'wipe') {
        ctx.beginPath()
        ctx.rect(0, 0, w * progress, h)
        ctx.clip()
      }
      if (progress < 1 && (sc.transitionIn === 'iris' || sc.transitionIn === 'curtain')) {
        ctx.beginPath()
        if (sc.transitionIn === 'iris') ctx.arc(w / 2, h / 2, (Math.hypot(w, h) * progress) / 2, 0, Math.PI * 2)
        else ctx.rect(((1 - progress) * w) / 2, 0, w * progress, h)
        ctx.clip()
      }
      const ax = (sc.anchorX ?? 0) * w,
        ay = (sc.anchorY ?? 0) * h
      ctx.translate(
        w * (0.5 + p.x + (sc.transitionIn === 'slide' ? 1 - progress : 0)) + ax,
        h * (0.5 + p.y + (sc.transitionIn === 'lift' ? 1 - progress : 0)) + ay
      )
      ctx.rotate(((p.rotation + (sc.transitionIn === 'spin' ? 45 * (progress - 1) : 0)) * Math.PI) / 180)
      ctx.scale(scale, scale)
      ctx.translate(-ax, -ay)
      if (sc.transitionIn === 'spin' || sc.transitionIn === 'blur') ctx.globalAlpha *= progress
      const blur = (sc.blur ?? 0) + (sc.transitionIn === 'blur' ? 32 * (1 - progress) : 0)
      const light = (sc.brightness ?? 1) + (sc.transitionIn === 'flash' ? 3 * (1 - progress) : 0)
      if (blur || light !== 1 || sc.contrast !== undefined || sc.saturation !== undefined || sc.sepia)
        ctx.filter =
          'brightness(' +
          light +
          ') contrast(' +
          (sc.contrast ?? 1) +
          ') saturate(' +
          (sc.saturation ?? 1) +
          ') sepia(' +
          (sc.sepia ?? 0) +
          ') blur(' +
          blur * pixelScale +
          'px)'
      if (sc.shadow) {
        ctx.shadowBlur = sc.shadow * pixelScale
        ctx.shadowOffsetY = sc.shadow * pixelScale * 0.3
        ctx.shadowColor = 'rgba(0,0,0,.6)'
      }
      if (sc.kind === 'text') {
        const size = sc.fontSize ?? 72
        ctx.font = 'bold ' + size + 'px "Segoe UI",sans-serif'
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'center'
        const text = sc.text ?? ''
        const fraction = Math.min(1, local / Math.max(1 / tl.fps, sc.duration * 0.75))
        const units = sc.reveal === 'words' ? text.split(/(?<=\s)/) : Array.from(text)
        const lines = (
          !sc.reveal || sc.reveal === 'all' ? text : units.slice(0, Math.max(1, Math.ceil(units.length * fraction))).join('')
        ).split('\n')
        lines.forEach((line, i) => {
          ctx.direction = /[\u0600-\u06ff]/.test(line) ? 'rtl' : 'ltr'
          const width = Math.min(w * 0.88, ctx.measureText(line).width)
          const x = sc.align === 'left' ? (width - w * 0.88) / 2 : sc.align === 'right' ? (w * 0.88 - width) / 2 : 0
          const y = (i - (lines.length - 1) / 2) * size * 1.35
          if (sc.background) {
            ctx.fillStyle = sc.background
            ctx.beginPath()
            ctx.roundRect(x - width / 2 - size * 0.25, y - size * 0.67, width + size * 0.5, size * 1.35, size * 0.19)
            ctx.fill()
            if (sc.highlight) {
              ctx.fillStyle = sc.highlight
              ctx.fillRect(x + width / 2 + size * 0.18, y - size * 0.5, size * 0.06, size)
            }
          }
          ctx.fillStyle = sc.color ?? 'white'
          ctx.shadowColor = 'black'
          ctx.shadowBlur = (sc.shadow ?? size / 10) * pixelScale
          if (sc.stroke) {
            ctx.lineWidth = sc.stroke
            ctx.lineJoin = 'round'
            ctx.strokeStyle = 'black'
            ctx.strokeText(line, x, y, w * 0.88)
          }
          ctx.fillText(line, x, y, w * 0.88)
        })
      } else {
        const media = assets.get(sc.id)
        if (!media) throw new Error('Missing asset: ' + sc.src)
        const mw = 'videoWidth' in media ? media.videoWidth : 'naturalWidth' in media ? media.naturalWidth : media.width
        const mh = 'videoHeight' in media ? media.videoHeight : 'naturalHeight' in media ? media.naturalHeight : media.height
        if (!mw || !mh) throw new Error('Invalid dimensions: ' + sc.src)
        const ratio = (sc.fit === 'contain' ? Math.min : Math.max)(w / mw, h / mh)
        if (sc.mask && sc.mask !== 'none') {
          const a = Math.min(w, mw * ratio) / 2,
            b = Math.min(h, mh * ratio) / 2,
            r = Math.min(a, b)
          ctx.beginPath()
          if (sc.mask === 'circle') ctx.arc(0, 0, r, 0, Math.PI * 2)
          if (sc.mask === 'diamond') {
            ctx.moveTo(0, -r)
            ctx.lineTo(r, 0)
            ctx.lineTo(0, r)
            ctx.lineTo(-r, 0)
            ctx.closePath()
          }
          if (sc.mask === 'round') ctx.roundRect(-a, -b, 2 * a, 2 * b, r * 0.15)
          if (sc.mask === 'portrait') ctx.roundRect(-r * 0.65, -r, 1.3 * r, r * 2, r * 0.65)
          ctx.clip()
        }
        ctx.drawImage(media, (-mw * ratio) / 2, (-mh * ratio) / 2, mw * ratio, mh * ratio)
      }
    } finally {
      ctx.restore()
    }
  }
}

const SEEK_TIMEOUT_MS = 20000
const mediaRequests = new WeakMap<HTMLMediaElement, AbortController>()
const prerolls = new WeakMap<HTMLMediaElement, Promise<Error | null>>()

export function mediaDuration(v: HTMLVideoElement | HTMLImageElement): number {
  return 'duration' in v ? Number(v.dataset.duration ?? v.duration) : 0
}

export function mediaSource(v: HTMLMediaElement | HTMLImageElement): string {
  return v.dataset.src ?? v.src
}

export function createMedia(src: string) {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.dataset.src = src
  video.muted = true
  video.playsInline = true
  return video
}

function releaseMedia(v: HTMLMediaElement) {
  prerolls.delete(v)
  mediaRequests.get(v)?.abort()
  if (!v.getAttribute('src')) return
  v.pause()
  v.removeAttribute('src')
  v.load()
}

export function releaseAssets(assets: EngineAssets) {
  for (const media of assets.values()) if ('pause' in media) releaseMedia(media)
}

function waitForMedia(v: HTMLMediaElement, ready: () => boolean, events: string[], update: () => void) {
  mediaRequests.get(v)?.abort()
  const controller = new AbortController()
  mediaRequests.set(v, controller)
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', cancel)
      if (mediaRequests.get(v) === controller) mediaRequests.delete(v)
      controller.abort()
      if (error) reject(error)
      else resolve()
    }
    const check = () => { if (ready()) finish() }
    const fail = () => finish(new Error('Media failed to load or seek: ' + mediaSource(v)))
    const cancel = () => finish(new DOMException('Media request cancelled', 'AbortError'))
    const timer = window.setTimeout(fail, SEEK_TIMEOUT_MS)
    const options = { signal: controller.signal }
    controller.signal.addEventListener('abort', cancel, { once: true })
    v.addEventListener('error', fail, options)
    for (const event of events) v.addEventListener(event, check, options)
    try {
      update()
      check()
    } catch (error) {
      finish(error as Error)
    }
  })
}

export async function readMediaDuration(v: HTMLMediaElement) {
  try {
    await waitForMedia(v, () => v.readyState >= 1, ['loadedmetadata'], () => {
      v.preload = 'metadata'
      v.src = mediaSource(v)
    })
    return v.duration
  } finally {
    releaseMedia(v)
  }
}

async function positionMedia(v: HTMLMediaElement, sc: MontageScene, target: number, tolerance: number, alive: () => boolean) {
  if (v.error) throw new Error('Media failed to load: ' + mediaSource(v))
  if (!v.getAttribute('src') || v.readyState < 1) {
    await waitForMedia(v, () => v.readyState >= 1, ['loadedmetadata'], () => {
      v.preload = 'auto'
      if (!v.getAttribute('src')) v.src = v.dataset.previewSrc ?? mediaSource(v)
    })
  }
  if (!alive()) return
  if (target >= v.duration && sc.kind === 'audio') {
    v.pause()
    return
  }
  if (target > v.duration + 0.05) throw new Error('Clip exceeds source: ' + sc.src)
  const time = Math.min(target, Math.max(0, v.duration - 0.001))
  const atTarget = () => Math.abs(v.currentTime - time) <= tolerance
  const ready = () => v.readyState >= 2 && !v.seeking && atTarget()
  if (!ready()) {
    await waitForMedia(v, ready, ['seeked', 'loadeddata', 'canplay'], () => {
      if (!atTarget()) v.currentTime = time
    })
  }
}

export async function syncMedia(
  tl: MontageTimeline,
  t: number,
  assets: EngineAssets,
  playing: boolean,
  preview: boolean,
  alive = () => true
) {
  const ordered = layers(tl)
  const active = ordered.filter((sc) => t >= sc.start! && t < sc.start! + sc.duration)
  const byId = new Map(active.map((sc) => [sc.id, sc]))
  const nextCut = playing ? Math.min(...ordered.filter((sc) => sc.start! > t && assets.has(sc.id) && sc.kind !== 'image').map((sc) => sc.start!)) : Infinity
  const upcoming = nextCut - t <= 2 ? new Map(ordered.filter((sc) => sc.start === nextCut).map((sc) => [sc.id, sc])) : new Map<string, MontageScene>()
  await Promise.all(
    Array.from(assets, async ([id, v]) => {
      if (!('currentTime' in v)) return
      const sc = byId.get(id)
      if (!sc) {
        const next = upcoming.get(id)
        if (!next) releaseMedia(v)
        else if (!prerolls.has(v)) {
          v.pause()
          const pending = positionMedia(v, next, sourceTime(next, 0), 0.00001, alive).then(
            () => null,
            (error: Error) => error
          )
          prerolls.set(v, pending)
        }
        return
      }
      if (!playing) v.pause()
      const preroll = prerolls.get(v)
      if (preroll) {
        prerolls.delete(v)
        if (playing) {
          const error = await preroll
          if (error) throw error
        } else mediaRequests.get(v)?.abort()
      }
      if (!alive()) return
      const local = t - sc.start!
      const target = sourceTime(sc, local)
      v.playbackRate = sc.speed ?? 1
      v.muted = !preview || sc.volume === 0
      v.volume =
        (sc.duck && duckWindows(sc, active).some(({ from, to }) => local >= from && local < to) ? 0.25 : 1) *
        Math.min(1, sc.volume ?? 1) *
        Math.min(1, sc.fadeIn ? local / sc.fadeIn : 1) *
        Math.min(1, sc.fadeOut ? (sc.duration - local) / sc.fadeOut : 1)
      const tolerance = !playing ? 0.00001 : (v.paused ? Math.max(2 / tl.fps, 0.1) : sc.kind === 'audio' ? 0.35 : Infinity) * v.playbackRate
      await positionMedia(v, sc, target, tolerance, alive)
      if (playing && alive() && v.paused && target < v.duration) await v.play()
    })
  )
}
