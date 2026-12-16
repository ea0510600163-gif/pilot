import { useWorkshop } from './WorkshopControls'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlignCenter, AlignLeft, AlignRight, Box, Clapperboard, Code2, Copy, Download, Film, FolderOpen, Image as ImageIcon,
  LoaderCircle, Music, Palette, Pause, PersonStanding, Play, Plus, Trash2, Type, X
} from 'lucide-react'
import {
  MONTAGE_FIGURE_ANIMATIONS, MONTAGE_PRESETS, MONTAGE_THEMES, MONTAGE_TRANSITIONS, isSafeColor, model3dAssetKey, normalizeTimeline, parseTimelineText,
  sceneStartTimes, timelineDuration, type MontageModel3dSpec, type MontageScene, type MontageSceneKind, type MontageTimeline
} from '@shared/montage'
import type { GameStockItem } from '@shared/gameScene'
import { generateMusicWav } from '@shared/montageMusic'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { activeSceneIndex, renderMontageFrameAsync, type EngineAssets } from '@/lib/montageEngine'
import { preloadModel3d, renderModel3dFrame } from '@/lib/montage3d'

type MontageProject = MontageTimeline

const PRESETS: Record<string, [number, number]> = { ...MONTAGE_PRESETS, custom: [1920, 1080] }
const THEME_NAMES = Object.keys(MONTAGE_THEMES)

const safeColor = (v: unknown, fallback: string): string => (isSafeColor(v) ? String(v) : fallback)

const fmtTime = (sec: number): string => {
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

function seekVideo(v: HTMLVideoElement, target: number): Promise<boolean> {
  return new Promise((res) => {
    const settled = () => v.readyState >= 2 && Math.abs(v.currentTime - target) <= 0.05
    if (settled()) { res(true); return }
    const done = () => { cleanup(); res(settled()) }
    const cleanup = () => { v.removeEventListener('seeked', done); window.clearTimeout(timer) }
    const timer = window.setTimeout(done, 2000)
    v.addEventListener('seeked', done, { once: true })
    try { v.currentTime = target } catch { done() }
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image()
    img.onload = () => res(img)
    img.onerror = () => rej(new Error(`تعذّر تحميل الصورة: ${src}`))
    img.src = src
  })
}

function loadVideo(src: string): Promise<HTMLVideoElement> {
  return new Promise((res, rej) => {
    const v = document.createElement('video')
    v.src = src
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.onloadedmetadata = () => res(v)
    v.onerror = () => rej(new Error(`تعذّر تحميل المقطع: ${src}`))
  })
}

async function buildAssets(
  tl: MontageTimeline,
  urlFor: (src: string) => string | null,
  strict = false
): Promise<EngineAssets> {
  const assets: EngineAssets = { images: {}, videos: {}, renderModel3d: renderModel3dFrame }
  const seen = new Set<string>()
  const seenModels = new Set<string>()
  const failures: string[] = []
  for (const sc of tl.scenes) {
    if (!sc.src || (sc.kind !== 'clip' && sc.kind !== 'image') || seen.has(sc.src)) continue
    seen.add(sc.src)
    const url = urlFor(sc.src)
    if (!url) { failures.push(sc.src); continue }
    try {
      if (sc.kind === 'clip') assets.videos[sc.src] = await loadVideo(url)
      else assets.images[sc.src] = await loadImage(url)
    } catch {
      failures.push(sc.src)
    }
  }
  for (const sc of tl.scenes) {
    if (sc.kind !== 'model3d') continue
    const key = model3dAssetKey(sc.model3d)
    if (!key || seenModels.has(key)) continue
    seenModels.add(key)
    const url = urlFor(key)
    if (!url) { failures.push(key); continue }
    try {
      await preloadModel3d(key, url)
    } catch {
      failures.push(key)
    }
  }
  if (strict && failures.length) throw new Error(`تعذّر تحميل أصول مطلوبة للتصدير: ${failures.join('، ')}`)
  return assets
}

let montageExportActive = false
let montageActiveJobId: string | null = null

type MontageProgress = { done: number; total: number }
const progressSubs = new Set<(p: MontageProgress | null) => void>()
const emitProgress = (p: MontageProgress | null): void => {
  for (const fn of progressSubs) fn(p)
}

interface ExportJobPayload {
  jobId: string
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
  const idx = activeSceneIndex(tl, job.at)
  const sc = tl.scenes[idx >= 0 ? idx : tl.scenes.length - 1]
  const scene = sc ? `${sc.id} (${sc.kind})` : '—'
  try {
    const assets = await buildAssets(tl, (src) => job.assets[src] ?? null, true)
    if (sc?.kind === 'clip' && sc.src && assets.videos[sc.src]) {
      const localT = job.at - (sceneStartTimes(tl)[idx] ?? 0)
      await seekVideo(assets.videos[sc.src], (sc.trimStart ?? 0) + localT)
    }
    const canvas = document.createElement('canvas')
    canvas.width = tl.width
    canvas.height = tl.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('تعذّر إنشاء سياق الرسم')
    await renderMontageFrameAsync(ctx, tl, job.at, assets)
    return { scene, data: canvas.toDataURL('image/jpeg', 0.86).split(',')[1] ?? '' }
  } catch (e) {
    return { scene, error: String((e as { message?: unknown })?.message ?? e) }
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
      montageExportActive = true
      montageActiveJobId = job.jobId
      void (async () => {
        try {
          const tl = job.timeline
          const assets = await buildAssets(tl, (src) => job.assets[src] ?? null, true)
          const canvas = document.createElement('canvas')
          canvas.width = tl.width
          canvas.height = tl.height
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('تعذّر إنشاء سياق الرسم للتصدير')
          const starts = sceneStartTimes(tl)
          let chunk: Array<{ i: number; data: ArrayBuffer }> = []
          let saved = 0
          const flush = async () => {
            if (!chunk.length) return
            const batch = chunk
            const r = await window.nt.montage.writeFrames(job.jobId, batch)
            if (!r.ok || r.skipped > 0) throw new Error(`تعذّر حفظ إطارات التصدير في المشروع (كُتب ${r.written}، تُرك ${r.skipped})`)
            chunk = []
            saved += r.written
            emitProgress({ done: saved, total: job.frameCount })
          }
          for (let i = 0; i < job.frameCount; i++) {
            const t = i / tl.fps
            const idx = activeSceneIndex(tl, t)
            const sc = idx >= 0 ? tl.scenes[idx] : undefined
            if (sc?.kind === 'clip' && sc.src && assets.videos[sc.src]) {
              const localT = t - (starts[idx] ?? 0)
              const okSeek = await seekVideo(assets.videos[sc.src], (sc.trimStart ?? 0) + localT)
              if (!okSeek) throw new Error(`تعذّر الانتقال الدقيق في المقطع ${sc.src} عند ${((sc.trimStart ?? 0) + localT).toFixed(2)}s`)
            }
            await renderMontageFrameAsync(ctx, tl, t, assets)
            const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.92))
            if (!blob) throw new Error(`تعذّر التقاط الإطار ${i}`)
            chunk.push({ i, data: await blob.arrayBuffer() })
            if (chunk.length >= 12) await flush()
            if (i % 4 === 3) await new Promise<void>((res) => window.setTimeout(res, 0))
          }
          await flush()
          const fin = await window.nt.montage.finishExport(job.jobId)
          if (!fin.ok) throw new Error(fin.message)
        } catch (e) {
          await window.nt.montage.failExport(job.jobId, String((e as { message?: unknown })?.message ?? e))
        } finally {
          busyRef.current = false
          montageExportActive = false
          montageActiveJobId = null
          emitProgress(null)
        }
      })()
    })
    return off
  }, [])
  return null
}

function blankTimeline(): MontageTimeline {
  return {
    title: '',
    theme: 'sunrise',
    preset: 'youtube',
    width: 1920,
    height: 1080,
    fps: 30,
    scenes: [],
    audio: { volume: 0.8, fadeIn: 0.4, fadeOut: 0.8 },
    render: { out: 'out/montage.mp4', codec: 'h264' }
  } as MontageTimeline
}

const KIND_ICONS: Array<{ kind: MontageSceneKind; icon: typeof Type; ar: string; en: string }> = [
  { kind: 'text', icon: Type, ar: 'نص', en: 'Text' },
  { kind: 'character', icon: PersonStanding, ar: 'شخصية', en: 'Character' },
  { kind: 'model3d', icon: Box, ar: 'مجسّم ثلاثي', en: '3D model' },
  { kind: 'draw', icon: Code2, ar: 'رسم برمجي', en: 'Code draw' },
  { kind: 'clip', icon: Film, ar: 'مقطع', en: 'Clip' },
  { kind: 'image', icon: ImageIcon, ar: 'صورة', en: 'Image' },
  { kind: 'color', icon: Palette, ar: 'لون', en: 'Color' }
]

export default function MontagePane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const running = useStore((s) => s.running)
  const notify = useStore((s) => s.notify)
  const { draft, value: project, edit: setProject, controls } = useWorkshop<MontageProject | null>(null, window.nt.montage.writeTimeline, value => JSON.stringify(normalizeTimeline(value) ?? value, null, 2))
  const [loaded, setLoaded] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [now, setNow] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const [progress, setProgress] = useState<MontageProgress | null>(null)
  const [destination, setDestination] = useState<string | null>(null)
  const [outPath, setOutPath] = useState<string | null>(null)
  const [stockItems, setStockItems] = useState<GameStockItem[]>([])

  useEffect(() => {
    const fn = (p: MontageProgress | null) => setProgress(p)
    progressSubs.add(fn)
    return () => {
      progressSubs.delete(fn)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    let alive = true
    void window.nt.game
      .stock()
      .then((items) => { if (alive) setStockItems(items as unknown as GameStockItem[]) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [active])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [audioOpen, setAudioOpen] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const assetsRef = useRef<EngineAssets>({ images: {}, videos: {}, renderModel3d: renderModel3dFrame })
  const drawPendingRef = useRef(false)
  const drawSeqRef = useRef(0)
  const projectRef = useRef<MontageProject | null>(null)
  const nowRef = useRef(0)
  const playingRef = useRef(false)
  const musicUrlRef = useRef<{ key: string; url: string } | null>(null)
  const musicLongWarnedRef = useRef(false)

  projectRef.current = project
  nowRef.current = now
  playingRef.current = playing && active

  const resumeAudioIfPlaying = (a: HTMLAudioElement | null): void => {
    const tl = projectRef.current
    if (!a || !playingRef.current || !tl) return
    const dur = timelineDuration(tl)
    a.currentTime = dur > 0 ? nowRef.current % dur : 0
    void a.play().catch(() => undefined)
  }

  useEffect(() => {
    if (!sessionId || !active) return
    let alive = true
    const revision = draft.revision()
    const fail = (message: string | null) => {
      if (!alive || !draft.load(null, revision)) return
      setLoadError(message)
      setPlaying(false)
    }
    void window.nt.fs.read(sessionId, '.agent/montage.json').then(raw => {
      if (!alive) return
      const parsed = parseTimelineText(raw)
      if (!parsed.ok) return fail(parsed.error)
      const before = draft.snapshot().value
      if (!draft.load(parsed.value, revision)) return
      setLoadError(null)
      if (draft.snapshot().value === before) return
      setSelectedId(prev => parsed.value.scenes.some(sc => sc.id === prev) ? prev : parsed.value.scenes[0]?.id ?? null)
      setNow(0)
      setPlaying(false)
    }).catch(e => {
      const message = String(e.message ?? e)
      fail(message.includes('غير موجود') ? null : message)
    }).finally(() => { if (alive) setLoaded(true) })
    return () => { alive = false }
  }, [sessionId, treeRev, active, draft])

  const assetSig = (project?.scenes ?? []).filter((s) => s.kind === 'clip' || s.kind === 'image' || s.kind === 'model3d').map((s) => `${s.kind}:${s.kind === 'model3d' ? (model3dAssetKey(s.model3d) ?? 'figure') : (s.src ?? '')}`).join('|')

  useEffect(() => {
    if (!project || !sessionId || !active) return
    let alive = true
    void (async () => {
      const next: EngineAssets = { images: {}, videos: {}, renderModel3d: renderModel3dFrame }
      const seen = new Set<string>()
      const seenModels = new Set<string>()
      for (const sc of project.scenes) {
        if (!sc.src || (sc.kind !== 'clip' && sc.kind !== 'image') || seen.has(sc.src)) continue
        seen.add(sc.src)
        const url = await window.nt.montage.assetUrl(sessionId, sc.src).catch(() => null)
        if (!url || !alive) continue
        try {
          if (sc.kind === 'clip') next.videos[sc.src] = await loadVideo(url)
          else next.images[sc.src] = await loadImage(url)
        } catch {}
      }
      for (const sc of project.scenes) {
        if (sc.kind !== 'model3d') continue
        const key = model3dAssetKey(sc.model3d)
        if (!key || seenModels.has(key)) continue
        seenModels.add(key)
        const url = sc.model3d?.stock
          ? await window.nt.game.stockUrl(sc.model3d.stock).catch(() => null)
          : await window.nt.montage.assetUrl(sessionId, sc.model3d?.src ?? '').catch(() => null)
        if (!url || !alive) continue
        try {
          await preloadModel3d(key, url)
        } catch {}
      }
      if (alive) assetsRef.current = next
    })()
    return () => { alive = false }
  }, [assetSig, sessionId, active])

  const total = useMemo(() => (project ? timelineDuration(project) : 0), [project])
  useEffect(() => {
    setNow(time => Math.min(time, total))
    if (!total) setPlaying(false)
  }, [total])
  const progressPct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
  const starts = useMemo(() => (project ? sceneStartTimes(project) : []), [project])

  useEffect(() => {
    if (!project) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let raf = 0
    let last = performance.now()
    let lastTl: MontageProject | null = null
    let lastNow = NaN
    let lastAssets: EngineAssets | null = null
    let retryAfter = 0
    const loop = (ts: number) => {
      if (!active) return
      const dt = Math.min(0.1, (ts - last) / 1000)
      last = ts
      const tl = projectRef.current
      if (tl && canvas.clientWidth > 0) {
        if (playingRef.current) {
          const dur = timelineDuration(tl)
          let v = nowRef.current + dt
          if (dur > 0 && v >= dur) {
            v = 0
            if (audioRef.current?.src) audioRef.current.currentTime = 0
          }
          nowRef.current = v
          setNow(v)
        }
        if (montageExportActive) {
          lastTl = null
          lastNow = NaN
          lastAssets = null
        } else if (playingRef.current || tl !== lastTl || nowRef.current !== lastNow || assetsRef.current !== lastAssets) {
          const idx = activeSceneIndex(tl, nowRef.current)
          const sc = idx >= 0 ? tl.scenes[idx] : undefined
          if (sc?.kind === 'clip' && sc.src && assetsRef.current.videos[sc.src]) {
            const v = assetsRef.current.videos[sc.src]
            const target = (sc.trimStart ?? 0) + (nowRef.current - (starts[idx] ?? 0))
            if (Math.abs(v.currentTime - target) > 0.06) void seekVideo(v, target)
          }
          if (!drawPendingRef.current && ts >= retryAfter) {
            drawPendingRef.current = true
            const seq = ++drawSeqRef.current
            const frameTl = tl
            const frameNow = nowRef.current
            const frameAssets = assetsRef.current
            void renderMontageFrameAsync(ctx, frameTl, frameNow, frameAssets)
              .then(() => {
                if (drawSeqRef.current !== seq || projectRef.current !== frameTl) return
                retryAfter = 0
                lastTl = frameTl
                lastNow = frameNow
                lastAssets = frameAssets
              })
              .catch((e) => {
                if (drawSeqRef.current !== seq || projectRef.current !== frameTl) return
                retryAfter = performance.now() + 1000
                lastTl = null
                ctx.fillStyle = '#3a1522'
                ctx.fillRect(0, 0, frameTl.width, frameTl.height)
                ctx.fillStyle = '#ffffff'
                ctx.font = `700 ${Math.max(18, frameTl.width * 0.02)}px sans-serif`
                ctx.textAlign = 'center'
                ctx.fillText(String((e as { message?: unknown })?.message ?? e).slice(0, 80), frameTl.width / 2, frameTl.height / 2)
              })
              .finally(() => {
                drawPendingRef.current = false
              })
          }
        }
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [project?.width, project?.height, starts, active])

  const generatedAudio = !!project?.audio?.generated
  useEffect(() => {
    const audio = audioRef.current
    return () => {
      audio?.pause()
      audio?.removeAttribute('src')
      audio?.load()
      if (musicUrlRef.current) URL.revokeObjectURL(musicUrlRef.current.url)
      musicUrlRef.current = null
    }
  }, [generatedAudio, project?.audio?.src])

  useEffect(() => {
    const generated = project?.audio?.generated
    const key = generated ? JSON.stringify({ g: generated, total }) : ''
    if (!project || !generated || !key) return
    if (total > 60) {
      if (musicUrlRef.current) {
        URL.revokeObjectURL(musicUrlRef.current.url)
        musicUrlRef.current = null
        if (audioRef.current) {
          audioRef.current.removeAttribute('src')
          audioRef.current.load()
        }
      }
      if (!musicLongWarnedRef.current) {
        musicLongWarnedRef.current = true
        notify(L(lang, 'الموسيقى المولّدة تقتصر على خطوط حتى 60 ثانية — بدّل إلى «ملف» وحدّد ملف صوت لخط أطول', 'Generated music is limited to timelines up to 60s — switch to “File” and set an audio file for longer timelines'), 'warn')
      }
      return
    }
    musicLongWarnedRef.current = false
    if (musicUrlRef.current?.key === key) return
    const timer = window.setTimeout(() => {
      if (musicUrlRef.current?.key === key) return
      const url = URL.createObjectURL(new Blob([generateMusicWav(generated, Math.max(1, total)).buffer as ArrayBuffer], { type: 'audio/wav' }))
      if (musicUrlRef.current) URL.revokeObjectURL(musicUrlRef.current.url)
      musicUrlRef.current = { key, url }
      if (audioRef.current) {
        audioRef.current.src = url
        audioRef.current.load()
        resumeAudioIfPlaying(audioRef.current)
      }
    }, 600)
    return () => window.clearTimeout(timer)
  }, [project?.audio?.generated, total, project])

  useEffect(() => {
    const src = project?.audio?.src
    if (generatedAudio || !src || !sessionId || !audioRef.current) return
    let alive = true
    void window.nt.montage.assetUrl(sessionId, src).then((url) => {
      if (!alive || !url || !audioRef.current) return
      audioRef.current.src = url
      audioRef.current.load()
      resumeAudioIfPlaying(audioRef.current)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [generatedAudio, project?.audio?.src, sessionId])

  useEffect(() => {
    const a = audioRef.current
    if (!a || !project) return
    a.volume = Math.max(0, Math.min(1, project.audio?.volume ?? 0.8))
    if (!active) {
      a.pause()
      return
    }
    if (playing && a.src) {
      a.currentTime = total > 0 ? now % total : 0
      void a.play().catch(() => undefined)
    } else {
      a.pause()
    }
  }, [playing, active, project?.audio?.src, project?.audio?.volume, total])

  const selected = project?.scenes.find((sc) => sc.id === selectedId) ?? project?.scenes[0]

  const patchProject = (patch: Partial<MontageProject>) => {
    setProject((prev) => (prev ? { ...prev, ...patch } : prev))
  }

  const patchScene = (id: string, patch: Partial<MontageScene>) => {
    setProject((prev) => (prev ? { ...prev, scenes: prev.scenes.map((sc) => (sc.id === id ? { ...sc, ...patch } : sc)) } : prev))
  }

  const seek = (time: number) => {
    setNow(time)
    const audio = audioRef.current
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) audio.currentTime = time % audio.duration
  }

  const addScene = (kind: MontageSceneKind) => {
    const id = `scene-${Date.now().toString(36)}`
    const base: MontageScene = {
      id,
      kind,
      duration: 4,
      fontSize: 84,
      color: '#ffffff',
      background: '#241f3a',
      transitionIn: 'fade',
      transitionDuration: 0.5,
      fit: 'cover',
      align: 'center'
    }
    if (kind === 'text') base.text = L(lang, 'نص جديد', 'New text')
    if (kind === 'character') {
      base.text = ''
      base.character = {
        path: [{ at: 0, value: 0.18 }, { at: 4, value: 0.78 }],
        mood: [{ at: 0, value: 1 }],
        scale: 1.1,
        groundY: 0.82
      }
    }
    if (kind === 'model3d') {
      base.text = ''
      base.model3d = {
        figure: 'cartoon',
        animation: 'wave',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
        spinY: 0,
        bob: 0,
        ground: true,
        camera: { azimuth: 0.6, orbit: 0.25 }
      }
    }
    setProject((prev) => (prev ? { ...prev, scenes: [...prev.scenes, base] } : prev))
    setSelectedId(id)
    seek(total)
    setShowAdd(false)
  }

  const removeScene = (id: string) => {
    setProject((prev) => (prev ? { ...prev, scenes: prev.scenes.filter((sc) => sc.id !== id) } : prev))
    if (project) {
      const i = project.scenes.findIndex(sc => sc.id === id)
      setSelectedId(project.scenes[i + 1]?.id ?? project.scenes[i - 1]?.id ?? null)
      seek(starts[project.scenes[i + 1] ? i : i - 1] ?? 0)
    }
  }

  const createProject = (tl: MontageTimeline) => {
    setProject(tl)
    setSelectedId(tl.scenes[0]?.id ?? null)
    setNow(0)
    setPlaying(false)
    setLoadError(null)
  }

  const onExport = async () => {
    if (!sessionId || exporting) return
    setExporting(true)
    const flushed = await draft.flush()
    if (!flushed) {
      setExporting(false)
      setExportMsg(L(lang, 'تعذّر حفظ الخط الزمني قبل التصيير — لم يبدأ التصيير.', 'Could not save the timeline before rendering — render not started.'))
      return
    }
    setExportMsg(null)
    setOutPath(null)
    try {
      const chosen = await window.nt.montage.chooseOut(sessionId)
      if (!chosen) return
      setDestination(chosen)
      const ext = chosen.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '.mp4'
      const compat: Record<string, string[]> = { '.webm': ['vp8', 'vp9'], '.mp4': ['h264', 'h265'], '.mov': ['h264', 'h265'], '.mkv': ['h264', 'h265', 'vp8', 'vp9'] }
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
      void window.nt.montage.failExport(montageActiveJobId, L(lang, 'ألغاه المستخدم من واجهة المونتاج.', 'Cancelled by the user from the Montage pane.'))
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

  const copyOutPath = () => {
    if (!outPath) return
    void window.nt.clipboard
      .writeText(outPath)
      .then((okCopy) => {
        if (okCopy) notify(L(lang, 'نُسخ مسار الفيديو', 'Video path copied'), 'info')
      })
      .catch(() => undefined)
  }

  if (loaded && loadError) {
    return (
      <div className="montage-empty">
        <Clapperboard size={40} strokeWidth={1.2} className="text-faint" />
        <p className="t-md font-semibold">{L(lang, 'الخط الزمني تالف أو غير صالح', 'Timeline is corrupt or invalid')}</p>
        <pre className="montage-export-msg mono" dir="auto">{loadError}</pre>
        <button type="button" className="btn btn-brass" onClick={() => createProject(blankTimeline())}>
          <Plus size={14} /> {L(lang, 'البدء من جديد (استبدال الخط الزمني)', 'Start over (replace timeline)')}
        </button>
      </div>
    )
  }

  if (loaded && !project) {
    return (
      <div className="montage-empty">
        <Clapperboard size={44} strokeWidth={1.1} className="text-faint" />
        <p className="t-md font-semibold">{L(lang, 'استوديو المونتاج جاهز', 'Montage studio is ready')}</p>
        <p className="t-xs text-mute">{L(lang, 'أنشئ خطاً زمنياً جديداً بالمقاس والثيم والصوت الذي تريده — كل شيء مدمج ويعمل فوراً بلا تنزيل.', 'Create a new timeline at any size, theme and sound — everything is built in and works immediately, zero downloads.')}</p>
        <div className="montage-empty-actions">
          <button type="button" className="btn btn-brass" onClick={() => createProject(blankTimeline())}>
            <Plus size={14} /> {L(lang, 'مشروع جديد', 'New project')}
          </button>
        </div>
      </div>
    )
  }

  if (!project) return <div className="montage-empty"><Clapperboard size={32} className="text-faint" /></div>

  const index = selected ? project.scenes.indexOf(selected) : -1
  const arrange = (action: 'earlier' | 'later' | 'copy') => {
    if (!selected) return
    const scenes = [...project.scenes]
    const target = index + (action === 'earlier' ? -1 : 1)
    const item = action === 'copy' ? { ...selected, id: crypto.randomUUID() } : scenes.splice(index, 1)[0]
    scenes.splice(target, 0, item)
    patchProject({ scenes })
    setSelectedId(item.id)
    seek(sceneStartTimes({ ...project, scenes })[target])
  }

  const pctTs = (v: number) => (total > 0 ? `${(v / total) * 100}%` : '0%')
  const tickStep = Math.max(1, Math.ceil(total / 12))
  const ticks = Array.from({ length: Math.floor(total / tickStep) + 1 }, (_, i) => i * tickStep)
  const charSpec = selected?.character
  const moodEnd = charSpec?.mood?.length ? charSpec.mood[charSpec.mood.length - 1].value : 1
  const pathEnd = charSpec?.path?.length ? charSpec.path[charSpec.path.length - 1].value : 0.85
  const modelSpec: MontageModel3dSpec = selected?.kind === 'model3d' ? (selected.model3d ?? {}) : {}
  const modelMode: 'figure' | 'stock' | 'src' = modelSpec.stock ? 'stock' : modelSpec.src ? 'src' : 'figure'
  const stockCategories = [...new Set(stockItems.map((s) => s.category))]
  const selectedStockItem = modelSpec.stock ? stockItems.find((s) => s.id === modelSpec.stock) : undefined
  const patchModel = (patch: Partial<MontageModel3dSpec>) => {
    if (!selected) return
    patchScene(selected.id, { model3d: { ...(selected.model3d ?? {}), ...patch } })
  }
  const patchModelCamera = (patch: Partial<NonNullable<MontageModel3dSpec['camera']>>) => {
    patchModel({ camera: { azimuth: 0.6, orbit: 0, ...(selected?.model3d?.camera ?? {}), ...patch } })
  }
  const modelScale = typeof modelSpec.scale === 'number' ? modelSpec.scale : Array.isArray(modelSpec.scale) ? modelSpec.scale[0] : 1

  return (
    <div className="montage-root">
      <div className="montage-head">
        {controls}
        <select
          className="montage-input"
          value={project.preset ?? 'youtube'}
          aria-label={L(lang, 'المقاس', 'Preset')}
          onChange={(e) => {
            const preset = e.target.value
            const [w, h] = PRESETS[preset] ?? PRESETS.youtube
            patchProject(preset === 'custom' ? { preset } : { preset, width: w, height: h })
          }}
        >
          <option value="youtube">16:9 · 1920×1080</option>
          <option value="shorts">9:16 · 1080×1920</option>
          <option value="square">1:1 · 1080×1080</option>
          <option value="uhd">4K · 3840×2160</option>
          <option value="custom">{L(lang, 'مخصص', 'Custom')}</option>
        </select>
        {project.preset === 'custom' && (
          <>
            <input className="montage-input mono montage-num" type="number" min={16} max={7680} step={2} dir="ltr" key={`w${project.width}`} defaultValue={project.width} aria-label={L(lang, 'العرض', 'Width')} onBlur={(e) => { const w = Math.round(Number(e.target.value)); if (Number.isFinite(w) && w >= 16 && w <= 7680) patchProject({ width: w }) }} />
            <span className="text-faint">×</span>
            <input className="montage-input mono montage-num" type="number" min={16} max={7680} step={2} dir="ltr" key={`h${project.height}`} defaultValue={project.height} aria-label={L(lang, 'الارتفاع', 'Height')} onBlur={(e) => { const h = Math.round(Number(e.target.value)); if (Number.isFinite(h) && h >= 16 && h <= 7680) patchProject({ height: h }) }} />
          </>
        )}
        <select className="montage-input mono" value={project.fps} aria-label="fps" onChange={(e) => patchProject({ fps: Number(e.target.value) })}>
          {[24, 25, 30, 50, 60].map((f) => <option key={f} value={f}>{f}fps</option>)}
        </select>
        <span className="montage-themes" role="group" aria-label={L(lang, 'الثيم', 'Theme')}>
          {THEME_NAMES.map((name) => (
            <button
              key={name}
              type="button"
              className="montage-theme-dot"
              data-active={(project.theme ?? 'sunrise') === name}
              title={name}
              aria-label={name}
              style={{ background: `linear-gradient(180deg, ${MONTAGE_THEMES[name].skyTop} 55%, ${MONTAGE_THEMES[name].ground} 55%)` }}
              onClick={() => patchProject({ theme: name })}
            />
          ))}
        </span>
        <span className="montage-res mono" dir="ltr">{project.width}x{project.height}</span>
        <span className="flex-1" />
        <button type="button" className="btn btn-brass" disabled={exporting || !!progress || !total || (!!project.audio?.generated && total > 60)} onClick={() => void onExport()}>
          {exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
          {exporting ? L(lang, 'جارٍ التصيير…', 'Rendering…') : L(lang, 'تصدير الفيديو', 'Export video')}
        </button>
      </div>

      {(exporting || progress || exportMsg || outPath) && (
        <div className="montage-export-status" role="status">
          <div className="montage-export-line">
            {(destination || outPath) && <>
              <span>{outPath ? L(lang, 'تم التصدير', 'Exported') : L(lang, 'وجهة التصدير', 'Destination')}</span>
              <span className="mono" dir="ltr">{outPath ?? destination}</span>
            </>}
            {exporting && progress && (
              <button type="button" className="btn btn-ghost" onClick={cancelExport}>
                <X size={13} /> {L(lang, 'إلغاء التصيير', 'Cancel render')}
              </button>
            )}
            {outPath && !progress && (
              <>
                <button type="button" className="btn btn-ghost" onClick={openOutFolder}>
                  <FolderOpen size={13} /> {L(lang, 'فتح المجلد', 'Open folder')}
                </button>
                <button type="button" className="btn btn-ghost" onClick={copyOutPath}>
                  <Copy size={13} /> {L(lang, 'نسخ المسار', 'Copy path')}
                </button>
              </>
            )}
          </div>
          {progress && (
            <>
              <div className="montage-progress" aria-hidden="true"><span style={{ width: `${progressPct}%` }} /></div>
              <span className="t-xs text-mute">
                {L(lang, `جارٍ تصيير الإطار ${progress.done} من ${progress.total} (${progressPct}٪) — يمكنك التعديل أثناء التصيير`, `Rendering frame ${progress.done} of ${progress.total} (${progressPct}%) — you can edit while it renders`)}
              </span>
            </>
          )}
          {exportMsg && <pre className="montage-export-msg mono" dir="auto">{exportMsg}</pre>}
        </div>
      )}

      <div className="montage-stage" style={{ width: `min(100%, calc(54vh * ${project.width} / ${project.height}))` }}>
        <canvas ref={canvasRef} width={project.width} height={project.height} className="montage-canvas" />
        {exporting && <div className="montage-render-bar" aria-hidden="true" />}
        {running && !exporting && (
          <div className="montage-working" role="status" aria-live="polite" data-empty={total === 0}>
            <span className="montage-working-ring" aria-hidden="true" />
            <span className="montage-working-text">
              {total === 0
                ? L(lang, 'النموذج يبني الخط الزمني…', 'The model is building the timeline…')
                : L(lang, 'النموذج يعمل على هذا الخط الزمني…', 'The model is working on this timeline…')}
            </span>
          </div>
        )}
      </div>

      <div className="montage-transport">
        <button type="button" className="icon-btn" aria-label={playing ? L(lang, 'إيقاف مؤقت', 'Pause') : L(lang, 'تشغيل', 'Play')} disabled={!total} onClick={() => setPlaying((v) => !v)}>
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <span className="mono t-xs text-mute shrink-0" dir="ltr">{fmtTime(now)} / {fmtTime(total)}</span>
        <input type="range" className="montage-scrub" min={0} max={Math.max(total, 0.01)} step={0.01} value={now} dir="ltr" aria-label={L(lang, 'الزمن', 'Time')} onChange={(e) => seek(Number(e.target.value))} />
        <span className="mono t-xs text-faint shrink-0" dir="ltr">{project.width}x{project.height}@{project.fps}</span>
      </div>

      <div className="montage-timeline" dir="ltr">
        <div className="montage-ruler">
          {ticks.map((t) => <span key={t} className="montage-tick mono" style={{ left: pctTs(t) }}>{t}s</span>)}
          <span className="montage-playhead" style={{ left: pctTs(now) }} />
        </div>
        <div className="montage-track">
          <span className="montage-track-label">VIDEO</span>
          {project.scenes.map((sc, i) => (
            <button
              key={sc.id}
              type="button"
              className="montage-block"
              data-kind={sc.kind}
              data-selected={selected?.id === sc.id}
              style={{ left: pctTs(starts[i] ?? 0), width: pctTs(Math.max(0, sc.duration)) }}
              onClick={() => { setSelectedId(sc.id); seek(starts[i] ?? 0) }}
            >
              <span className="montage-block-name">{sc.text || (sc.kind === 'model3d' ? (sc.model3d?.stock ?? sc.model3d?.src?.split('/').pop() ?? `cartoon · ${sc.model3d?.animation ?? 'idle'}`) : sc.src) || sc.kind}</span>
              <span className="mono montage-block-dur">{sc.duration.toFixed(1)}s</span>
            </button>
          ))}
        </div>
        <div className="montage-track montage-track-small">
          <span className="montage-track-label">AUDIO</span>
          <div className="montage-block montage-block-audio" style={{ left: 0, width: '100%' }}>
            <Music size={10} />
            <span className="montage-block-name mono" dir="ltr">{project.audio?.generated ? `generated · ${project.audio.generated.style ?? 'calm'} · ${project.audio.generated.bpm ?? 92}bpm` : (project.audio?.src ?? L(lang, 'بلا صوت', 'Silent'))}</span>
          </div>
        </div>
      </div>

      <div className="montage-inspector">
        <div className="montage-inspect-head">
          {selected && <div className="wb-history">
            <button type="button" className="btn btn-ghost" disabled={index <= 0} onClick={() => arrange('earlier')}>{L(lang, 'تقديم', 'Earlier')}</button>
            <span className="mono t-xs" dir="ltr">{index + 1} / {project.scenes.length}</span>
            <button type="button" className="btn btn-ghost" disabled={index >= project.scenes.length - 1} onClick={() => arrange('later')}>{L(lang, 'تأخير', 'Later')}</button>
            <button type="button" className="icon-btn" title={L(lang, 'تكرار المشهد', 'Duplicate scene')} disabled={project.scenes.length >= 5000} onClick={() => arrange('copy')}><Copy size={15} /></button>
          </div>}
          <span className="montage-kindtabs" role="tablist" aria-label={L(lang, 'نوع المشهد', 'Scene kind')}>
            {KIND_ICONS.map(({ kind, icon: Icon, ar, en }) => (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={selected?.kind === kind}
                className="montage-kindtab"
                data-active={selected?.kind === kind}
                title={L(lang, ar, en)}
                onClick={() => selected && patchScene(selected.id, { kind })}
              >
                <Icon size={15} />
              </button>
            ))}
          </span>
          <span className="flex-1" />
          <button type="button" className="btn btn-ghost montage-add" onClick={() => setShowAdd((v) => !v)}>
            <Plus size={14} /> {L(lang, 'مشهد', 'Scene')}
          </button>
          {selected && (
            <button type="button" className="icon-btn montage-delete" aria-label={L(lang, 'حذف المشهد', 'Delete scene')} title={L(lang, 'حذف المشهد', 'Delete scene')} onClick={() => removeScene(selected.id)}>
              <Trash2 size={15} />
            </button>
          )}
        </div>

        {showAdd && (
          <div className="montage-addrow">
            {KIND_ICONS.map(({ kind, icon: Icon, ar, en }) => (
              <button key={kind} type="button" className="btn btn-ghost" onClick={() => addScene(kind)}>
                <Icon size={14} /> {L(lang, ar, en)}
              </button>
            ))}
          </div>
        )}

        {selected ? (
          <>
            <div className="montage-fields">
              {(selected.kind === 'text' || selected.kind === 'character' || selected.kind === 'draw' || selected.kind === 'clip' || selected.kind === 'image' || selected.kind === 'model3d') && (
                <label className="montage-field montage-grow">
                  <span>{L(lang, 'النص', 'Text')}</span>
                  <input className="montage-input" value={selected.text ?? ''} dir="auto" onChange={(e) => patchScene(selected.id, { text: e.target.value })} />
                </label>
              )}
              {(selected.kind === 'clip' || selected.kind === 'image') && (
                <label className="montage-field montage-grow">
                  <span>{L(lang, 'المصدر', 'Source')}</span>
                  <input className="montage-input mono" dir="ltr" value={selected.src ?? ''} placeholder="media/clip.mp4" onChange={(e) => patchScene(selected.id, { src: e.target.value })} />
                </label>
              )}
              <label className="montage-slider">
                <span>{L(lang, 'المدة', 'Duration')} <b className="mono" dir="ltr">{selected.duration.toFixed(1)}s</b></span>
                <input type="range" min={0.5} max={60} step={0.1} value={selected.duration} dir="ltr" onChange={(e) => patchScene(selected.id, { duration: Number(e.target.value) })} />
              </label>
              {selected.kind === 'clip' && (
                <label className="montage-field">
                  <span>{L(lang, 'قص من (ث)', 'Trim from (s)')}</span>
                  <input className="montage-input mono montage-num" type="number" min={0} step={0.1} dir="ltr" value={selected.trimStart ?? 0} onChange={(e) => patchScene(selected.id, { trimStart: Math.max(0, Number(e.target.value) || 0) })} />
                </label>
              )}
              {(selected.kind === 'clip' || selected.kind === 'image') && (
                <span className="montage-segment" role="group" aria-label={L(lang, 'الملاءمة', 'Fit')}>
                  {['cover', 'contain'].map((f) => (
                    <button key={f} type="button" data-active={(selected.fit ?? 'cover') === f} onClick={() => patchScene(selected.id, { fit: f })}>{f}</button>
                  ))}
                </span>
              )}
              {selected.kind !== 'clip' && selected.kind !== 'image' && (
                <label className="montage-slider">
                  <span>{L(lang, 'حجم الخط', 'Font size')} <b className="mono" dir="ltr">{selected.fontSize ?? 72}</b></span>
                  <input type="range" min={24} max={240} step={2} value={selected.fontSize ?? 72} dir="ltr" onChange={(e) => patchScene(selected.id, { fontSize: Number(e.target.value) })} />
                </label>
              )}
              {(selected.kind === 'text' || selected.kind === 'character' || selected.kind === 'draw' || selected.kind === 'model3d') && (
                <>
                  <label className="montage-colorfield">
                    <span>{L(lang, 'النص', 'Text')}</span>
                    <input type="color" className="montage-color" value={safeColor(selected.color, '#ffffff')} onChange={(e) => patchScene(selected.id, { color: e.target.value })} />
                  </label>
                  <span className="montage-segment" role="group" aria-label={L(lang, 'المحاذاة', 'Align')}>
                    <button type="button" data-active={(selected.align ?? 'center') === 'left'} aria-label="left" onClick={() => patchScene(selected.id, { align: 'left' })}><AlignLeft size={13} /></button>
                    <button type="button" data-active={(selected.align ?? 'center') === 'center'} aria-label="center" onClick={() => patchScene(selected.id, { align: 'center' })}><AlignCenter size={13} /></button>
                    <button type="button" data-active={(selected.align ?? 'center') === 'right'} aria-label="right" onClick={() => patchScene(selected.id, { align: 'right' })}><AlignRight size={13} /></button>
                  </span>
                </>
              )}
              <label className="montage-colorfield">
                <span>{L(lang, 'الخلفية', 'Background')}</span>
                <input type="color" className="montage-color" value={safeColor(selected.background, '#241f3a')} onChange={(e) => patchScene(selected.id, { background: e.target.value })} />
              </label>
              <label className="montage-field">
                <span>{L(lang, 'الانتقال', 'Transition')}</span>
                <select className="montage-input" value={selected.transitionIn ?? 'fade'} onChange={(e) => patchScene(selected.id, { transitionIn: e.target.value })}>
                  {MONTAGE_TRANSITIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>

            {selected.kind === 'draw' && (
              <label className="montage-codefield">
                <span className="mono" dir="ltr">render(ctx, t, W, H, h)</span>
                <textarea
                  className="montage-code mono"
                  dir="ltr"
                  spellCheck={false}
                  value={selected.code ?? ''}
                  onChange={(e) => patchScene(selected.id, { code: e.target.value })}
                />
              </label>
            )}

            {selected.kind === 'character' && (
              <div className="montage-fields">
                <label className="montage-slider">
                  <span>{L(lang, 'المزاج النهائي', 'Ending mood')} <b className="mono" dir="ltr">{moodEnd.toFixed(2)}</b></span>
                  <input type="range" min={0} max={1} step={0.05} value={moodEnd} dir="ltr" onChange={(e) => {
                    const v = Number(e.target.value)
                    const dur = selected.duration
                    patchScene(selected.id, { character: { ...(selected.character ?? {}), mood: [{ at: 0, value: moodEnd }, { at: Math.max(0.1, dur * 0.6), value: v }] } })
                  }} />
                </label>
                <label className="montage-slider">
                  <span>{L(lang, 'نهاية المسار', 'Path end')} <b className="mono" dir="ltr">{pathEnd.toFixed(2)}</b></span>
                  <input type="range" min={0.05} max={0.95} step={0.01} value={pathEnd} dir="ltr" onChange={(e) => {
                    const v = Number(e.target.value)
                    const dur = selected.duration
                    patchScene(selected.id, { character: { ...(selected.character ?? {}), path: [{ at: 0, value: Math.min(0.2, v) }, { at: dur, value: v }] } })
                  }} />
                </label>
                <label className="montage-slider">
                  <span>{L(lang, 'الحجم', 'Scale')} <b className="mono" dir="ltr">{(selected.character?.scale ?? 1).toFixed(2)}</b></span>
                  <input type="range" min={0.4} max={2.2} step={0.05} value={selected.character?.scale ?? 1} dir="ltr" onChange={(e) => patchScene(selected.id, { character: { ...(selected.character ?? {}), scale: Number(e.target.value) } })} />
                </label>
                <label className="montage-colorfield">
                  <span>{L(lang, 'الجسم', 'Body')}</span>
                  <input type="color" className="montage-color" value={safeColor(selected.character?.shirt, '#241f3a')} onChange={(e) => patchScene(selected.id, { character: { ...(selected.character ?? {}), shirt: e.target.value } })} />
                </label>
                <label className="montage-colorfield">
                  <span>{L(lang, 'الشعر', 'Hair')}</span>
                  <input type="color" className="montage-color" value={safeColor(selected.character?.hair, '#241f3a')} onChange={(e) => patchScene(selected.id, { character: { ...(selected.character ?? {}), hair: e.target.value } })} />
                </label>
              </div>
            )}

            {selected.kind === 'model3d' && (
              <div className="montage-fields">
                <span className="montage-segment" role="group" aria-label={L(lang, 'مصدر المجسّم', 'Model source')}>
                  <button type="button" data-active={modelMode === 'figure'} onClick={() => patchModel({ figure: 'cartoon', stock: undefined, src: undefined, animation: modelSpec.animation && MONTAGE_FIGURE_ANIMATIONS.includes(modelSpec.animation) ? modelSpec.animation : 'idle' })}>{L(lang, 'كرتوني', 'Cartoon')}</button>
                  <button type="button" data-active={modelMode === 'stock'} onClick={() => patchModel({ stock: modelSpec.stock ?? stockItems[0]?.id ?? '', src: undefined, figure: undefined, animation: undefined })}>{L(lang, 'مخزون مدمج', 'Stock')}</button>
                  <button type="button" data-active={modelMode === 'src'} onClick={() => patchModel({ src: modelSpec.src ?? 'public/models/model.glb', stock: undefined, figure: undefined, animation: undefined })}>{L(lang, 'ملف', 'File')}</button>
                </span>
                {modelMode === 'stock' && (
                  <>
                    <label className="montage-field montage-grow">
                      <span>{L(lang, 'المجسّم', 'Model')}</span>
                      <select className="montage-input" value={modelSpec.stock ?? ''} dir="auto" onChange={(e) => patchModel({ stock: e.target.value, src: undefined, figure: undefined, animation: undefined })}>
                        {stockCategories.map((cat) => (
                          <optgroup key={cat} label={cat}>
                            {stockItems.filter((s) => s.category === cat).map((s) => (
                              <option key={s.id} value={s.id}>{s.name}{s.rigged ? ' · anim' : ''}</option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    {selectedStockItem?.animations?.length ? (
                      <span className="t-xs text-faint mono" dir="ltr">{selectedStockItem.animations.join(' · ')}</span>
                    ) : null}
                  </>
                )}
                {modelMode === 'src' && (
                  <label className="montage-field montage-grow">
                    <span>{L(lang, 'المصدر', 'Source')}</span>
                    <input className="montage-input mono" dir="ltr" value={modelSpec.src ?? ''} placeholder="public/models/model.glb" onChange={(e) => patchModel({ src: e.target.value })} />
                  </label>
                )}
                {modelMode === 'figure' && (
                  <label className="montage-field">
                    <span>{L(lang, 'الحركة', 'Animation')}</span>
                    <select className="montage-input mono" dir="ltr" value={MONTAGE_FIGURE_ANIMATIONS.includes(modelSpec.animation ?? '') ? (modelSpec.animation as string) : 'idle'} onChange={(e) => patchModel({ animation: e.target.value })}>
                      {MONTAGE_FIGURE_ANIMATIONS.map((a) => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </label>
                )}
                {modelMode !== 'figure' && (
                  <label className="montage-field">
                    <span>{L(lang, 'الحركة', 'Animation')}</span>
                    <input className="montage-input mono" dir="ltr" value={modelSpec.animation ?? ''} placeholder={L(lang, 'تلقائي (idle)', 'Auto (idle)')} onChange={(e) => patchModel({ animation: e.target.value || undefined })} />
                  </label>
                )}
                {modelMode === 'figure' && (
                  <>
                    <label className="montage-colorfield">
                      <span>{L(lang, 'البشرة', 'Skin')}</span>
                      <input type="color" className="montage-color" value={safeColor(modelSpec.skin, '#f0c297')} onChange={(e) => patchModel({ skin: e.target.value })} />
                    </label>
                    <label className="montage-colorfield">
                      <span>{L(lang, 'الجسم', 'Body')}</span>
                      <input type="color" className="montage-color" value={safeColor(modelSpec.shirt, '#ffb35c')} onChange={(e) => patchModel({ shirt: e.target.value })} />
                    </label>
                    <label className="montage-colorfield">
                      <span>{L(lang, 'البنطال', 'Pants')}</span>
                      <input type="color" className="montage-color" value={safeColor(modelSpec.pants, '#2f3a4a')} onChange={(e) => patchModel({ pants: e.target.value })} />
                    </label>
                    <label className="montage-colorfield">
                      <span>{L(lang, 'الشعر', 'Hair')}</span>
                      <input type="color" className="montage-color" value={safeColor(modelSpec.hair, '#33241a')} onChange={(e) => patchModel({ hair: e.target.value })} />
                    </label>
                  </>
                )}
                <label className="montage-slider">
                  <span>{L(lang, 'الحجم', 'Scale')} <b className="mono" dir="ltr">{modelScale.toFixed(2)}</b></span>
                  <input type="range" min={0.3} max={3} step={0.05} value={modelScale} dir="ltr" onChange={(e) => patchModel({ scale: Number(e.target.value) })} />
                </label>
                <label className="montage-slider">
                  <span>{L(lang, 'الدوران', 'Spin')} <b className="mono" dir="ltr">{(modelSpec.spinY ?? 0).toFixed(2)}</b></span>
                  <input type="range" min={-2} max={2} step={0.05} value={modelSpec.spinY ?? 0} dir="ltr" onChange={(e) => patchModel({ spinY: Number(e.target.value) })} />
                </label>
                <label className="montage-slider">
                  <span>{L(lang, 'دوران الكاميرا', 'Camera orbit')} <b className="mono" dir="ltr">{(modelSpec.camera?.orbit ?? 0).toFixed(2)}</b></span>
                  <input type="range" min={-1} max={1} step={0.05} value={modelSpec.camera?.orbit ?? 0} dir="ltr" onChange={(e) => patchModelCamera({ orbit: Number(e.target.value) })} />
                </label>
                <label className="montage-slider">
                  <span>{L(lang, 'بعد الكاميرا', 'Camera distance')} <b className="mono" dir="ltr">{typeof modelSpec.camera?.distance === 'number' ? modelSpec.camera.distance.toFixed(1) : L(lang, 'تلقائي', 'auto')}</b></span>
                  <input type="range" min={2} max={14} step={0.1} value={typeof modelSpec.camera?.distance === 'number' ? modelSpec.camera.distance : 6} dir="ltr" onChange={(e) => patchModelCamera({ distance: Number(e.target.value) })} />
                </label>
                {typeof modelSpec.camera?.distance === 'number' && (
                  <button type="button" className="btn btn-ghost" onClick={() => patchModelCamera({ distance: undefined })}>{L(lang, 'بعد تلقائي', 'Auto distance')}</button>
                )}
                <label className="montage-slider">
                  <span>{L(lang, 'التمايل', 'Bob')} <b className="mono" dir="ltr">{(modelSpec.bob ?? 0).toFixed(2)}</b></span>
                  <input type="range" min={0} max={0.5} step={0.05} value={modelSpec.bob ?? 0} dir="ltr" onChange={(e) => patchModel({ bob: Number(e.target.value) })} />
                </label>
                <span className="montage-segment" role="group" aria-label={L(lang, 'الأرضية', 'Ground')}>
                  <button type="button" data-active={modelSpec.ground !== false} onClick={() => patchModel({ ground: true })}>{L(lang, 'أرضية', 'Ground')}</button>
                  <button type="button" data-active={modelSpec.ground === false} onClick={() => patchModel({ ground: false })}>{L(lang, 'بدون', 'None')}</button>
                </span>
                <p className="t-xs text-faint">{L(lang, 'اختياري: استخدم المجسّم فقط حين يناسب المشهد.', 'Optional: use a 3D model only when it fits the scene.')}</p>
              </div>
            )}
          </>
        ) : (
          <p className="t-xs text-mute">{L(lang, 'أضف مشهداً للبدء.', 'Add a scene to begin.')}</p>
        )}

        <button type="button" className="montage-audio-toggle" onClick={() => setAudioOpen((v) => !v)} aria-expanded={audioOpen}>
          <Music size={13} />
          {project.audio?.generated ? L(lang, 'موسيقى مولّدة برمجياً', 'Code-generated music') : project.audio?.src ? L(lang, 'ملف صوتي', 'Audio file') : L(lang, 'الصوت', 'Audio')}
        </button>
        {audioOpen && (
          <div className="montage-fields">
            <span className="montage-segment" role="group" aria-label={L(lang, 'مصدر الصوت', 'Audio source')}>
              <button type="button" data-active={!!project.audio?.generated} onClick={() => patchProject({ audio: { ...(project.audio ?? {}), src: undefined, generated: { bpm: 92, root: 'A', mode: 'minor', seed: 7, style: 'calm' } } })}>{L(lang, 'مولّدة', 'Generated')}</button>
              <button type="button" data-active={!!project.audio?.src} onClick={() => patchProject({ audio: { ...(project.audio ?? {}), generated: undefined, src: project.audio?.src ?? 'music.mp3' } })}>{L(lang, 'ملف', 'File')}</button>
              <button type="button" data-active={!project.audio?.generated && !project.audio?.src} onClick={() => patchProject({ audio: { volume: 0.8 } })}>{L(lang, 'صامت', 'Silent')}</button>
            </span>
            {project.audio?.src && (
              <label className="montage-field montage-grow">
                <span>{L(lang, 'المسار', 'Path')}</span>
                <input className="montage-input mono" dir="ltr" value={project.audio.src ?? ''} placeholder="music.mp3" onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), src: e.target.value } })} />
              </label>
            )}
            {project.audio?.generated && (
              <>
                <label className="montage-slider">
                  <span>{L(lang, 'الإيقاع', 'Tempo')} <b className="mono" dir="ltr">{project.audio.generated.bpm ?? 92}</b></span>
                  <input type="range" min={60} max={160} step={1} value={project.audio.generated.bpm ?? 92} dir="ltr" onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), generated: { ...(project.audio?.generated ?? {}), bpm: Number(e.target.value) } } })} />
                </label>
                <label className="montage-field">
                  <span>{L(lang, 'الأسلوب', 'Style')}</span>
                  <select className="montage-input" value={project.audio.generated.style ?? 'calm'} onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), generated: { ...(project.audio?.generated ?? {}), style: e.target.value } } })}>
                    <option value="calm">calm</option>
                    <option value="drive">drive</option>
                    <option value="cinematic">cinematic</option>
                  </select>
                </label>
                <label className="montage-field">
                  <span>{L(lang, 'السلم', 'Mode')}</span>
                  <select className="montage-input" value={project.audio.generated.mode ?? 'minor'} onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), generated: { ...(project.audio?.generated ?? {}), mode: e.target.value } } })}>
                    <option value="minor">minor</option>
                    <option value="major">major</option>
                    <option value="dorian">dorian</option>
                  </select>
                </label>
                <label className="montage-field">
                  <span>{L(lang, 'البذرة', 'Seed')}</span>
                  <input className="montage-input mono montage-num" type="number" step={1} dir="ltr" value={project.audio.generated.seed ?? 7} onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), generated: { ...(project.audio?.generated ?? {}), seed: Math.trunc(Number(e.target.value) || 0) } } })} />
                </label>
              </>
            )}
            {project.audio?.generated && total > 60 && <p className="t-xs text-coral">{L(lang, 'الموسيقى المولّدة لا تُعاين لخطوط أطول من 60 ثانية (ويُرفض تصديرها بنفس الحد) — بدّل إلى «ملف» وحدّد ملف صوت.', 'Generated music is not previewed for timelines over 60s (export refuses the same limit) — switch to “File” and set an audio file.')}</p>}
            <label className="montage-slider">
              <span>{L(lang, 'الشدة', 'Volume')} <b className="mono" dir="ltr">{Math.round((project.audio?.volume ?? 0.8) * 100)}%</b></span>
              <input type="range" min={0} max={1} step={0.01} value={project.audio?.volume ?? 0.8} dir="ltr" onChange={(e) => patchProject({ audio: { ...(project.audio ?? {}), volume: Number(e.target.value) } })} />
            </label>
          </div>
        )}
      </div>

      <audio ref={audioRef} loop preload="auto" style={{ display: 'none' }} />
    </div>
  )
}
