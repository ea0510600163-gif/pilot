import { useEffect, useRef, useState } from 'react'
import { Camera, Coins, Loader2, Sparkles, Trash2 } from 'lucide-react'
import { useWorkshop } from './WorkshopControls'
import { L, useLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { parseCollectionText, type ImageCollection } from '@shared/imageGen'

const ASPECTS = ['auto', '1:1', '3:4', '4:3', '16:9', '9:16', '21:9']

function blankCollection(): ImageCollection {
  return { images: [] }
}

export default function ImagePane({ active = true }: { active?: boolean }) {
  const { lang } = useLang()
  const nt = window.nt
  const sessionId = useStore((s) => s.sessionId)
  const treeRev = useStore((s) => s.treeRev)
  const { draft, value: collection, edit: setCollection, controls } = useWorkshop<ImageCollection | null>(null, nt.image.writeCollection)
  const [phase, setPhase] = useState<'loading' | 'missing' | 'error' | 'ready'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [quote, setQuote] = useState<{ creditsPerImage: number | null; available: number | null }>({ creditsPerImage: null, available: null })
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [aspect, setAspect] = useState('16:9')
  const [count, setCount] = useState(1)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    if (!sessionId) return
    let alive = true
    const revision = draft.revision()
    const fail = (message: string) => {
      if (!alive || !draft.load(null, revision)) return
      setPhase('error')
      setLoadError(message)
    }
    void window.nt.image.readCollection(sessionId).then(r => {
      if (!alive) return
      if (r.state === 'missing') {
        if (draft.load(null, revision)) setPhase('missing')
        return
      }
      if (r.state === 'error') return fail(r.message)
      const parsed = parseCollectionText(r.raw)
      if (!parsed.ok) return fail(parsed.error)
      if (!draft.load(parsed.value, revision)) return
      setPhase('ready')
    }).catch(e => fail(String((e as { message?: unknown })?.message ?? e)))
    return () => { alive = false }
  }, [sessionId, treeRev, draft])

  useEffect(() => {
    if (!active) return
    let alive = true
    void window.nt.image.quote().then(q => { if (alive) setQuote(q) }).catch(() => {})
    return () => { alive = false }
  }, [active])

  useEffect(() => {
    if (!collection || !sessionId) return
    let cancelled = false
    void (async () => {
      const next: Record<string, string> = {}
      for (const img of collection.images) {
        const url = await window.nt.montage.assetUrl(sessionId, img.path)
        if (url) next[img.id] = url
      }
      if (!cancelled && aliveRef.current) setUrls(next)
    })()
    return () => { cancelled = true }
  }, [collection, sessionId])

  const generate = async () => {
    if (!sessionId || busy || !prompt.trim()) return
    setBusy(true)
    try {
      const r = await window.nt.image.generate(sessionId, { prompt: prompt.trim(), aspectRatio: aspect, count })
      if (!r.ok) useStore.getState().notify(r.message, 'error')
      else setPrompt('')
    } catch (e) {
      useStore.getState().notify(String((e as { message?: unknown })?.message ?? e), 'error')
    } finally {
      if (aliveRef.current) setBusy(false)
      void window.nt.image.quote().then(setQuote).catch(() => {})
    }
  }

  const removeImage = (id: string) => {
    setCollection((prev) => (prev ? { ...prev, images: prev.images.filter((i) => i.id !== id) } : prev))
  }

  const total = quote.creditsPerImage ? quote.creditsPerImage * count : null
  const images = collection?.images ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      <div className="flex items-center gap-2">
        <Camera size={16} />
        <span className="text-sm font-semibold">{L(lang, 'ورشة الصور', 'Image workshop')}</span>
        <span className="num text-xs text-muted-foreground">{images.length}</span>
        <span className="flex-1" />
        {collection && controls}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Coins size={13} />
        {quote.creditsPerImage
          ? <span>{L(lang, 'سعر الصورة', 'Per-image price')}: <b className="num">{quote.creditsPerImage}</b> {L(lang, 'كريدت', 'credits')} · {L(lang, 'المتاح', 'Available')}: <b className="num">{quote.available ?? '—'}</b></span>
          : <span>{L(lang, 'سعر الصورة يُحدَّد من الخادم', 'Per-image price is set server-side')}</span>}
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{L(lang, 'وصف الصورة', 'Image prompt')}</span>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={2}
          className="wb-input resize-none" data-tour="image-create"
          placeholder={L(lang, 'صورة غروب فوق بحر هادئ بأسلوب سينمائي…', 'A sunset over a calm sea, cinematic style…')}
          aria-label={L(lang, 'وصف الصورة', 'Image prompt')}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          {L(lang, 'النسبة', 'Ratio')}
          <select value={aspect} onChange={(e) => setAspect(e.target.value)} className="wb-input" aria-label={L(lang, 'نسبة العرض', 'Aspect ratio')}>
            {ASPECTS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          {L(lang, 'العدد', 'Count')}
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="wb-input" aria-label={L(lang, 'عدد الصور', 'Image count')}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="wb-save"
          disabled={busy || !prompt.trim()}
          onClick={() => void generate()}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          <span>{busy ? L(lang, 'جارٍ التوليد…', 'Generating…') : total ? `${L(lang, 'أنشئ', 'Generate')} · ${total} ${L(lang, 'كريدت', 'credits')}` : L(lang, 'أنشئ الصورة', 'Generate image')}</span>
        </button>
      </div>

      {phase === 'loading' && <p className="text-xs text-muted-foreground"><Loader2 size={13} className="inline animate-spin" /> {L(lang, 'جارٍ التحميل…', 'Loading…')}</p>}

      {phase === 'error' && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm font-semibold text-red-500">{L(lang, 'مجموعة الصور تالفة أو غير صالحة', 'Image collection is corrupt or invalid')}</p>
          {loadError && <p className="mono text-xs text-muted-foreground" dir="auto">{loadError}</p>}
          <button type="button" className="btn btn-ghost" onClick={() => { setCollection(blankCollection()); setPhase('ready'); setLoadError(null) }}>{L(lang, 'البدء من جديد (استبدال الملف)', 'Start over (replace file)')}</button>
        </div>
      )}

      {phase === 'missing' && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm font-semibold">{L(lang, 'لا صور بعد', 'No images yet')}</p>
          <p className="text-xs text-muted-foreground">{L(lang, 'اكتب وصفاً واضغط أنشئ، أو اطلب صورة من النموذج في الشات وستظهر هنا.', 'Write a prompt and generate, or ask the model in chat and it will appear here.')}</p>
        </div>
      )}

      {collection && images.length === 0 && phase === 'ready' && (
        <p className="text-xs text-muted-foreground">{L(lang, 'لا صور بعد — اكتب وصفاً واضغط أنشئ.', 'No images yet — write a prompt and generate.')}</p>
      )}

      {images.length > 0 && (
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))' }}>
          {images.map((img) => (
            <figure key={img.id} className="flex flex-col gap-1">
              <div className="relative">
                {urls[img.id]
                  ? <img src={urls[img.id]} alt={img.prompt} className="w-full rounded border border-hair/50 object-cover" />
                  : <span className="flex h-32 items-center justify-center rounded border border-hair/50 text-xs text-muted-foreground"><Loader2 size={13} className="animate-spin" /></span>}
                <button
                  type="button"
                  className="icon-btn absolute end-1 top-1"
                  aria-label={L(lang, 'حذف الصورة من المجموعة', 'Remove image from collection')}
                  title={L(lang, 'حذف الصورة من المجموعة', 'Remove image from collection')}
                  onClick={() => removeImage(img.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <figcaption className="text-xs text-muted-foreground">
                <span className="block truncate" title={img.prompt}>{img.prompt}</span>
                <span className="num" dir="ltr">{img.width}×{img.height}</span> · <span className="num">{img.credits}</span> {L(lang, 'كريدت', 'credits')}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  )
}
