import { useMemo, useEffect, useRef, useState } from 'react'
import { Clapperboard, Palette, Subtitles, ScanLine, Move, AudioLines } from 'lucide-react'
import { EASINGS, MASKS, type MontageScene, type MontageTimeline } from '@shared/montage'
import { grades, movement, movements, readCaptions, reviewEdit } from '@shared/editing'
import { L, useLang } from '@/lib/i18n'
import { createMedia, mediaSource, paint, releaseAssets, syncMedia, type EngineAssets } from '@/lib/montageEngine'

function Look({
  timeline,
  scene,
  assets,
  animate
}: {
  timeline: MontageTimeline
  scene: MontageScene
  assets?: EngineAssets
  animate: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const sceneKey=JSON.stringify(scene)
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !assets || scene.kind === 'audio' || (scene.kind !== 'text' && !assets.has(scene.id))) return
    const media=assets.get(scene.id)
    if(media&&'videoWidth' in media&&!media.videoWidth)return
    const ratio = canvas.width / timeline.width
    ctx.setTransform(ratio, 0, 0, ratio, 0, (canvas.height - ratio * timeline.height) / 2)
    const tl = { ...timeline, scenes: [{ ...scene, start: 0, transitionIn: 'none' }], audio: undefined }
    const start = performance.now()
    const render = () => {
      const progress = animate ? ((performance.now() - start) % 1800) / 1800 : 0.55
      paint(ctx, tl, scene.duration * progress, assets)
    }
    render()
    if (animate) {
      const timer = window.setInterval(render, 50)
      return () => clearInterval(timer)
    }
  }, [timeline, sceneKey, assets, animate])
  const ratio = timeline.width / timeline.height
  return <canvas ref={ref} width={Math.round(144 * Math.min(1, ratio)) || 1} height={Math.round(144 / Math.max(1, ratio)) || 1} />
}

type Props = {
  timeline: MontageTimeline
  scene: MontageScene
  assets?: EngineAssets
  patch: (p: Partial<MontageScene>) => void
  add: (list: MontageScene[]) => void
  seek: (at: number) => void
  select: (id: string) => void
}
export default function EditDesk({ timeline, scene, assets, patch, add, seek, select }: Props) {
  const { lang } = useLang()
  const t = (ar: string, en: string) => L(lang, ar, en)
  const [tab, setTab] = useState('')
  const [hover, setHover] = useState('')
  const [error, setError] = useState('')
  const [poster, setPoster] = useState<{ key: string; frame: ImageBitmap }>()
  const captionFile = useRef<HTMLInputElement>(null)
  const review = useMemo(()=>reviewEdit(timeline),[timeline])
  const media = scene.kind === 'image' || scene.kind === 'clip'
  const audio = scene.kind === 'audio' || scene.kind === 'clip'
  const tabs = [
    { id: 'board', label: t('المشاهد', 'Scenes'), icon: Clapperboard },
    ...(scene.kind === 'audio'
      ? []
      : [
          { id: 'move', label: t('الحركة', 'Motion'), icon: Move },
          { id: 'look', label: t('التصميم', 'Design'), icon: Palette }
        ]),
    ...(audio ? [{ id: 'mix', label: t('المزج', 'Mix'), icon: AudioLines }] : []),
    { id: 'check', label: t('المراجعة', 'Review'), icon: ScanLine }
  ]
  const open = tabs.some((x) => x.id === tab) ? tab : ''
  const selected = assets?.get(scene.id)
  const clipSrc = (open === 'look' || open === 'move') && selected && 'videoWidth' in selected ? mediaSource(selected) : ''
  const clipKey = JSON.stringify([scene.id, clipSrc, scene.trimStart ?? 0])
  useEffect(() => {
    if (!clipSrc) return
    let alive = true
    let frame: ImageBitmap | undefined
    const video = createMedia(clipSrc)
    const source: EngineAssets = new Map([[scene.id, video]])
    const clip: MontageTimeline = {
      ...timeline,
      audio: undefined,
      scenes: [{ ...scene, start: 0 }]
    }
    void syncMedia(clip, 0, source, false, false, () => alive)
      .then(async () => {
        if (!alive) return
        frame = await createImageBitmap(video, { resizeWidth: Math.min(288, video.videoWidth) })
        if (alive) setPoster({ key: clipKey, frame })
        else frame.close()
      })
      .catch((error) => { if (alive) console.warn('Montage preview tile', error) })
      .finally(() => releaseAssets(source))
    return () => {
      alive = false
      frame?.close()
      releaseAssets(source)
    }
  }, [clipKey])
  const tileAssets = useMemo(() => {
    if (poster?.key !== clipKey || !poster.frame.width) return assets
    return new Map(assets).set(scene.id, poster.frame)
  }, [assets, clipKey, poster, scene.id])
  const options = (label: string, items: readonly string[], ar: string[], value: string, apply: (v: string) => void) => (
    <label className="montage-field">
      {label}
      <select className="montage-input" value={value} onChange={(e) => apply(e.target.value)}>
        {items.map((v, i) => (
          <option key={v} value={v}>
            {t(ar[i], v)}
          </option>
        ))}
      </select>
    </label>
  )
  const dial = (key: 'shadow' | 'blur' | 'stroke' | 'anchorX' | 'anchorY', label: string, min = 0, max = 100, step = 1) => (
    <label className="montage-field">
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={scene[key] ?? 0}
        onChange={(e) => patch({ [key]: Number(e.target.value) })}
      />
      <bdi>{scene[key] ?? 0}</bdi>
    </label>
  )
  const tile = (id: string, label: string, sc: MontageScene, click: () => void) => (
    <button
      type="button"
      key={id}
      title={label}
      onMouseEnter={() => setHover(id)}
      onMouseLeave={() => setHover('')}
      onFocus={() => setHover(id)}
      onBlur={() => setHover('')}
      onClick={click}
    >
      <Look timeline={timeline} scene={sc} assets={tileAssets} animate={hover === id && open === 'move'} />
      <span>{label}</span>
    </button>
  )
  return (
    <div className="edit-desk" data-tour="edit-desk">
      <div className="montage-head">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button key={id} className="btn btn-ghost" aria-expanded={open === id} onClick={() => setTab(open === id ? '' : id)}>
            <Icon size={15} />
            {label}
          </button>
        ))}
        <input
          hidden
          ref={captionFile}
          type="file"
          accept=".srt,.vtt"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            try {
              if (file.size > 2000000) throw Error('2 MB')
              const list = readCaptions(await file.text())
              if (timeline.scenes.length + list.length > 5000) throw Error('5000')
              add(list.map((s) => ({ ...s, fontSize: Math.round(Math.min(timeline.width, timeline.height) * 0.055) })))
              setError('')
            } catch (err) {
              setError(t('تعذر استيراد الترجمة', 'Caption import failed') + ' · ' + String(err))
            }
          }}
        />
        <button className="btn btn-ghost" onClick={() => captionFile.current?.click()}>
          <Subtitles size={16} />
          {t('ترجمة', 'Subtitles')} SRT / VTT
        </button>
      </div>
      {error && <span role="alert">{error}</span>}
      {open === 'board' && (
        <div className="edit-strip">
          {timeline.scenes
            .filter((s) => s.kind !== 'audio')
            .map((s, i) => tile(s.id, i + 1 + ' · ' + s.duration.toFixed(1) + t('ث', 's'), s, () => select(s.id)))}
        </div>
      )}
      {open === 'move' && (
        <>
          <div className="edit-strip">
            {movements.map((id, i) => {
              const effect = { motion: movement(id, scene.duration), motionOffset: 0 }
              return tile(
                id,
                t(['اقتراب', 'ابتعاد', 'يسار', 'يمين', 'صعود', 'هبوط', 'طفو', 'دوران', 'نبض', 'ارتداد', 'انسياب', 'ثابت'][i], id),
                { ...scene, ...effect },
                () => patch(effect)
              )
            })}
          </div>
          <div className="montage-head">
            {options(
              t('منحنى السرعة', 'Easing'),
              EASINGS,
              ['سلس', 'خطّي', 'تسارع', 'تباطؤ', 'مرن'],
              scene.easing ?? 'smooth',
              (easing) => patch({ easing: easing as MontageScene['easing'] })
            )}
            {dial('anchorX', t('المحور الأفقي', 'Pivot X'), -0.5, 0.5, 0.01)}
            {dial('anchorY', t('المحور الرأسي', 'Pivot Y'), -0.5, 0.5, 0.01)}
            <small>
              {t(
                'اختيار حركة يستبدل نقاط الطبقة المحددة. يمكنك التراجع.',
                'A preset replaces this layer’s keyframes. Undo is available.'
              )}
            </small>
          </div>
        </>
      )}
      {open === 'look' && media && (
        <>
          <div className="edit-strip">
            {Object.entries(grades).map(([id, [brightness, contrast, saturation, sepia]], i) => {
              const grade = { brightness, contrast, saturation, sepia }
              return tile(id, t(['طبيعي', 'سينمائي', 'حيوي', 'أبيض وأسود', 'دافئ', 'ناعم'][i], id), { ...scene, ...grade }, () =>
                patch(grade)
              )
            })}
          </div>
          <div className="montage-head">
            {options(t('القناع', 'Mask'), MASKS, ['بدون', 'دائرة', 'زوايا ناعمة', 'معيّن', 'طولي'], scene.mask ?? 'none', (v) =>
              patch({ mask: v as MontageScene['mask'] })
            )}
            {dial('blur', t('التمويه', 'Blur'))}
            {dial('shadow', t('الظل', 'Shadow'))}
          </div>
        </>
      )}
      {open === 'look' && scene.kind === 'text' && (
        <div className="montage-head">
          {options(t('الظهور', 'Reveal'), ['all', 'words', 'type'], ['كامل', 'كلمات', 'كتابة'], scene.reveal ?? 'all', (reveal) =>
            patch({ reveal: reveal as MontageScene['reveal'] })
          )}
          {options(
            t('المحاذاة', 'Align'),
            ['left', 'center', 'right'],
            ['يسار', 'وسط', 'يمين'],
            scene.align ?? 'center',
            (align) => patch({ align })
          )}
          {dial('stroke', t('الحدود', 'Outline'), 0, 20)}
          {dial('shadow', t('الظل', 'Shadow'))}
          <label className="montage-field">
            {t('خلفية', 'Background')}
            <input
              type="color"
              value={scene.background?.slice(0, 7) ?? '#101318'}
              onChange={(e) => patch({ background: e.target.value })}
            />
          </label>
          <button className="btn btn-ghost" onClick={() => patch({ background: undefined, highlight: undefined })}>
            {t('شفاف', 'Transparent')}
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => patch({ background: '#121419dd', highlight: '#efbb67', color: '#ffffff', reveal: 'words' })}
          >
            {t('بطاقة عنوان', 'Title card')}
          </button>
        </div>
      )}
      {open === 'mix' && (
        <div className="montage-head">
          <label className="montage-field">
            <input
              type="checkbox"
              checked={!!scene.voice}
              onChange={(e) => patch({ voice: e.target.checked ? 'narration' : undefined, duck: false })}
            />
            {t('مسار تعليق', 'Narration track')}
          </label>
          <label className="montage-field">
            <input
              type="checkbox"
              disabled={!!scene.voice}
              checked={!!scene.duck}
              onChange={(e) => patch({ duck: e.target.checked })}
            />
            {t('خفض الصوت إلى ٢٥٪ أثناء التعليق', 'Lower to 25% during narration')}
          </label>
        </div>
      )}
      {open === 'check' && (
        <div className="montage-head">
          <strong>
            {t('المدة', 'Duration')} {review.duration.toFixed(2)}s
          </strong>
          {review.gaps.map((g) => (
            <button className="btn btn-ghost" key={g.from} onClick={() => seek(g.from)}>
              {t('فجوة', 'Gap')} {g.from.toFixed(2)}–{g.to.toFixed(2)}
            </button>
          ))}
          {review.riskyText.map((id) => (
            <button key={id} className="btn btn-ghost" onClick={() => select(id)}>
              {t('راجع موضع النص', 'Check text position')} · {id.slice(0, 6)}
            </button>
          ))}
          {!review.gaps.length && !review.riskyText.length && (
            <span>
              {t(
                'لم يظهر فراغ زمني أو نص قريب من الحواف في الفحص الأولي.',
                'No timeline gaps or text risks detected in the initial check.'
              )}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
