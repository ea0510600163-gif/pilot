import {
  AlertTriangle,
  AppWindow,
  ArrowUp,
  Clapperboard,
  Code2,
  FileText,
  FolderOpen,
  Gamepad2,
  Globe,
  Mic,
  Search,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PickedFile, PickedFolder, SkillInfo } from '@shared/types'
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_BYTES, validateImages } from '@shared/images'
import PermissionPicker from '@/components/PermissionPicker'
import ModelPicker from '@/components/ModelPicker'
import ProjectPicker from '@/components/ProjectPicker'
import { useStore } from '@/lib/store'
import { buildComposerMessage, readImageFile, type ComposerImage } from '@/lib/composerSubmit'
import { formatDictationTime, useDictation } from '@/lib/useDictation'
import { AddMenu, ComposerPalette, ComposerRefChips, skillsPlaceholder, useComposerKit } from '@/components/chat/ComposerKit'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'
import gameCardImg from '@/assets/start-cards/game-3d.jpg'
import interactiveSiteCardImg from '@/assets/start-cards/interactive-site.jpg'
import appCardImg from '@/assets/start-cards/app.jpg'
import videoMontageCardImg from '@/assets/start-cards/video-montage.jpg'

const isAllowedImage = (mediaType: string): boolean =>
  (ALLOWED_IMAGE_TYPES as readonly string[]).includes(mediaType)

const MAX_IMAGE_MB = MAX_IMAGE_BYTES / (1024 * 1024)

interface Suggestion {
  icon: typeof Gamepad2
  image?: string
  skillId?: string
  labelAr: string
  labelEn: string
  promptAr?: string
  promptEn?: string
}

const SKILL_ENV: Record<string, string[]> = {
  'game-3d-pro': ['Canvas 2D', 'Three.js + Rapier', 'KayKit + Poly Haven'],
  'interactive-website': ['Design Tokens', 'WCAG 2.2 AA', 'Core Web Vitals', 'Lighthouse CI'],
  'app-builder': ['Flutter / RN / Capacitor', 'fastlane CI', 'Store Signing', 'Emulators & Devices'],
  'video-montage-pro': ['Timeline', 'Keyframes', 'Audio Mix', 'FFmpeg']
}

const SUGGESTIONS: Suggestion[] = [
  {
    icon: Gamepad2,
    image: gameCardImg,
    skillId: 'game-3d-pro',
    labelAr: 'لعبة',
    labelEn: 'Game'
  },
  {
    icon: Globe,
    image: interactiveSiteCardImg,
    skillId: 'interactive-website',
    labelAr: 'موقع تفاعلي',
    labelEn: 'Interactive site'
  },
  {
    icon: AppWindow,
    image: appCardImg,
    skillId: 'app-builder',
    labelAr: 'تطبيق',
    labelEn: 'App'
  },
  {
    icon: Clapperboard,
    image: videoMontageCardImg,
    skillId: 'video-montage-pro',
    labelAr: 'مونتاج فيديو',
    labelEn: 'Video Montage'
  },
  {
    icon: Code2,
    labelAr: 'كود',
    labelEn: 'Code',
    promptAr: 'اكتب لي كودًا احترافيًا كاملًا لـ',
    promptEn: 'Write me complete professional code for'
  },
  {
    icon: Search,
    labelAr: 'بحث',
    labelEn: 'Research',
    promptAr: 'ابحث في الويب عن أحدث المعلومات حول ',
    promptEn: 'Search the web for the latest information about '
  }
]

const GAME_IDEAS = [
  { label: ['كلاسيكية 2D', 'Classic 2D'], prompt: ['أنشئ لعبة أركيد ثنائية الأبعاد بواجهة كلاسيكية بسيطة. ابدأ بقالب classic واجعل الهدف والتحكم واضحين من أول شاشة.', 'Create a 2D arcade game with a simple classic interface. Start from the classic template with a clear objective and controls.'] },
  { label: ['مغامرة 3D', '3D adventure'], prompt: ['أنشئ مغامرة ثلاثية الأبعاد بأسلوب فني منمّق وشخصيات متحركة. ابدأ بقالب adventure.', 'Create a stylized 3D adventure with animated characters. Start from the adventure template.'] },
  { label: ['استكشاف واقعي 3D', 'Realistic 3D exploration'], prompt: ['أنشئ لعبة استكشاف ثلاثية الأبعاد من منظور الشخص الأول. ابدأ بقالب realistic واستخدم خامات وإضاءة متناسقة توحي بمكان حقيقي.', 'Create a first-person 3D exploration game. Start from the realistic template and use coherent materials and lighting to evoke a real place.'] },
  { label: ['فكرتي الخاصة', 'My own idea'], prompt: ['', ''] }
] as const

export default function StartComposer({ sessionId, onLayout }: { sessionId: string | null; onLayout?: (l: WorkspaceLayout) => void }) {
  const { lang } = useLang()
  const send = useStore((s) => s.send)
  const notify = useStore((s) => s.notify)
  const noModel = useStore((s) => !s.providers.length || !s.settings?.defaultModel)
  const mode = useStore((s) => s.mode)
  const skills = useStore((s) => s.skills)
  const activeSkills = useStore((s) => s.activeSkills)
  const pickedConnectors = useStore((s) => s.pickedConnectors)
  const switchSkill = useStore((s) => s.switchSkill)
  const clearComposerPicks = useStore((s) => s.clearComposerPicks)
  const providers = useStore((s) => s.providers)
  const defaultModel = useStore((s) => s.settings?.defaultModel ?? null)
  const workshopSkill = activeSkills.find((s) => SKILL_ENV[s.id])

  const vision = useMemo(() => {
    if (!defaultModel) return true
    const m = providers.find((p) => p.id === defaultModel.providerId)?.models.find((x) => x.id === defaultModel.modelId)
    return m ? m.vision : true
  }, [providers, defaultModel])

  const [text, setText] = useState('')
  const [images, setImages] = useState<ComposerImage[]>([])
  const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([])
  const [pickedFolder, setPickedFolder] = useState<PickedFolder | null>(null)
  const [reading, setReading] = useState(0)

  const readingRef = useRef(0)
  const submitting = useRef(false)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const fileRef = useRef<HTMLInputElement>(null)
  const ta = useRef<HTMLTextAreaElement>(null)

  const draftKey = sessionId ? `nt.draft.${sessionId}` : null

  const dictation = useDictation({
    lang,
    onText: (spoken) => {
      setText((cur) => {
        const joined = cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? `${cur} ${spoken}` : `${cur}${spoken}`
        if (draftKey) {
          if (joined) localStorage.setItem(draftKey, joined)
          else localStorage.removeItem(draftKey)
        }
        return joined
      })
    },
    onError: (message) => notify(message, 'error')
  })

  const updateText = (value: string) => {
    setText(value)
    if (draftKey) {
      if (value) localStorage.setItem(draftKey, value)
      else localStorage.removeItem(draftKey)
    }
  }

  const kit = useComposerKit({ text, updateText, ta, onLayout })

  useEffect(() => {
    dictation.cancel()
    if (sessionId) {
      const legacyKey = `nt.draft.start.${sessionId}`
      const legacy = localStorage.getItem(legacyKey)
      if (legacy && !localStorage.getItem(draftKey ?? '')) {
        if (draftKey) localStorage.setItem(draftKey, legacy)
      }
      if (legacy) localStorage.removeItem(legacyKey)
    }
    setText(draftKey ? localStorage.getItem(draftKey) ?? '' : '')
    setImages([])
    setPickedFiles([])
    setPickedFolder(null)
    kit.close()
  }, [sessionId, draftKey])

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])

  const pickImageFiles = async (files: File[]) => {
    const pickedSession = sessionRef.current
    readingRef.current += 1
    setReading(readingRef.current)
    const next: ComposerImage[] = []
    try {
      for (const file of files) {
        if (!isAllowedImage(file.type)) {
          notify(
            L(lang, `«${file.name}» ليس نوع صورة مدعوماً (PNG وJPEG وWebP وGIF)`, `“${file.name}” is not a supported image type (PNG, JPEG, WebP, GIF)`),
            'warn'
          )
          continue
        }
        if (file.size > MAX_IMAGE_BYTES) {
          notify(L(lang, `«${file.name}» أكبر من ${MAX_IMAGE_MB}MB — لم تُرفق`, `“${file.name}” exceeds ${MAX_IMAGE_MB}MB — not attached`), 'warn')
          continue
        }
        const image = await readImageFile(file)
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
      const newImages: ComposerImage[] = []
      const newFiles: PickedFile[] = []
      for (const item of list) {
        if (item.image) {
          newImages.push({
            mediaType: item.image.mediaType,
            data: item.image.data,
            url: `data:${item.image.mediaType};base64,${item.image.data}`
          })
        } else {
          newFiles.push(item)
        }
      }
      const checked = validateImages(newImages)
      if (checked.error) notify(checked.message?.[lang] ?? checked.error, 'warn')
      else if (newImages.length) {
        const room = Math.max(0, 6 - images.length)
        if (newImages.length > room) notify(L(lang, `الحد الأقصى 6 صور — أُرفق ${room} وتُجاهل الباقي`, `Maximum 6 images — attached ${room} and skipped the rest`), 'warn')
        setImages((cur) => [...cur, ...newImages].slice(0, 6))
      }
      if (newFiles.length) {
        const added = newFiles.filter((file) => !pickedFiles.some((p) => p.path === file.path)).length
        if (pickedFiles.length + added > 10) notify(L(lang, 'الحد الأقصى 10 ملفات — تُجاهل الزيادة', 'Maximum 10 files — extras were skipped'), 'warn')
        setPickedFiles((cur) => {
          const map = new Map(cur.map((f) => [f.path, f]))
          for (const file of newFiles) map.set(file.path, file)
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
      if (draftKey) localStorage.removeItem(draftKey)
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

  const applySuggestion = (suggestion: Suggestion) => {
    const prompt = (lang === 'ar' ? suggestion.promptAr : suggestion.promptEn) ?? ''
    const current = text.trim()
    if (!suggestion.skillId) {
      updateText(current ? `${text.replace(/\s+$/, '')} ${prompt}` : prompt)
    }
    if (suggestion.skillId) {
      onLayout?.('split')
      useStore.getState().setTab('workbench')
      const activate = (list: SkillInfo[]): boolean => {
        const found = list.find((s) => s.id === suggestion.skillId)
        if (found) switchSkill(found, Object.keys(SKILL_ENV))
        return !!found
      }
      if (!activate(skills)) {
        void useStore
          .getState()
          .refreshSkills()
          .then(() => {
            if (!activate(useStore.getState().skills)) notify(L(lang, 'لم تُفعّل المهارة المطلوبة — أعد المحاولة من قائمة المهارات', 'The requested skill was not activated — try again from the skills menu'), 'warn')
          })
          .catch(() => notify(L(lang, 'تعذّر تحميل المهارات لتفعيل المطلوبة', 'Could not load skills to activate the requested one'), 'error'))
      }
    }
    ta.current?.focus()
  }

  const pickGameIdea = (idea: (typeof GAME_IDEAS)[number]) => {
    const [first, ...rest] = text.split('\n\n')
    const existing = GAME_IDEAS.some(({ prompt }) => prompt.some((line) => line && line === first)) ? rest.join('\n\n') : text
    const prompt = L(lang, idea.prompt[0], idea.prompt[1])
    updateText([prompt, existing].filter(Boolean).join('\n\n'))
    ta.current?.focus()
  }

  return (
    <div className="composer-shell start-composer-shell" data-skill={workshopSkill?.id ?? ''}>
      <div className="start-composer-box">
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
            {pickedFiles.map((file) => (
              <span key={file.path} className="composer-chip" title={file.path}>
                <FileText size={12} className="shrink-0" />
                <span className="mono truncate" dir="ltr">{file.name}</span>
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة الملف', 'Remove file')}
                  onClick={() => setPickedFiles((cur) => cur.filter((x) => x.path !== file.path))}
                  className="ms-0.5 grid size-4 place-items-center rounded-full hover:bg-black/20"
                >
                  <X size={10} strokeWidth={3} />
                </button>
              </span>
            ))}
            {images.map((image, index) => (
              <span key={index} className="relative">
                <img src={image.url} alt={L(lang, 'مرفق', 'Attachment')} className="h-14 r-2 border border-hair object-cover" />
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة الصورة', 'Remove image')}
                  onClick={() => setImages((cur) => cur.filter((_, k) => k !== index))}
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
          rows={2}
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
              ? L(lang, 'اختر نموذجاً من الأسفل أولاً', 'Pick a model below first')
              : skillsPlaceholder(lang, activeSkills) ?? (mode === 'agent'
                ? L(lang, 'اطلب من الإيجنت فتح أي برنامج أو تنفيذ مهمة على جهازك…', 'Ask the agent to open any app or perform a task on your device…')
                : L(lang, 'اكتب ما تريد بناءه…', 'Describe what to build…'))
          }
          data-tour="prompt"
          className={`block max-h-[200px] w-full resize-none bg-transparent outline-none placeholder:text-faint disabled:cursor-not-allowed disabled:bg-bg/40 disabled:opacity-45 ${text ? '' : lang === 'ar' ? 'text-right' : 'text-left'}`}
        />

        {dictation.recording && dictation.interim && (
          <div className="dictation-interim" aria-live="polite">{dictation.interim}</div>
        )}

        <div className="start-toolbar">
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
            withGoalPlan
            onImage={() => fileRef.current?.click()}
            onFiles={() => void handlePickNativeFiles()}
            onFolder={() => void handlePickNativeFolder()}
            onGoal={() => {
              if (!text.trim()) updateText(L(lang, 'الهدف: ', 'Goal: '))
              ta.current?.focus()
            }}
          />

          <PermissionPicker compact />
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
              data-tour="mic"
              disabled={noModel || !sessionId}
              onClick={() => dictation.start()}
              aria-label={L(lang, 'إملاء صوتي', 'Dictate')}
              title={L(lang, 'إملاء صوتي', 'Dictate')}
            >
              <Mic size={15} />
            </button>
          )}

          <button
            type="button"
            className="start-send-btn"
            data-tour="send"
            disabled={!canSubmit}
            onClick={() => void submit()}
            aria-label={L(lang, 'إرسال', 'Send')}
            title={L(lang, 'إرسال', 'Send')}
          >
            <ArrowUp size={16} strokeWidth={2.4} />
          </button>
        </div>
      </div>

      {workshopSkill && (
        <div className="start-env-row" role="status">
          <span className="start-env-label">
            <Sparkles size={12} className="shrink-0" />
            {L(lang, 'بيئة العمل جاهزة', 'Work environment ready')}
          </span>
          {SKILL_ENV[workshopSkill.id].map((item) => (
            <span key={item} className="start-env-chip mono" dir="ltr">
              {item}
            </span>
          ))}
        </div>
      )}

      {mode === 'studio' && <>
        <div className="composer-dock">
          <ProjectPicker />
        </div>

        <div className="start-suggest-row" aria-label={L(lang, 'اقتراحات للبدء', 'Starter suggestions')}>
          {SUGGESTIONS.slice(4).map((suggestion) => {
            const Icon = suggestion.icon
            return (
              <button key={suggestion.labelEn} type="button" className="start-suggest-chip" onClick={() => applySuggestion(suggestion)}>
                <Icon size={13} className="shrink-0" />
                <span className="truncate">{lang === 'ar' ? suggestion.labelAr : suggestion.labelEn}</span>
              </button>
            )
          })}
        </div>

        <div className="start-cards" data-tour="workshops" aria-label={L(lang, 'ابدأ بمثال', 'Start with an example')}>
          {SUGGESTIONS.slice(0, 4).map((suggestion, index) => {
            const Icon = suggestion.icon
            return (
              <button
                key={suggestion.labelEn}
                type="button"
                className="start-card"
                data-tone={index}
                data-tour={suggestion.skillId === 'video-montage-pro' ? 'montage-card' : undefined}
                data-active={activeSkills.some((s) => s.id === suggestion.skillId) ? true : undefined}
                onClick={() => applySuggestion(suggestion)}
              >
                {suggestion.image && (
                  <>
                    <img className="start-card-img" src={suggestion.image} alt="" aria-hidden="true" draggable={false} />
                    <span className="start-card-scrim" aria-hidden="true" />
                  </>
                )}
                <span className="start-card-icon"><Icon size={19} strokeWidth={1.4} /></span>
                <span className="start-card-title">{lang === 'ar' ? suggestion.labelAr : suggestion.labelEn}</span>
              </button>
            )
          })}
        </div>
        {workshopSkill?.id === 'game-3d-pro' && (
          <div className="start-suggest-row" data-tour="workshop-start" aria-label={L(lang, 'أفكار ورشة الألعاب', 'Game workshop ideas')}>
            {GAME_IDEAS.map((idea) => (
              <button key={idea.label[1]} type="button" className="start-suggest-chip" onClick={() => pickGameIdea(idea)}>
                {L(lang, idea.label[0], idea.label[1])}
              </button>
            ))}
          </div>
        )}
      </>}
    </div>
  )
}
