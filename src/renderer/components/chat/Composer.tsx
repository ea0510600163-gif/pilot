import { AlertTriangle, FileText, FolderOpen, LoaderCircle, Mic, RotateCcw, ArrowUp, Sparkles, Square, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Lang, Phase, PickedFile, PickedFolder } from '@shared/types'
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_BYTES, validateImages } from '@shared/images'
import PlanCard from '@/components/PlanCard'
import ProjectPicker from '@/components/ProjectPicker'
import PermissionPicker from '@/components/PermissionPicker'
import ModelPicker from '@/components/ModelPicker'
import { useStore } from '@/lib/store'
import { buildComposerMessage, readImageFile, type ComposerImage } from '@/lib/composerSubmit'
import { formatDictationTime, useDictation, type DictationError } from '@/lib/useDictation'
import { AddMenu, ComposerPalette, ComposerRefChips, skillsPlaceholder, useComposerKit } from '@/components/chat/ComposerKit'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'

const phaseOf = (lang: Lang, phase: Phase): string => {
  switch (phase) {
    case 'thinking': return L(lang, 'يفكّر', 'Thinking')
    case 'acting': return L(lang, 'ينفّذ', 'Executing')
    case 'testing': return L(lang, 'يفحص النتيجة', 'Verifying result')
    case 'compacting': return L(lang, 'يلخّص السياق', 'Summarizing context')
    case 'waiting': return L(lang, 'بانتظارك', 'Waiting for you')
    case 'retrying': return L(lang, 'يعيد المحاولة', 'Retrying')
    case 'stopping': return L(lang, 'جارٍ الإيقاف…', 'Stopping…')
    default: return L(lang, 'جاهز', 'Ready')
  }
}

const compactNum = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n)

const compactUsd = (v: number): string =>
  v < 0.01 ? `$${v.toFixed(4)}` : v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`

const draftKey = (sessionId: string | null): string => `nt.draft.${sessionId}`

const loadDraft = (sessionId: string | null): string =>
  sessionId ? localStorage.getItem(draftKey(sessionId)) ?? '' : ''

const saveDraft = (sessionId: string | null, text: string): void => {
  if (!sessionId) return
  if (text) localStorage.setItem(draftKey(sessionId), text)
  else localStorage.removeItem(draftKey(sessionId))
}

const isAllowedImage = (mediaType: string): boolean =>
  (ALLOWED_IMAGE_TYPES as readonly string[]).includes(mediaType)

const MAX_IMAGE_MB = MAX_IMAGE_BYTES / (1024 * 1024)

type PendingImage = ComposerImage

export default function Composer({ sessionId, wide = false, onLayout }: { sessionId: string | null; wide?: boolean; onLayout?: (l: WorkspaceLayout) => void }) {
  const { lang } = useLang()
  const running = useStore((s) => s.running)
  const anyRunning = useStore((s) => s.running || s.sessions.some((x) => x.running))
  const phase = useStore((s) => s.phase)
  const phaseLabel = useStore((s) => s.phaseLabel)
  const needsResume = useStore((s) => s.needsResume)
  const send = useStore((s) => s.send)
  const stop = useStore((s) => s.stop)
  const resume = useStore((s) => s.resume)
  const notify = useStore((s) => s.notify)
  const noModel = useStore((s) => !s.providers.length || !s.settings?.defaultModel)
  const mode = useStore((s) => s.mode)
  const hasMessages = useStore((s) => s.items.length > 0)
  const providers = useStore((s) => s.providers)
  const defaultModel = useStore((s) => s.settings?.defaultModel ?? null)
  const usage = useStore((s) => s.usage)
  const activeSkills = useStore((s) => s.activeSkills)
  const pickedConnectors = useStore((s) => s.pickedConnectors)
  const clearComposerPicks = useStore((s) => s.clearComposerPicks)
  const usagePct = usage && usage.window > 0 ? Math.min(100, (usage.tokens / usage.window) * 100) : 0

  const [text, setText] = useState('')
  const [images, setImages] = useState<PendingImage[]>([])
  const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([])
  const [pickedFolder, setPickedFolder] = useState<PickedFolder | null>(null)
  const [reading, setReading] = useState(0)
  const [usageOpen, setUsageOpen] = useState(false)

  const dictationErrorText = (code: DictationError): string =>
    code === 'unsupported'
      ? L(lang, 'الإملاء الصوتي غير متاح في هذا الإصدار من التطبيق', 'Voice dictation is not available in this app build')
      : code === 'denied'
        ? L(lang, 'رُفض إذن الميكروفون — اسمح بالوصول إلى الميكروفون ثم حاول مجددًا', 'Microphone permission denied — allow microphone access and try again')
        : L(lang, 'تعذّر الإملاء الصوتي الآن — حاول مجددًا أو اكتب النص', 'Voice dictation failed — try again or type instead')
  const dictation = useDictation({
    lang,
    onText: (spoken) => {
      setText((cur) => {
        const joined = cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? `${cur} ${spoken}` : `${cur}${spoken}`
        saveDraft(sessionRef.current, joined)
        return joined
      })
    },
    onError: (code) => notify(dictationErrorText(code), 'error')
  })

  const readingRef = useRef(0)
  const submitting = useRef(false)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const fileRef = useRef<HTMLInputElement>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const usageWrap = useRef<HTMLDivElement>(null)

  const vision = useMemo(() => {
    if (!defaultModel) return true
    const m = providers.find((p) => p.id === defaultModel.providerId)?.models.find((x) => x.id === defaultModel.modelId)
    return m ? m.vision : true
  }, [providers, defaultModel])

  const updateText = (value: string) => {
    setText(value)
    saveDraft(sessionRef.current, value)
  }

  const kit = useComposerKit({ text, updateText, ta, onLayout })

  useEffect(() => {
    dictation.cancel()
    setText(loadDraft(sessionId))
    setImages([])
    setPickedFiles([])
    setPickedFolder(null)
    kit.close()
  }, [sessionId])

  useEffect(() => {
    if (!usageOpen) return
    const onDown = (e: MouseEvent) => {
      if (!usageWrap.current?.contains(e.target as Node)) setUsageOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUsageOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [usageOpen])

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }, [text])

  const pickImageFiles = async (files: File[]) => {
    const pickedSession = sessionRef.current
    readingRef.current += 1
    setReading(readingRef.current)
    const next: PendingImage[] = []
    try {
      for (const f of files) {
        if (!isAllowedImage(f.type)) {
          notify(L(lang, `«${f.name}» ليس نوع صورة مدعوماً (PNG وJPEG وWebP وGIF)`, `“${f.name}” is not a supported image type (PNG, JPEG, WebP, GIF)`), 'warn')
          continue
        }
        if (f.size > MAX_IMAGE_BYTES) {
          notify(L(lang, `«${f.name}» أكبر من ${MAX_IMAGE_MB}MB — لم تُرفق`, `“${f.name}” exceeds ${MAX_IMAGE_MB}MB — not attached`), 'warn')
          continue
        }
        const image = await readImageFile(f)
        if (image) next.push(image)
      }
      if (next.length && pickedSession === sessionRef.current) {
        const room = Math.max(0, 6 - images.length)
        if (next.length > room) notify(L(lang, `الحد الأقصى 6 صور — أُرفق ${room} وتُجاهل الباقي`, `Maximum 6 images — attached ${room} and skipped the rest`), 'warn')
        setImages((cur) => [...cur, ...next].slice(0, 6))
      }
    } finally {
      readingRef.current -= 1
      setReading(readingRef.current)
    }
  }

  const handlePickNativeFiles = async () => {
    try {
      const list = await window.nt.fs.pickFiles()
      if (!list.length) return
      const newImgs: PendingImage[] = []
      const newFiles: PickedFile[] = []
      for (const item of list) {
        if (item.image) {
          newImgs.push({
            mediaType: item.image.mediaType,
            data: item.image.data,
            url: `data:${item.image.mediaType};base64,${item.image.data}`
          })
        } else {
          newFiles.push(item)
        }
      }
      const checked = validateImages(newImgs)
      if (checked.error) notify(checked.message?.[lang] ?? checked.error, 'warn')
      else if (newImgs.length) {
        const room = Math.max(0, 6 - images.length)
        if (newImgs.length > room) notify(L(lang, `الحد الأقصى 6 صور — أُرفق ${room} وتُجاهل الباقي`, `Maximum 6 images — attached ${room} and skipped the rest`), 'warn')
        setImages((cur) => [...cur, ...newImgs].slice(0, 6))
      }
      if (newFiles.length) {
        const added = newFiles.filter((f) => !pickedFiles.some((p) => p.path === f.path)).length
        if (pickedFiles.length + added > 10) notify(L(lang, 'الحد الأقصى 10 ملفات — تُجاهل الزيادة', 'Maximum 10 files — extras were skipped'), 'warn')
        setPickedFiles((cur) => {
          const map = new Map(cur.map((f) => [f.path, f]))
          for (const f of newFiles) map.set(f.path, f)
          return [...map.values()].slice(0, 10)
        })
      }
      ta.current?.focus()
    } catch (e) {
      notify(L(lang, `تعذّر إرفاق الملف: ${(e as Error).message}`, `Could not attach file: ${(e as Error).message}`), 'error')
    }
  }

  const handlePickNativeFolder = async () => {
    try {
      const folder = await window.nt.fs.pickFolder()
      if (folder) {
        setPickedFolder(folder)
        ta.current?.focus()
      }
    } catch (e) {
      notify(L(lang, `تعذّر إرفاق المجلد: ${(e as Error).message}`, `Could not attach folder: ${(e as Error).message}`), 'error')
    }
  }

  const hasAttachments = images.length > 0 || pickedFiles.length > 0 || !!pickedFolder || activeSkills.length > 0
  const canSubmit = !noModel && !!sessionId && reading === 0 && (!!text.trim() || hasAttachments)

  const submit = async () => {
    if (submitting.current) return
    const spoken = dictation.recording ? dictation.peekFinalText() : ''
    const mergedText = spoken
      ? text && !text.endsWith(' ') && !text.endsWith('\n')
        ? `${text} ${spoken}`
        : `${text}${spoken}`
      : text
    if (noModel || !sessionId || reading !== 0) return
    if (!mergedText.trim() && !hasAttachments) return
    submitting.current = true
    if (dictation.recording) dictation.stop()
    const finalMessage = buildComposerMessage({
      text: mergedText,
      skills: activeSkills,
      connectors: pickedConnectors,
      folder: pickedFolder,
      files: pickedFiles,
      lang
    })

    const payload = images.map((im) => ({ mediaType: im.mediaType, data: im.data }))
    const target = sessionId
    try {
      const sent = await send(finalMessage, payload)
      if (!sent) return
      saveDraft(target, '')
      if (sessionRef.current !== target) return
      setImages([])
      setPickedFiles([])
      setPickedFolder(null)
      clearComposerPicks()
      setText('')
    } finally {
      submitting.current = false
      ta.current?.focus()
    }
  }

  return (
    <div className="composer-shell">
      <PlanCard />
      {!hasMessages && !running && !noModel && !text && !activeSkills.length && !pickedConnectors.length && !pickedFolder && !pickedFiles.length && !images.length && mode === 'studio' && (
        <button type="button" className="btn btn-ghost mb-2 t-xs text-mute" onClick={() => {
          updateText(L(lang, 'أنشئ صفحة عربية لمقهى مع قائمة أسعار وزر تواصل، ثم اعرضها في المعاينة.', 'Build a café page with a menu, prices and a contact button, then open a live preview.'))
          ta.current?.focus()
        }}>
          <Sparkles size={14} />
          {L(lang, 'جرّب مثالًا لبناء صفحة مقهى', 'Try a café website prompt')}
        </button>
      )}
      <div
        className="composer-box"
        data-running={running}
      >
        {needsResume && !running && (
          <button onClick={() => void resume()} className="btn btn-brass mb-2 w-full justify-center">
            <RotateCcw size={15} /> {L(lang, 'استئناف العمل من آخر حالة محفوظة', 'Resume work from the last saved state')}
          </button>
        )}

        {images.length > 0 && !vision && (
          <div role="status" className="mb-2 flex items-start gap-1.5 r-2 border border-brass/45 bg-brass/10 px-[var(--sp-2)] py-[var(--sp-1)] t-xs text-brass-hi">
            <AlertTriangle size={13} className="mt-px shrink-0" />
            <span>{L(lang, 'النموذج الحالي لا يرى الصور؛ سيُختار نموذج رؤية تلقائياً إن وُجد، وإلا فقد تُتجاهل الصور.', 'The current model cannot see images; a vision model is selected automatically when available, otherwise images may be ignored.')}</span>
          </div>
        )}

        {(activeSkills.length > 0 || pickedConnectors.length > 0 || pickedFolder || pickedFiles.length > 0 || images.length > 0) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <ComposerRefChips />
            {pickedFolder && (
              <span className="composer-chip">
                <FolderOpen size={12} className="shrink-0" />
                <span className="mono truncate" dir="ltr">{pickedFolder.name}</span>
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة المجلد', 'Remove folder')}
                  onClick={() => setPickedFolder(null)}
                  className="ms-0.5 grid size-4 place-items-center rounded-full hover:bg-black/20"
                >
                  <X size={10} strokeWidth={3} />
                </button>
              </span>
            )}
            {pickedFiles.map((f) => (
              <span key={f.path} className="composer-chip" title={f.path}>
                <FileText size={12} className="shrink-0" />
                <span className="mono truncate" dir="ltr">{f.name}</span>
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة الملف', 'Remove file')}
                  onClick={() => setPickedFiles((cur) => cur.filter((x) => x.path !== f.path))}
                  className="ms-0.5 grid size-4 place-items-center rounded-full hover:bg-black/20"
                >
                  <X size={10} strokeWidth={3} />
                </button>
              </span>
            ))}
            {images.map((im, i) => (
              <span key={i} className="relative">
                <img src={im.url} alt={L(lang, 'مرفق', 'Attachment')} className="h-14 r-2 border border-hair object-cover" />
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة الصورة', 'Remove image')}
                  onClick={() => setImages((cur) => cur.filter((_, k) => k !== i))}
                  className="absolute -end-1.5 -top-1.5 grid size-5 place-items-center r-full border border-hair bg-raised text-mute transition hover:text-coral active:scale-90"
                >
                  <X size={11} strokeWidth={3} />
                </button>
              </span>
            ))}
          </div>
        )}

        <ComposerPalette kit={kit} />

        <textarea
          ref={ta}
          rows={1}
          dir="auto"
          value={text}
          aria-label={L(lang, 'اكتب طلبك للوكيل', 'Type your request to the agent')}
          disabled={noModel}
          onChange={(e) => {
            const v = e.target.value
            updateText(v)
            kit.sync(v, e.target.selectionStart)
          }}
          onSelect={(e) => kit.sync(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => kit.close()}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData?.items ?? []).filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter((f): f is File => !!f)
            if (files.length) {
              e.preventDefault()
              void pickImageFiles(files)
            }
          }}
          onKeyDown={(e) => {
            if (kit.onKeyDown(e)) return
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder={
            noModel
              ? L(lang, 'اختر نموذجاً من الأعلى أولاً', 'Pick a model above first')
              : skillsPlaceholder(lang, activeSkills) ?? (running
                ? L(lang, 'أضف توجيهاً للوكيل…', 'Add a note for the agent…')
                : mode === 'agent'
                  ? L(lang, 'ماذا تريد أن أنجز على جهازك؟', 'What should I do on your PC?')
                  : L(lang, 'اكتب رسالتك…', 'Message Pilot…'))
          }
          className={`block max-h-[200px] w-full resize-none bg-transparent pb-1 pt-0.5 outline-none placeholder:text-faint disabled:cursor-not-allowed disabled:bg-bg/40 disabled:opacity-45 ${text ? '' : lang === 'ar' ? 'text-right' : 'text-left'}`}
        />

        {dictation.recording && dictation.interim && (
          <div className="dictation-interim" aria-live="polite">{dictation.interim}</div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1.5">
          <input
            ref={fileRef}
            type="file"
            accept={ALLOWED_IMAGE_TYPES.join(',')}
            multiple
            hidden
            onChange={(e) => {
              void pickImageFiles(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />

          <AddMenu
            sessionId={sessionId}
            disabled={noModel}
            withGoalPlan={wide}
            onImage={() => fileRef.current?.click()}
            onFiles={() => void handlePickNativeFiles()}
            onFolder={() => void handlePickNativeFolder()}
            onGoal={() => {
              if (!text.trim()) updateText(L(lang, 'الهدف: ', 'Goal: '))
              ta.current?.focus()
            }}
          />
          <PermissionPicker compact />

          {(running || phase === 'retrying' || phase === 'stopping') && (
            <span className="flex min-w-0 items-center gap-2 t-xs text-mute" role="status">
              {phase === 'retrying' ? <span className="retry-dot" aria-hidden /> : <LoaderCircle size={13} className="spin shrink-0 text-brass" />}
              <span className={`truncate ${phase === 'retrying' ? 'retry-live' : ''}`}>{phaseLabel || phaseOf(lang, phase)}{
                phase === 'retrying' ? <span className="retry-ellipsis" aria-hidden><i>.</i><i>.</i><i>.</i></span> : null
              }</span>
            </span>
          )}
          <span className="flex-1" />
          <ModelPicker dropUp />
          {dictation.recording ? (
            <div className="dictation-cluster" role="status" aria-label={L(lang, 'التسجيل الصوتي جارٍ', 'Recording')}>
              <button type="button" className="dictation-icon-btn" onClick={() => dictation.cancel()} aria-label={L(lang, 'إلغاء الإملاء', 'Cancel dictation')} title={L(lang, 'إلغاء الإملاء', 'Cancel dictation')}>
                <X size={14} />
              </button>
              <Mic size={14} className="shrink-0 text-coral" aria-hidden />
              <span className="dictation-wave" aria-hidden>
                <i /><i /><i /><i /><i /><i /><i />
              </span>
              <span className="dictation-time num" dir="ltr">{formatDictationTime(dictation.seconds)}</span>
              <button type="button" className="dictation-stop-btn" onClick={() => dictation.stop()} aria-label={L(lang, 'إيقاف الإملاء وإدخال النص', 'Stop dictation and insert text')} title={L(lang, 'إيقاف الإملاء وإدخال النص', 'Stop dictation and insert text')}>
                <Square size={10} fill="currentColor" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="dictation-btn"
              disabled={noModel || !sessionId}
              onClick={() => dictation.start()}
              aria-label={L(lang, 'إملاء صوتي', 'Dictate')}
              title={L(lang, 'إملاء صوتي', 'Dictate')}
            >
              <Mic size={15} />
            </button>
          )}
          {usage && usage.window > 0 && (
            <div ref={usageWrap} className="relative">
              <button
                type="button"
                className="composer-usage-btn"
                data-open={usageOpen}
                title={L(lang, 'استهلاك السياق والتكلفة', 'Context usage and cost')}
                aria-label={L(lang, 'استهلاك السياق والتكلفة', 'Context usage and cost')}
                aria-expanded={usageOpen}
                onClick={() => setUsageOpen((v) => !v)}
              >
                <svg viewBox="0 0 20 20" className="composer-usage-ring" aria-hidden>
                  <circle cx="10" cy="10" r="7.5" className="track" />
                  <circle cx="10" cy="10" r="7.5" className="fill" pathLength={100} strokeDasharray={`${usagePct} 100`} />
                </svg>
              </button>
              {usageOpen && (
                <div className="composer-usage-pop rise" role="dialog" aria-label={L(lang, 'تفاصيل الاستهلاك', 'Usage details')}>
                  <div className="composer-usage-row">
                    <span>{L(lang, 'السياق', 'Context')}</span>
                    <span className="num" dir="ltr">{compactNum(usage.tokens)} / {compactNum(usage.window)}</span>
                  </div>
                  <div className="composer-usage-row">
                    <span>{L(lang, 'المستخدم', 'Used')}</span>
                    <span className="num">{usagePct < 1 && usagePct > 0 ? usagePct.toFixed(1) : Math.round(usagePct)}%</span>
                  </div>
                  {usage.cost != null && usage.cost > 0 && (
                    <div className="composer-usage-row">
                      <span>{L(lang, 'التكلفة', 'Cost')}</span>
                      <span className="num" dir="ltr">{compactUsd(usage.cost)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {anyRunning && !canSubmit ? (
            <button type="button" className="composer-send composer-stop" onClick={() => void stop()} title={L(lang, 'إيقاف', 'Stop')} aria-label={L(lang, 'إيقاف العمل', 'Stop the agent')}>
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button type="button" className="composer-send" disabled={!canSubmit} onClick={() => void submit()} title={running ? L(lang, 'إرسال التوجيه', 'Send note') : L(lang, 'إرسال', 'Send')} aria-label={running ? L(lang, 'إرسال التوجيه', 'Send note') : L(lang, 'إرسال', 'Send')}>
              <ArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
      {mode === 'studio' && (wide || !hasMessages) && <div className="composer-dock"><ProjectPicker /></div>}
    </div>
  )
}
