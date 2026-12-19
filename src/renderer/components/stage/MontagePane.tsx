import EditDesk from './EditDesk'
import VoiceStudio from './VoiceStudio'
import { useWorkshop } from './WorkshopControls'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  Download,
  FolderOpen,
  Upload,
  Scissors,
  Play,
  Pause,
  Trash2,
  Copy,
  Type,
  Diamond,
  ArrowLeft,
  ArrowRight
} from 'lucide-react'
import {
  MONTAGE_PRESETS,
  MONTAGE_TRANSITIONS,
  layers,
  normalizeTimeline,
  parseTimelineText,
  sceneStartTimes,
  timelineDuration,
  splitScene,
  type MontageScene,
  type MontageTimeline
} from '@shared/montage'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { activeLayers, createMedia, mediaDuration, mediaSource, paint, readMediaDuration, releaseAssets, syncMedia, pose, type EngineAssets } from '@/lib/montageEngine'
import { createAvcEncoder } from '@/lib/montageEncode'

function AudioWave({
  src,
  scene,
  start,
  now,
  seek
}: {
  src?: string
  scene: MontageScene
  start: number
  now: number
  seek: (t: number) => void
}) {
  const { lang } = useLang()
  const [wave, setWave] = useState<Float32Array>()
  const [error, setError] = useState(false)
  useEffect(() => {
    setWave(undefined)
    setError(false)
    if (!src) return
    const controller = new AbortController()
    async function load(url: string) {
      const r = await fetch(url, { signal: controller.signal })
      const size = Number(r.headers.get('content-length'))
      if (!r.ok || !size || size > 12000000) {
        controller.abort()
        setError(true)
        return
      }
      const context = new OfflineAudioContext(1, 1, 8000)
      const data = await context.decodeAudioData(await r.arrayBuffer())
      if (controller.signal.aborted) return
      const peaks = new Float32Array(Math.ceil(data.length / 80))
      for (let c = 0; c < data.numberOfChannels; c++) {
        const channel = data.getChannelData(c)
        for (let i = 0; i < channel.length; i++) {
          const slot = Math.floor(i / 80)
          peaks[slot] = Math.max(peaks[slot], Math.abs(channel[i]))
        }
      }
      setWave(peaks)
    }
    void load(src).catch(() => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => controller.abort()
  }, [src])
  if (error) return <small>{L(lang, 'عرض الموجة غير متاح لهذا الملف', 'Waveform unavailable for this file')}</small>
  if (!wave) return null
  const position = Math.max(0, Math.min(1, (now - start) / scene.duration))
  const offset = (scene.trimStart ?? 0) * 100
  const step = (scene.duration * (scene.speed ?? 1) * 100) / 240
  return (
    <div className="voice-wave" dir="ltr">
      <svg viewBox="0 0 480 60" preserveAspectRatio="none" aria-hidden="true">
        {Array.from({ length: 240 }, (_, i) => {
          let peak = 0
          for (let j = Math.floor(offset + i * step); j < Math.min(wave.length, offset + (i + 1) * step); j++)
            peak = Math.max(peak, wave[j])
          const h = Math.max(1, Math.min(29, peak * 29))
          return <path key={i} d={`M${2 * i + 1} ${30 - h}v${2 * h}`} opacity={i / 240 <= position ? 1 : 0.45} />
        })}
        <path d={`M${480 * position} 0v60`} strokeWidth={2} />
      </svg>
      <input
        type="range"
        min={0}
        max={1}
        step="any"
        value={position}
        aria-label={L(lang, 'التنقل في موجة الصوت', 'Seek in waveform')}
        onChange={(e) => seek(start + Number(e.target.value) * scene.duration)}
      />
    </div>
  )
}

const fmtTime = (sec: number): string => {
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return `${m}:${s.toFixed(3).padStart(6, '0')}`
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => res(img)
    img.onerror = () => rej(new Error(`تعذّر تحميل الصورة: ${src}`))
    img.src = src
  })
}

async function buildAssets(
  items: MontageScene[],
  urlFor: (src: string) => Promise<string | null>,
  preview = false
): Promise<EngineAssets> {
  const assets: EngineAssets = new Map()
  const urls = new Map<string, Promise<string | null>>()
  await Promise.all(
    items.map(async (sc) => {
      if (!sc.src || sc.kind === 'text' || (!preview && sc.kind === 'audio')) return
      if (!urls.has(sc.src)) urls.set(sc.src, urlFor(sc.src))
      const url = await urls.get(sc.src)
      if (!url) throw new Error('Missing media: ' + sc.src)
      assets.set(sc.id, sc.kind === 'image' ? await loadImage(url) : createMedia(url))
    })
  )
  if (preview) {
    const durations = new Map<string, number>()
    for (const media of assets.values()) {
      if (!('duration' in media)) continue
      const src = mediaSource(media)
      if (!durations.has(src)) durations.set(src, await readMediaDuration(media))
      media.dataset.duration = String(durations.get(src))
    }
  }
  return assets
}

const UI_CLOCK_MS = 100

let montageActiveJobId: string | null = null

type MontageProgress = { done: number; total: number }
const progressSubs = new Set<(p: MontageProgress | null) => void>()
const emitProgress = (p: MontageProgress | null): void => {
  for (const fn of progressSubs) fn(p)
}

interface ExportJobPayload {
  jobId: string
  codec: string
  timeline: MontageTimeline
  assets: Record<string, string>
  frameCount: number
}

interface FrameRequestPayload {
  requestId: string
  timeline: MontageTimeline
  assets: Record<string, string>
  at: number
}

async function renderRequestedFrame(job: FrameRequestPayload): Promise<{ scene: string; data?: string; error?: string }> {
  const tl = job.timeline
  const scene = activeLayers(tl, job.at)
    .map((sc) => sc.id + ' (' + sc.kind + ')')
    .join(', ')
  let assets: EngineAssets | undefined
  try {
    assets = await buildAssets(activeLayers(tl, job.at), async (src) => job.assets[src] ?? null)
    await syncMedia(tl, job.at, assets, false, false)
    const canvas = document.createElement('canvas')
    canvas.width = tl.width
    canvas.height = tl.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('تعذّر إنشاء سياق الرسم')
    paint(ctx, tl, job.at, assets)
    return { scene, data: canvas.toDataURL('image/jpeg', 0.86).split(',')[1] ?? '' }
  } catch (e) {
    return { scene, error: String((e as { message?: unknown })?.message ?? e) }
  } finally {
    if (assets) releaseAssets(assets)
  }
}

export function MontageExportHost() {
  const busyRef = useRef(false)
  useEffect(
    () =>
      window.nt.on<FrameRequestPayload>('montage:frameRequest', (job) => {
        void renderRequestedFrame(job).then((r) => window.nt.montage.frameResult(job.requestId, r))
      }),
    []
  )
  useEffect(() => {
    const off = window.nt.on<ExportJobPayload>('montage:exportJob', (job) => {
      if (busyRef.current) {
        void window.nt.montage.failExport(job.jobId, 'مهمة تصدير أخرى قيد التشغيل — شغّل واحدة في كل مرة.')
        return
      }
      busyRef.current = true
      montageActiveJobId = job.jobId
      emitProgress({ done: 0, total: job.frameCount })
      void (async () => {
        let avc: Awaited<ReturnType<typeof createAvcEncoder>> = null
        try {
          const tl = job.timeline
          const assets = await buildAssets(tl.scenes.filter((scene) => scene.kind === 'image'), async (src) => job.assets[src] ?? null)
          const canvas = new OffscreenCanvas(tl.width, tl.height)
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('تعذّر إنشاء سياق الرسم للتصدير')
          if (job.codec === 'h264') {
            try {
              avc = await createAvcEncoder(tl, canvas)
            } catch (error) {
              console.warn('H.264 encoder initialization failed', error)
            }
          }
          let chunk: Array<{ i: number; data: ArrayBuffer }> = []
          let saved = 0
          const sendBatch = async (batch: typeof chunk, encoding: 'h264' | 'jpeg') => {
            if (!batch.length) return
            const r = await window.nt.montage.writeFrames(job.jobId, batch, encoding)
            if (!r.ok || r.skipped > 0)
              throw new Error(`تعذّر ترحيل إطارات التصدير (كُتب ${r.written}، تُرك ${r.skipped})`)
            saved += r.written
            emitProgress({ done: saved, total: job.frameCount })
          }
          const flush = async () => {
            await sendBatch(avc ? await avc.flush() : chunk, avc ? 'h264' : 'jpeg')
            chunk = []
          }
          const readClips = (i: number) => {
            if (i >= job.frameCount || !activeLayers(tl, i / tl.fps).some((scene) => scene.kind === 'clip')) return Promise.resolve([])
            const pending = window.nt.montage.readClips(job.jobId, i)
            void pending.catch(() => undefined)
            return pending
          }
          let pending = readClips(0)
          for (let i = 0; i < job.frameCount; i++) {
            if (montageActiveJobId !== job.jobId) return
            const t = i / tl.fps
            const packets = await pending
            if (montageActiveJobId !== job.jobId) return
            pending = readClips(i + 1)
            const bitmaps: Array<{ id: string; image: ImageBitmap }> = []
            try {
              for (const { id, data } of packets) {
                const image = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
                bitmaps.push({ id, image })
                assets.set(id, image)
              }
              paint(ctx, tl, t, assets)
            } finally {
              for (const { id, image } of bitmaps) {
                image.close()
                assets.delete(id)
              }
            }
            if (avc && i === 0) {
              try {
                avc.encode(i)
                chunk = await avc.flush()
              } catch (error) {
                console.warn('H.264 encoder could not produce its first frame', error)
                avc.close()
                avc = null
              }
              if (avc) {
                await sendBatch(chunk, 'h264')
                chunk = []
                continue
              }
            }
            if (avc) {
              avc.encode(i)
              if (i % 12 === 0) await flush()
            } else {
              const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
              chunk.push({ i, data: await blob.arrayBuffer() })
              if (chunk.length >= 4) await flush()
            }
          }
          await flush()
          const fin = await window.nt.montage.finishExport(job.jobId)
          if (!fin.ok) throw new Error(fin.message)
        } catch (e) {
          await window.nt.montage.failExport(job.jobId, String((e as { message?: unknown })?.message ?? e))
        } finally {
          avc?.close()
          busyRef.current = false
          montageActiveJobId = null
          emitProgress(null)
        }
      })()
    })
    return off
  }, [])
  return null
}

export default function MontagePane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const running = useStore((s) => s.running && !s.items.some((item) => item.kind === 'ask' && item.answered === undefined))
  const notify = useStore((s) => s.notify)
  const {
    draft,
    value: project,
    edit: setProject,
    controls
  } = useWorkshop<MontageTimeline | null>(null, window.nt.montage.writeTimeline, (value) =>
    JSON.stringify(normalizeTimeline(value), null, 2)
  )
  const [loaded, setLoaded] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [now, setNow] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const [progress, setProgress] = useState<MontageProgress | null>(null)
  const [destination, setDestination] = useState<string | null>(null)
  const [outPath, setOutPath] = useState<string | null>(null)

  useEffect(() => {
    const fn = (p: MontageProgress | null) => setProgress(p)
    progressSubs.add(fn)
    return () => {
      progressSubs.delete(fn)
    }
  }, [])

  const [loadError, setLoadError] = useState<string | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const bound = useStore((s) => !!s.project)
  const [busy, setBusy] = useState(false)
  const [assets, setAssets] = useState<EngineAssets>()
  const [mediaError, setMediaError] = useState('')
  const [zoom, setZoom] = useState(1)
  const t = (ar: string, en: string) => L(lang, ar, en)
  const timeline = project ?? normalizeTimeline({ scenes: [] })!
  const scenes = timeline.scenes
  const total = timelineDuration(timeline)
  const starts = sceneStartTimes(timeline)
  const selected = scenes.find((sc) => sc.id === selectedId) ?? scenes[0]
  const selectedMedia = selected && assets?.get(selected.id)
  const index = scenes.indexOf(selected)
  const local = selected ? Math.max(0, Math.min(selected.duration, now - starts[index])) : 0
  const timeRef = useRef(0)
  const seek = (time: number) => {
    setPlaying(false)
    timeRef.current = Math.max(0, time)
    setNow(timeRef.current)
  }

  useEffect(() => {
    if (!bound) {
      setLoaded(true)
      return
    }
    if (!sessionId || !active || busy) return
    let alive = true
    const revision = draft.revision()
    const fail = (message: string | null) => {
      if (!alive || !draft.load(null, revision)) return
      setLoadError(message)
      setPlaying(false)
    }
    void window.nt.fs
      .read(sessionId, '.agent/montage.json')
      .then((raw) => {
        if (!alive) return
        const parsed = parseTimelineText(raw)
        if (!parsed.ok) return fail(parsed.error)
        const before = draft.snapshot().value
        if (!draft.load(parsed.value, revision, true)) return
        setLoadError(null)
        if (draft.snapshot().value === before) return
        setSelectedId((prev) => (parsed.value.scenes.some((sc) => sc.id === prev) ? prev : (parsed.value.scenes[0]?.id ?? null)))
        seek(0)
        setPlaying(false)
      })
      .catch((e) => {
        const message = String(e.message ?? e)
        fail(message.includes('غير موجود') ? null : message)
      })
      .finally(() => {
        if (alive) setLoaded(true)
      })
    return () => {
      alive = false
    }
  }, [sessionId, treeRev, active, draft, bound, busy])

  const signature = JSON.stringify(layers(timeline).map((sc) => [sc.id, sc.src, sc.kind]))
  useEffect(() => {
    setAssets(undefined)
    setMediaError('')
    if (!project || !sessionId) return
    let alive = true
    const items = layers(project)
    void buildAssets(items, (src) => window.nt.montage.assetUrl(sessionId, src), true)
      .then((result) => {
        if (!alive) return
        const clips = new Map<string, HTMLVideoElement[]>()
        for (const { kind, id, src } of items) {
          const video = result.get(id)
          if (kind !== 'clip' || !src || !video || !('videoWidth' in video)) continue
          const group = clips.get(src)
          if (group) group.push(video)
          else clips.set(src, [video])
        }
        for (const [src, group] of clips) {
          if (group.length < 2) continue
          void window.nt.montage.assetUrl(sessionId, src, true).then((url) => {
            if (url && alive && url !== mediaSource(group[0])) {
              for (const video of group) video.dataset.previewSrc = url
            }
          }).catch((error) => console.warn('Montage preview video', error))
        }
        setAssets(result)
      })
      .catch((e) => {
        if (alive) setMediaError(String(e))
      })
    return () => {
      alive = false
    }
  }, [sessionId, signature, !!project])

  useEffect(() => {
    if (!assets || !active) return
    return () => releaseAssets(assets)
  }, [assets, active])

  useEffect(() => {
    if (!active || !project || !assets || !canvas.current) return
    const surface = canvas.current
    const ctx = surface.getContext('2d')
    if (!ctx) return
    let alive = true
    let frame = 0
    const origin = timeRef.current
    let start = performance.now()
    let shown = 0
    let lastFrame = -1
    let drawing = false
    const tick = async (stamp = performance.now()) => {
      if (!alive || drawing) return
      const time = playing ? origin + Math.max(0, stamp - start) / 1000 : timeRef.current
      const at = Math.max(0, Math.min(time, total - 0.00001))
      const index = Math.floor(at * project.fps)
      if (playing && time < total && index === lastFrame) {
        frame = requestAnimationFrame(tick)
        return
      }
      drawing = true
      try {
        const before = performance.now()
        await syncMedia(project, at, assets, playing, true, () => alive)
        if (!alive) return
        const waited = performance.now() - before
        if (waited > 1000 / project.fps) start += waited
        const scale = Math.min(1, surface.clientWidth / project.width, surface.clientHeight / project.height)
        const width = Math.max(1, Math.round(project.width * scale))
        const height = Math.max(1, Math.round(project.height * scale))
        if (surface.width !== width) surface.width = width
        if (surface.height !== height) surface.height = height
        ctx.setTransform(width / project.width, 0, 0, height / project.height, 0, 0)
        paint(ctx, project, at, assets)
        lastFrame = index
        setMediaError('')
        if (playing) {
          timeRef.current = Math.min(time, total)
          if (time >= total || stamp - shown >= UI_CLOCK_MS) {
            shown = stamp
            setNow(timeRef.current)
          }
          if (time >= total) setPlaying(false)
          else frame = requestAnimationFrame(tick)
        }
      } catch (error) {
        if (alive) {
          setPlaying(false)
          setMediaError(String(error))
        }
      } finally {
        drawing = false
      }
    }
    void tick()
    const resize = new ResizeObserver(() => { if (!playing) void tick() })
    if (!playing) resize.observe(surface)
    return () => {
      alive = false
      resize.disconnect()
      cancelAnimationFrame(frame)
      if (playing) setNow(timeRef.current)
      for (const v of assets.values()) if ('pause' in v) v.pause()
    }
  }, [active, project, assets, playing, playing ? null : now, total])

  useEffect(() => {
    if (!active) setPlaying(false)
  }, [active])
  useEffect(() => {
    if (now > total) seek(total)
  }, [total, now])

  const change = (next: MontageScene[], focus?: string) => {
    const tl = { ...timeline, scenes: next }
    setProject(normalizeTimeline(tl))
    setPlaying(false)
    if (focus) {
      setSelectedId(focus)
      seek(sceneStartTimes(tl)[next.findIndex((sc) => sc.id === focus)] ?? 0)
    }
  }
  const patch = (edit: Partial<MontageScene>) => change(scenes.map((sc) => (sc === selected ? { ...sc, ...edit } : sc)))
  const dragClip = (event: PointerEvent<HTMLButtonElement>, sc: MontageScene) => {
    if (event.button !== 0) return
    const button = event.currentTarget
    const lane = button.parentElement!
    const rect = button.getBoundingClientRect()
    const x = event.clientX
    const edge = Math.min(10, rect.width / 3)
    const left = x - rect.left < edge
    const right = rect.right - x < edge
    const start = starts[scenes.indexOf(sc)]
    const media = assets?.get(sc.id)
    const speed = sc.speed ?? 1
    const max = media && 'duration' in media ? (mediaDuration(media) - (sc.trimStart ?? 0)) / speed : 3600 - start
    let next = sc
    setPlaying(false)
    button.setPointerCapture(event.pointerId)
    const release = () => {
      button.onpointermove = null
      button.onpointerup = null
      button.onpointercancel = null
      button.style.left = (start / duration) * 100 + '%'
      button.style.width = (sc.duration / duration) * 100 + '%'
    }
    button.onpointermove = (e) => {
      const delta = Math.round(((e.clientX - x) / lane.clientWidth) * duration * timeline.fps) / timeline.fps
      const min = 1 / timeline.fps
      if (left) {
        const offset = Math.min(sc.duration - min, Math.max(delta, -(sc.trimStart ?? 0) / speed, -start))
        next = {
          ...sc,
          trimStart: (sc.trimStart ?? 0) + offset * speed,
          motionOffset: Math.max(0, (sc.motionOffset ?? 0) + offset),
          duration: sc.duration - offset,
          start: sc.start === undefined ? undefined : start + offset
        }
        button.style.left = ((start + offset) / duration) * 100 + '%'
      } else if (right) {
        next = { ...sc, duration: Math.min(max, Math.max(min, sc.duration + delta)) }
      } else if (sc.start !== undefined) {
        next = { ...sc, start: Math.min(3600 - sc.duration, Math.max(0, start + delta)) }
        button.style.left = (next.start! / duration) * 100 + '%'
      }
      button.style.width = (next.duration / duration) * 100 + '%'
    }
    button.onpointercancel = release
    button.onpointerup = () => {
      release()
      if (next !== sc && next.duration > 0)
        change(
          scenes.map((item) => (item === sc ? next : item)),
          sc.id
        )
    }
  }
  const importFiles = async () => {
    if (!sessionId) return
    setBusy(true)
    setPlaying(false)
    try {
      const result = await window.nt.montage.importMedia(sessionId)
      if (!result) return
      if (result.errors.length) notify(result.errors.join('\n'), 'error')
      if (!result.items.length) return
      const next = [...scenes, ...result.items.map((sc) => (sc.kind === 'audio' ? { ...sc, start: now } : sc))]
      change(next, result.items[0].id)
      await draft.flush()
    } catch (error) {
      notify(String(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  const onExport = async () => {
    if (!sessionId || exporting) return
    setExporting(true)
    const flushed = await draft.flush()
    if (!flushed) {
      setExporting(false)
      setExportMsg(
        L(
          lang,
          'تعذّر حفظ الخط الزمني قبل التصيير — لم يبدأ التصيير.',
          'Could not save the timeline before rendering — render not started.'
        )
      )
      return
    }
    setExportMsg(null)
    setOutPath(null)
    try {
      const chosen = await window.nt.montage.chooseOut(sessionId)
      if (!chosen) return
      setDestination(chosen)
      const ext = chosen.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '.mp4'
      const compat: Record<string, string[]> = {
        '.webm': ['vp8', 'vp9'],
        '.mp4': ['h264', 'h265'],
        '.mov': ['h264', 'h265'],
        '.mkv': ['h264', 'h265', 'vp8', 'vp9']
      }
      const tlCodec = project?.render?.codec
      const codec = tlCodec && (compat[ext] ?? []).includes(tlCodec) ? tlCodec : ext === '.webm' ? 'vp9' : 'h264'
      const r = await window.nt.montage.render(sessionId, chosen, codec)
      setExportMsg(r.message)
      if (r.ok && r.out) {
        setOutPath(r.out)
      }
      if (!r.ok) notify(L(lang, 'فشل التصيير', 'Render failed'), 'error')
    } catch (e) {
      setExportMsg(String((e as { message?: unknown })?.message ?? e))
    } finally {
      setDestination(null)
      setExporting(false)
    }
  }

  const cancelExport = () => {
    if (montageActiveJobId) {
      const id = montageActiveJobId
      montageActiveJobId = null
      void window.nt.montage.failExport(
        id,
        L(lang, 'ألغاه المستخدم من واجهة المونتاج.', 'Cancelled by the user from the Montage pane.')
      )
    }
  }

  const openOutFolder = () => {
    if (!sessionId) return
    void window.nt.montage
      .openOut(sessionId)
      .then((err) => {
        if (err) notify(err, 'error')
      })
      .catch((e) => notify((e as Error).message, 'error'))
  }

  const voiceStudio = sessionId && (
    <VoiceStudio
      key={sessionId}
      sid={sessionId}
      add={(clip) => {
        const id = crypto.randomUUID()
        change([...scenes, { id, kind: 'audio', src: clip.src, duration: clip.duration, start: now, voice: clip.voice }], id)
      }}
    />
  )
  const importer = (
    <button className="btn btn-brass" disabled={busy || (running && !bound) || exporting} data-tour="montage-import" onClick={importFiles}>
      <Upload size={15} />
      {busy ? t('جارٍ الاستيراد…', 'Importing…') : t('استيراد وسائط', 'Import media')}
    </button>
  )
  if (!active) return null
  if (!loaded) return <div className="montage-empty">{t('جارٍ التحميل…', 'Loading…')}</div>
  if (loadError)
    return (
      <div className="montage-empty" role="alert">
        {t('تعذّر فتح الخط الزمني. بقي الملف الأصلي محفوظًا.', 'Cannot open this timeline. The original file is unchanged.')}
        <p>{loadError}</p>
      </div>
    )
  if (!selected)
    return (
      <div className="montage-empty">
        <Upload size={32} />
        <h2>{t('ابدأ بمقاطعك وصورك', 'Start with your footage')}</h2>
        <p>
          {t(
            'اختر فيديوهات وصورًا وملفات صوت. نحفظ نسخة داخل المشروع، ثم اكتب في المحادثة وش تبي نعدّل.',
            'Choose videos, photos and audio. Copies are saved in your project. Describe the edit in chat.'
          )}
        </p>
        {importer}
        {voiceStudio}
        {controls}
      </div>
    )

  const uuid = () => crypto.randomUUID()
  const point = pose(selected, local)
  const keys = selected.motion ?? []
  const nearby = keys.find((p) => Math.abs(p.at - point.at) < 0.5 / timeline.fps)
  const keyframe = (edit: Partial<typeof point>) =>
    patch({ motion: [...keys.filter((p) => p !== nearby), { ...point, ...edit }].sort((a, b) => a.at - b.at) })
  const field = (label: string, value: number, apply: (n: number) => void, min = 0, max = 3600, step = 0.01) => (
    <label className="montage-field">
      {label}
      <input
        className="montage-input montage-num"
        type="number"
        dir="ltr"
        key={selected.id + label + value}
        min={min}
        max={max}
        step={step}
        defaultValue={+value.toFixed(4)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const n = e.target.valueAsNumber
          if (n >= min && n <= max && n !== +value.toFixed(4)) apply(n)
          else e.target.value = String(+value.toFixed(4))
        }}
      />
    </label>
  )
  const group = scenes.filter((sc) => (sc.start === undefined) === (selected.start === undefined))
  const move = (d: number) => {
    const next = [...scenes]
    const other = group[group.indexOf(selected) + d]
    if (!other) return
    next[index] = other
    next[scenes.indexOf(other)] = selected
    change(next, selected.id)
  }
  const label = (sc: MontageScene) => sc.text || sc.src?.split(/[\\/]/).pop() || sc.id
  const duration = Math.max(0.01, total)
  const name = (kind: MontageScene['kind']) =>
    ({ audio: t('صوت', 'Audio'), image: t('صورة', 'Image'), clip: t('فيديو', 'Video'), text: t('نص', 'Text') })[kind]
  const lanes = [
    scenes.filter((sc) => sc.start === undefined),
    ...scenes.filter((sc) => sc.start !== undefined).map((sc) => [sc])
  ]
  return (
    <div className="montage-root cut-editor">
      <div className="montage-head" data-tour="montage-export">
        {importer}
        {voiceStudio}
        {controls}
        <select
          aria-label={t('المقاس', 'Format')}
          className="montage-input"
          value={timeline.preset}
          onChange={(e) => {
            const preset = e.target.value
            const [width, height] = MONTAGE_PRESETS[preset]
            setProject({ ...timeline, preset, width, height })
          }}
        >
          {timeline.preset === 'custom' && (
            <option value="custom">
              {timeline.width}×{timeline.height}
            </option>
          )}
          {Object.entries(MONTAGE_PRESETS).map(([k, [w, h]]) => (
            <option key={k} value={k}>
              {w}×{h}
            </option>
          ))}
        </select>
        {field(t('إطار/ث', 'FPS'), timeline.fps, (fps) => setProject({ ...timeline, fps }), 1, 240, 1)}
        <button
          className="btn btn-ghost"
          disabled={busy || exporting || !!progress || !total || !assets}
          onClick={() => {
            setPlaying(false)
            void onExport()
          }}
        >
          <Download size={15} />
          {t('تصدير الفيديو', 'Export video')}
        </button>
      </div>
      {(exporting || progress) && (
        <div className="montage-head">
          <progress value={progress?.done} max={progress?.total} />
          <span dir="auto">{destination}</span>
          <button className="btn btn-ghost" onClick={cancelExport} disabled={!progress}>
            {t('إلغاء', 'Cancel')}
          </button>
        </div>
      )}
      {exportMsg && (
        <div className="montage-export-msg">
          {exportMsg}
          {outPath && (
            <button className="btn btn-ghost" onClick={openOutFolder}>
              <FolderOpen size={14} />
              {t('فتح المجلد', 'Open folder')}
            </button>
          )}
        </div>
      )}
      {mediaError && (
        <div role="alert" className="montage-export-msg">
          {mediaError}
        </div>
      )}
      <EditDesk
        timeline={timeline}
        scene={selected}
        assets={assets}
        patch={patch}
        add={(list) => change([...scenes, ...list], list[0].id)}
        seek={seek}
        select={(id) => {
          setSelectedId(id)
          seek(starts[scenes.findIndex((s) => s.id === id)])
        }}
      />
      <div className="cut-view" aria-busy={!assets && !mediaError}>
        {!assets && !mediaError ? <span role="status">{t('جارٍ تجهيز المعاينة…', 'Preparing preview…')}</span> : <canvas ref={canvas} />}
      </div>
      <div className="montage-head">
        <button
          className="icon-btn"
          disabled={!assets || exporting || !!progress}
          title={t('تشغيل أو إيقاف', 'Play or pause')}
          onClick={() => {
            if (now >= total) seek(0)
            setPlaying(!playing)
          }}
        >
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button className="icon-btn" data-tour="montage-playback" title={t('الإطار السابق', 'Previous frame')} onClick={() => seek(now - 1 / timeline.fps)}>
          <ArrowLeft size={14} />
        </button>
        <span dir="ltr" className="mono">
          {fmtTime(now)} / {fmtTime(total)}
        </span>
        <button
          className="icon-btn"
          title={t('الإطار التالي', 'Next frame')}
          onClick={() => seek(Math.min(total, now + 1 / timeline.fps))}
        >
          <ArrowRight size={14} />
        </button>
        <button
          className="btn btn-ghost"
          disabled={local < 1 / timeline.fps || selected.duration - local < 1 / timeline.fps}
          onClick={() => {
            const parts = splitScene(selected, local, uuid())
            change([...scenes.slice(0, index), ...parts, ...scenes.slice(index + 1)], parts[1].id)
          }}
        >
          <Scissors size={14} />
          {t('تقسيم', 'Split')}
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => {
            const sc: MontageScene = { id: uuid(), kind: 'text', text: t('عنوان جديد', 'New title'), start: now, duration: 3 }
            change([...scenes, sc], sc.id)
          }}
        >
          <Type size={14} />
          {t('عنوان', 'Title')}
        </button>
        <label className="montage-field">
          {t('تكبير الخط', 'Zoom')}
          <input type="range" min={1} max={20} value={zoom} onChange={(e) => setZoom(+e.target.value)} />
        </label>
      </div>
      <span className="montage-res">
        {t(
          'اسحب حافة المقطع للقص، أو اسحب الطبقة لتحريكها زمنيًا.',
          'Drag a clip edge to trim or drag a layer to change its start.'
        )}
      </span>
      <div className="cut-scroll" dir="ltr">
        <div className="cut-track" style={{ width: zoom * 100 + '%' }}>
          <input
            aria-label={t('مؤشر الزمن', 'Playhead')}
            type="range"
            min={0}
            max={total}
            step="any"
            value={now}
            onChange={(e) => seek(+e.target.value)}
          />
          {lanes.map(
            (lane, i) =>
              lane.length > 0 && (
                <div key={i} className="cut-lane">
                  {lane.map((sc) => (
                    <button
                      key={sc.id}
                      title={label(sc)}
                      data-kind={sc.kind}
                      onPointerDown={(e) => dragClip(e, sc)}
                      aria-pressed={sc === selected}
                      style={{
                        left: (starts[scenes.indexOf(sc)] / duration) * 100 + '%',
                        width: (sc.duration / duration) * 100 + '%'
                      }}
                      onClick={() => {
                        setSelectedId(sc.id)
                        seek(starts[scenes.indexOf(sc)])
                      }}
                    >
                      <bdi>{label(sc)}</bdi> · {sc.duration.toFixed(2)}s
                    </button>
                  ))}
                </div>
              )
          )}
          <i style={{ left: (now / duration) * 100 + '%' }} />
        </div>
      </div>
      {selected.kind === 'audio' && (
        <AudioWave src={selectedMedia && 'src' in selectedMedia ? mediaSource(selectedMedia) : undefined} scene={selected} start={starts[index]} now={now} seek={seek} />
      )}
      <div className="montage-head">
        <strong>
          {name(selected.kind)} · <bdi>{label(selected)}</bdi>
        </strong>
        <button className="icon-btn" data-tour="montage-layers" title={t('تقديم', 'Move earlier')} disabled={selected === group[0]} onClick={() => move(-1)}>
          <ArrowLeft size={16} />
        </button>
        <button
          className="icon-btn"
          title={t('تأخير', 'Move later')}
          disabled={selected === group.at(-1)}
          onClick={() => move(1)}
        >
          <ArrowRight size={16} />
        </button>
        <button
          className="icon-btn"
          title={t('تكرار', 'Duplicate')}
          onClick={() => {
            const sc = {
              ...selected,
              id: uuid(),
              start: selected.start === undefined ? undefined : selected.start + selected.duration
            }
            change([...scenes.slice(0, index + 1), sc, ...scenes.slice(index + 1)], sc.id)
          }}
        >
          <Copy size={15} />
        </button>
        <button
          className="icon-btn montage-delete"
          title={t('حذف', 'Delete')}
          onClick={() => change(scenes.filter((s) => s !== selected))}
        >
          <Trash2 size={15} />
        </button>
      </div>
      <div className="montage-head">
        {selected.kind !== 'audio' && (
          <label className="montage-field">
            <input
              type="checkbox"
              checked={selected.start !== undefined}
              onChange={(e) => patch({ start: e.target.checked ? starts[index] : undefined })}
            />
            {t('طبقة مستقلة', 'Overlay')}
          </label>
        )}
        {selected.start !== undefined && field(t('البداية', 'Start'), selected.start, (start) => patch({ start }))}
        {field(t('المدة', 'Duration'), selected.duration, (duration) => patch({ duration }), 1 / timeline.fps)}
        {(selected.kind === 'clip' || selected.kind === 'audio') && (
          <>
            {field(
              t('قص البداية', 'Source in'),
              selected.trimStart ?? 0,
              (trimStart) =>
                patch({
                  trimStart,
                  duration: selected.duration + ((selected.trimStart ?? 0) - trimStart) / (selected.speed ?? 1)
                }),
              0,
              (selected.trimStart ?? 0) + (selected.duration - 1 / timeline.fps) * (selected.speed ?? 1)
            )}
            {field(
              t('السرعة', 'Speed'),
              selected.speed ?? 1,
              (speed) => patch({ speed, duration: (selected.duration * (selected.speed ?? 1)) / speed }),
              0.25,
              4
            )}
            {field(t('الصوت %', 'Volume %'), 100 * (selected.volume ?? 1), (n) => patch({ volume: n / 100 }), 0, 100, 1)}
            {field(t('دخول الصوت', 'Fade in'), selected.fadeIn ?? 0, (fadeIn) => patch({ fadeIn }))}
            {field(t('خروج الصوت', 'Fade out'), selected.fadeOut ?? 0, (fadeOut) => patch({ fadeOut }))}
          </>
        )}
        {selected.kind === 'text' && (
          <>
            <textarea
              className="montage-input montage-grow"
              dir="auto"
              value={selected.text ?? ''}
              onChange={(e) => patch({ text: e.target.value })}
            />
            {field(t('الخط', 'Font size'), selected.fontSize ?? 72, (fontSize) => patch({ fontSize }), 1, 2000, 1)}
            <input
              type="color"
              aria-label={t('لون النص', 'Text color')}
              value={selected.color ?? '#ffffff'}
              onChange={(e) => patch({ color: e.target.value })}
            />
          </>
        )}
        {selected.kind !== 'audio' && (
          <>
            {selected.kind !== 'text' && (
              <>
                <button
                  className="btn btn-ghost"
                  onClick={() => patch({ fit: selected.fit === 'contain' ? 'cover' : 'contain' })}
                >
                  {selected.fit === 'contain' ? t('احتواء', 'Contain') : t('ملء', 'Cover')}
                </button>
                {field(t('السطوع', 'Brightness'), selected.brightness ?? 1, (brightness) => patch({ brightness }), 0, 3)}
                {field(t('التباين', 'Contrast'), selected.contrast ?? 1, (contrast) => patch({ contrast }), 0, 3)}
                {field(t('التشبع', 'Saturation'), selected.saturation ?? 1, (saturation) => patch({ saturation }), 0, 3)}
              </>
            )}
            <select
              className="montage-input"
              aria-label={t('الانتقال', 'Transition')}
              value={selected.transitionIn ?? 'none'}
              onChange={(e) => patch({ transitionIn: e.target.value })}
            >
              {MONTAGE_TRANSITIONS.map((v, i) => (
                <option key={v} value={v}>
                  {t(['قطع', 'تلاشي', 'انزلاق', 'تكبير', 'مسح', 'فتحة دائرية', 'صعود', 'ضباب', 'ستارة', 'دوران', 'وميض'][i], v)}
                </option>
              ))}
            </select>
            {field(t('زمن الانتقال', 'Transition time'), selected.transitionDuration ?? 0.5, (transitionDuration) =>
              patch({ transitionDuration })
            )}
          </>
        )}
      </div>
      {selected.kind !== 'audio' && (
        <div className="montage-head cut-motion">
          <button
            className="btn btn-ghost"
            onClick={() => (nearby ? patch({ motion: keys.filter((k) => k !== nearby) }) : keyframe({}))}
          >
            <Diamond size={14} />
            {nearby ? t('حذف النقطة', 'Remove key') : t('نقطة حركة', 'Keyframe')}
          </button>
          {keys
            .filter((k) => k.at >= (selected.motionOffset ?? 0) && k.at <= (selected.motionOffset ?? 0) + selected.duration)
            .map((k) => (
              <button
                className="montage-input"
                key={k.at}
                onClick={() => seek(starts[index] + k.at - (selected.motionOffset ?? 0))}
              >
                {(k.at - (selected.motionOffset ?? 0)).toFixed(2)}s
              </button>
            ))}
          {field('X %', point.x * 100, (x) => keyframe({ x: x / 100 }), -500, 500)}
          {field('Y %', point.y * 100, (y) => keyframe({ y: y / 100 }), -500, 500)}
          {field(t('الحجم %', 'Scale %'), point.scale * 100, (n) => keyframe({ scale: n / 100 }), 1, 2000, 1)}
          {field(t('الدوران', 'Rotation'), point.rotation, (rotation) => keyframe({ rotation }), -3600, 3600)}
          {field(t('الظهور %', 'Opacity %'), point.opacity * 100, (n) => keyframe({ opacity: n / 100 }), 0, 100, 1)}
        </div>
      )}
      <p>
        {t(
          'اكتب في المحادثة مثلًا «احذف أول ثانيتين وقرّب الصورة تدريجيًا وأضف عنوانًا».',
          'Try asking in chat “Trim the first two seconds, slowly zoom in and add a title.”'
        )}
      </p>
    </div>
  )
}
