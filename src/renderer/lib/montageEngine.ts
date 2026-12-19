import { layers, sourceTime, type MontageTimeline, type MontageScene, type MotionPoint } from '@shared/montage'

import { duckWindows } from '@shared/editing'

export type EngineAssets = Map<string, HTMLVideoElement | HTMLImageElement>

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

export function paint(ctx: CanvasRenderingContext2D, tl: MontageTimeline, t: number, assets: EngineAssets) {
  const { width: w, height: h } = tl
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
          blur +
          'px)'
      if (sc.shadow) {
        ctx.shadowBlur = sc.shadow
        ctx.shadowOffsetY = sc.shadow * 0.3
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
          ctx.shadowBlur = sc.shadow ?? size / 10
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
        const mw = 'videoWidth' in media ? media.videoWidth : media.naturalWidth
        const mh = 'videoHeight' in media ? media.videoHeight : media.naturalHeight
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

export async function syncMedia(
  tl: MontageTimeline,
  t: number,
  assets: EngineAssets,
  playing: boolean,
  preview: boolean,
  alive = () => true
) {
  const active = new Map(activeLayers(tl, t).map((sc) => [sc.id, sc]))
  await Promise.all(
    Array.from(assets, async ([id, v]) => {
      if (!('currentTime' in v)) return
      const sc = active.get(id)
      if (!playing || !sc) v.pause()
      if (!sc) return
      const local = t - sc.start!
      const target = sourceTime(sc, local)
      if (target >= v.duration && sc.kind === 'audio') {
        v.pause()
        return
      }
      if (target > v.duration + 0.05) throw new Error('Clip exceeds source: ' + sc.src)
      const time = Math.min(target, Math.max(0, v.duration - 0.001))
      v.playbackRate = sc.speed ?? 1
      v.muted = !preview || sc.volume === 0
      v.volume =
        (sc.duck && duckWindows(sc, Array.from(active.values())).some(({ from, to }) => local >= from && local < to) ? 0.25 : 1) *
        Math.min(1, sc.volume ?? 1) *
        Math.min(1, sc.fadeIn ? local / sc.fadeIn : 1) *
        Math.min(1, sc.fadeOut ? (sc.duration - local) / sc.fadeOut : 1)
      if (v.readyState < 2 || v.seeking || Math.abs(v.currentTime - time) > (playing && !v.paused ? 0.09 : 0.00001)) {
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            clearTimeout(timer)
            v.removeEventListener('seeked', done)
            if (v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - time) < 0.05) resolve()
            else reject(new Error('Seek failed: ' + sc.src + ' @ ' + time))
          }
          const timer = window.setTimeout(done, 5000)
          v.addEventListener('seeked', done)
          v.currentTime = time
        })
      }
      if (playing && alive() && v.paused) await v.play()
    })
  )
}
