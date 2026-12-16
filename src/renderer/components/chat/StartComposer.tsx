import {
  AlertTriangle,
  AppWindow,
  ArrowUp,
  Check,
  ChevronLeft,
  Clapperboard,
  Code2,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Globe,
  ImagePlus,
  ListChecks,
  LoaderCircle,
  Mic,
  Plug,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Square,
  Target,
  TerminalSquare,
  Upload,
  WandSparkles,
  X
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { IntegrationId, PickedFile, PickedFolder, SkillInfo } from '@shared/types'
import { PLATFORMS, isConnectorEnabled } from '@shared/integrations'
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_BYTES, validateImages } from '@shared/images'
import PermissionPicker, { applyPermissionMode } from '@/components/PermissionPicker'
import ModelPicker from '@/components/ModelPicker'
import ProjectPicker from '@/components/ProjectPicker'
import { useStore } from '@/lib/store'
import { buildComposerMessage, readImageFile, type ComposerImage } from '@/lib/composerSubmit'
import { formatDictationTime, useDictation, type DictationError } from '@/lib/useDictation'
import { skillLabel, skillDesc } from '@/lib/skillDisplay'
import { skillInitial, skillTone } from '@/lib/skillTone'
import { PlatformIcon, platformAccent } from '@/lib/platforms'
import { L, useLang } from '@/lib/i18n'
import type { WorkspaceLayout } from '@/components/WorkspaceRail'
import gameCardImg from '@/assets/start-cards/game-3d.jpg'
import interactiveSiteCardImg from '@/assets/start-cards/interactive-site.jpg'
import appCardImg from '@/assets/start-cards/app.jpg'
import videoMontageCardImg from '@/assets/start-cards/video-montage.jpg'

const isAllowedImage = (mediaType: string): boolean =>
  (ALLOWED_IMAGE_TYPES as readonly string[]).includes(mediaType)

const MAX_IMAGE_MB = MAX_IMAGE_BYTES / (1024 * 1024)

interface SlashCommand {
  id: string
  label: string
  hint: string
  run: () => void
}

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
  'game-3d-pro': ['Three.js', 'Vite + TypeScript', 'glTF + KTX2', 'Blender Pipeline'],
  'interactive-website': ['Design Tokens', 'WCAG 2.2 AA', 'Core Web Vitals', 'Lighthouse CI'],
  'app-builder': ['Flutter / RN / Capacitor', 'fastlane CI', 'Store Signing', 'Emulators & Devices'],
  'video-montage-pro': ['Canvas Engine', 'FFmpeg', 'Code Draw', 'Generated Music']
}

const SUGGESTIONS: Suggestion[] = [
  {
    icon: Gamepad2,
    image: gameCardImg,
    skillId: 'game-3d-pro',
    labelAr: 'لعبة 3D',
    labelEn: '3D Game'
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

export default function StartComposer({ sessionId, onLayout }: { sessionId: string | null; onLayout?: (l: WorkspaceLayout) => void }) {
  const { lang } = useLang()
  const send = useStore((s) => s.send)
  const notify = useStore((s) => s.notify)
  const noModel = useStore((s) => !s.providers.length || !s.settings?.defaultModel)
  const mode = useStore((s) => s.mode)
  const skills = useStore((s) => s.skills)
  const activeSkill = useStore((s) => s.activeSkill)
  const setActiveSkill = useStore((s) => s.setActiveSkill)
  const importSkills = useStore((s) => s.importSkills)
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const integrations = useStore((s) => s.integrations)
  const sessionConnectors = useStore((s) => s.sessionConnectors)
  const setSessionConnectors = useStore((s) => s.setSessionConnectors)
  const providers = useStore((s) => s.providers)
  const defaultModel = useStore((s) => s.settings?.defaultModel ?? null)
  const connected = integrations.filter((x) => x.status === 'connected')
  const enabledCount = connected.filter((c) => isConnectorEnabled(sessionConnectors, c.id)).length

  const vision = useMemo(() => {
    if (!defaultModel) return true
    const m = providers.find((p) => p.id === defaultModel.providerId)?.models.find((x) => x.id === defaultModel.modelId)
    return m ? m.vision : true
  }, [providers, defaultModel])

  const [text, setText] = useState('')
  const [images, setImages] = useState<ComposerImage[]>([])
  const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([])
  const [pickedFolder, setPickedFolder] = useState<PickedFolder | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuView, setMenuView] = useState<'main' | 'skills' | 'connectors'>('main')
  const [skillQuery, setSkillQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [reading, setReading] = useState(0)
  const [slash, setSlash] = useState<string | null>(null)
  const [slashActive, setSlashActive] = useState(0)

  const readingRef = useRef(0)
  const submitting = useRef(false)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const fileRef = useRef<HTMLInputElement>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const menuWrap = useRef<HTMLDivElement>(null)

  const draftKey = sessionId ? `nt.draft.${sessionId}` : null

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
        if (draftKey) {
          if (joined) localStorage.setItem(draftKey, joined)
          else localStorage.removeItem(draftKey)
        }
        return joined
      })
    },
    onError: (code) => notify(dictationErrorText(code), 'error')
  })

  const skillFiltered = useMemo(() => {
    const q = skillQuery.trim().toLowerCase()
    if (!q) return skills
    return skills.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        (s.labelAr ?? '').toLowerCase().includes(q) ||
        (s.descriptionAr ?? '').toLowerCase().includes(q)
    )
  }, [skillQuery, skills])

  const slashCommands = useMemo<SlashCommand[]>(() => {
    const all: SlashCommand[] = [
      { id: 'skills', label: L(lang, 'إدارة المهارات', 'Manage skills'), hint: L(lang, 'مكتبة المهارات وإنشاء مهارة جديدة', 'Skill library and creating a new skill'), run: () => openSettingsTab('skills') },
      { id: 'prompt', label: L(lang, 'تخصيص برومنت الوكلاء', 'Customize agent prompts'), hint: L(lang, 'برومنت الوكيل الباني والمتحكّم بالكمبيوتر', 'Builder and computer-control agent prompts'), run: () => openSettingsTab('prompts') },
      { id: 'settings', label: L(lang, 'الإعدادات', 'Settings'), hint: L(lang, 'المزوّدون والنماذج والحدود', 'Providers, models, and limits'), run: () => openSettingsTab('providers') },
      { id: 'projects', label: L(lang, 'المشاريع', 'Projects'), hint: L(lang, 'فتح درج المشاريع', 'Open the projects drawer'), run: () => useStore.getState().setOverlay('projects') },
      { id: 'new', label: L(lang, 'محادثة جديدة', 'New chat'), hint: L(lang, 'بدء شات فارغ', 'Start an empty chat'), run: () => void useStore.getState().newSession() },
      { id: 'preview', label: L(lang, 'المعاينة', 'Preview'), hint: L(lang, 'فتح لوحة المعاينة الحيّة', 'Open the live preview panel'), run: () => { onLayout?.('stage'); useStore.getState().focusTab('preview') } },
      { id: 'code', label: L(lang, 'الكود', 'Code'), hint: L(lang, 'فتح شجرة الملفات', 'Open the file tree'), run: () => { onLayout?.('stage'); useStore.getState().focusTab('code') } },
      { id: 'terminal', label: L(lang, 'الطرفية', 'Terminal'), hint: L(lang, 'فتح طرفية العمليات', 'Open the process terminal'), run: () => { onLayout?.('stage'); useStore.getState().focusTab('terminal') } },
      { id: 'log', label: L(lang, 'سجل الوكيل', 'Agent log'), hint: L(lang, 'فتح سجل الأدوات والتنبيهات', 'Open the tools and alerts log'), run: () => { onLayout?.('stage'); useStore.getState().focusTab('log') } },
      { id: 'workbench', label: L(lang, 'بيئة العمل', 'Workbench'), hint: L(lang, 'خط الإنتاج والمونتاج والتدقيق', 'Pipeline, montage, and audits'), run: () => { onLayout?.('stage'); useStore.getState().focusTab('workbench') } }
    ]
    const q = (slash ?? '').trim().toLowerCase()
    if (!q) return all
    return all.filter((c) => c.id.startsWith(q) || c.label.toLowerCase().includes(q))
  }, [slash, openSettingsTab, lang, onLayout])

  const slashSkills = useMemo(() => {
    const q = (slash ?? '').trim().toLowerCase()
    if (!q) return skills
    return skills.filter((s) => s.id.toLowerCase().includes(q) || s.label.toLowerCase().includes(q))
  }, [slash, skills])

  const slashOpen = slash !== null
  const slashIndex = Math.max(0, Math.min(slashActive, slashCommands.length + slashSkills.length - 1))

  const closeMenu = () => {
    setMenuOpen(false)
    setMenuView('main')
    setSkillQuery('')
  }

  const toggleConnector = (id: IntegrationId) => {
    const base = (sessionConnectors ?? connected.map((c) => c.id)).filter((x) => connected.some((c) => c.id === x))
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
    void setSessionConnectors(next).catch((e) =>
      notify(L(lang, `تعذّر حفظ اختيار الموصلات: ${(e as Error).message}`, `Could not save the connector selection: ${(e as Error).message}`), 'error')
    )
  }

  const updateText = (value: string) => {
    setText(value)
    if (draftKey) {
      if (value) localStorage.setItem(draftKey, value)
      else localStorage.removeItem(draftKey)
    }
  }

  const applySlashCommand = (c: SlashCommand) => {
    updateText('')
    setSlash(null)
    c.run()
    ta.current?.focus()
  }

  const applySlashSkill = (s: SkillInfo) => {
    setActiveSkill(s)
    updateText('')
    setSlash(null)
    notify(L(lang, `فُعّلت مهارة «${skillLabel(s, lang)}»`, `Skill “${skillLabel(s, lang)}” activated`), 'info')
    ta.current?.focus()
  }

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
    setMenuOpen(false)
    setSlash(null)
  }, [sessionId, draftKey])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!menuWrap.current?.contains(e.target as Node)) closeMenu()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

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
    closeMenu()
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
    closeMenu()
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

  const handleSelectSkill = (skill: SkillInfo) => {
    setActiveSkill(skill)
    closeMenu()
    ta.current?.focus()
  }

  const handleImportSkills = async () => {
    setImporting(true)
    try {
      const { imported, failed } = await importSkills()
      if (imported.length) {
        notify(L(lang, `أُضيفت ${imported.length} مهارة إلى مكتبتك`, `Added ${imported.length} skill${imported.length > 1 ? 's' : ''} to your library`), 'info')
        closeMenu()
      }
      if (failed.length) notify(L(lang, `تعذّر استيراد: ${failed.join('، ')}`, `Could not import: ${failed.join(', ')}`), 'error')
    } catch (e) {
      notify(L(lang, `تعذّر استيراد المهارة: ${(e as Error).message}`, `Could not import skill: ${(e as Error).message}`), 'error')
    } finally {
      setImporting(false)
    }
  }

  const hasAttachments = images.length > 0 || pickedFiles.length > 0 || !!pickedFolder || !!activeSkill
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
      skill: activeSkill,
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
      setActiveSkill(null)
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
        if (found) setActiveSkill(found)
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

  return (
    <div className="composer-shell start-composer-shell" data-skill={activeSkill?.id ?? ''}>
      <div className="start-composer-box">
        {images.length > 0 && !vision && (
          <div role="status" className="mb-2 flex items-start gap-1.5 r-2 border border-brass/45 bg-brass/10 px-[var(--sp-2)] py-[var(--sp-1)] t-xs text-brass-hi">
            <AlertTriangle size={13} className="mt-px shrink-0" />
            <span>{L(lang, 'النموذج الحالي لا يرى الصور؛ سيُختار نموذج رؤية تلقائياً إن وُجد، وإلا فقد تُتجاهل الصور.', 'The current model cannot see images; a vision model is selected automatically when available, otherwise images may be ignored.')}</span>
          </div>
        )}
        {(activeSkill || pickedFolder || pickedFiles.length > 0 || images.length > 0) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {activeSkill && (
              <span className="composer-chip" data-kind="skill">
                <Sparkles size={12} className="shrink-0" />
                <span className="truncate">
                  {L(lang, 'مهارة: ', 'Skill: ')}
                  {skillLabel(activeSkill, lang)}
                </span>
                <button
                  type="button"
                  aria-label={L(lang, 'إزالة المهارة', 'Remove skill')}
                  onClick={() => setActiveSkill(null)}
                  className="ms-0.5 grid size-4 place-items-center rounded-full hover:bg-black/20"
                >
                  <X size={10} strokeWidth={3} />
                </button>
              </span>
            )}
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

        {slashOpen && (
          <div className="slash-menu rise" role="listbox" aria-label={L(lang, 'أوامر ومهارات سريعة', 'Quick commands and skills')}>
            {slashCommands.length > 0 && (
              <>
                <p className="px-2 pb-1 pt-0.5 t-2xs text-faint">{L(lang, 'أوامر', 'Commands')}</p>
                {slashCommands.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={i === slashIndex}
                    data-active={i === slashIndex}
                    className="slash-item"
                    onMouseEnter={() => setSlashActive(i)}
                    onClick={() => applySlashCommand(c)}
                  >
                    <span className="slash-icon"><TerminalSquare size={13} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-ink">{c.label}</span>
                      <span className="block truncate t-2xs text-mute">{c.hint}</span>
                    </span>
                    <span className="mono shrink-0 t-2xs text-faint">/{c.id}</span>
                  </button>
                ))}
              </>
            )}
            {slashSkills.length > 0 && (
              <>
                <p className="px-2 pb-1 pt-1.5 t-2xs text-faint">{L(lang, 'مهارات', 'Skills')}</p>
                {slashSkills.map((s, i) => {
                  const idx = slashCommands.length + i
                  const isCreator = s.id === 'skill-creator'
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="option"
                      aria-selected={idx === slashIndex}
                      data-active={idx === slashIndex}
                      className="slash-item"
                      onMouseEnter={() => setSlashActive(idx)}
                      onClick={() => applySlashSkill(s)}
                    >
                      <span className="slash-icon" style={isCreator ? { color: 'var(--color-brass-hi)' } : undefined}>
                        {isCreator ? <WandSparkles size={13} /> : <Sparkles size={12} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-ink">{skillLabel(s, lang)}</span>
                        <span className="block truncate t-2xs text-mute">{skillDesc(s, lang)}</span>
                      </span>
                      {isCreator && <span className="badge !h-4 !px-1.5 !text-[9px]" data-tone="jade">{L(lang, 'افتراضية', 'Default')}</span>}
                    </button>
                  )
                })}
              </>
            )}
            {slashCommands.length === 0 && slashSkills.length === 0 && (
              <p className="px-2 py-3 text-center t-xs text-mute">{L(lang, 'لا نتيجة مطابقة', 'No matching results')}</p>
            )}
          </div>
        )}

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
            if (v.startsWith('/') && !v.slice(1).includes(' ')) {
              setSlash(v.slice(1))
              setSlashActive(0)
            } else setSlash(null)
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData?.items ?? []).filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter((f): f is File => !!f)
            if (files.length) {
              e.preventDefault()
              void pickImageFiles(files)
            }
          }}
          onKeyDown={(e) => {
            if (slashOpen) {
              const total = slashCommands.length + slashSkills.length
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSlashActive((a) => (total ? (a + 1) % total : 0))
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSlashActive((a) => (total ? (a - 1 + total) % total : 0))
                return
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                const command = slashCommands[slashIndex]
                const skill = slashSkills[slashIndex - slashCommands.length]
                if (command) { e.preventDefault(); applySlashCommand(command); return }
                if (skill) { e.preventDefault(); applySlashSkill(skill); return }
              }
              if (e.key === 'Escape') { e.preventDefault(); setSlash(null); return }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder={
            noModel
              ? L(lang, 'اختر نموذجاً من الأسفل أولاً', 'Pick a model below first')
              : activeSkill?.id === 'skill-creator'
                ? L(lang, 'صف المهارة الاحترافية التي تريد من الوكيل صناعتها وحفظها في التطبيق…', 'Describe the professional skill you want the agent to craft and save in the app…')
                : activeSkill
                  ? L(lang, `اكتب طلبك لتنفيذه بمهارة «${skillLabel(activeSkill, lang)}»…`, `Write your request to run with skill “${skillLabel(activeSkill, lang)}”…`)
                  : mode === 'agent'
                    ? L(lang, 'اطلب من الإيجنت فتح أي برنامج أو تنفيذ مهمة على جهازك…', 'Ask the agent to open any app or perform a task on your device…')
                    : L(lang, 'اكتب رسالتك هنا…', 'Type your message here…')
          }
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

          <div ref={menuWrap} className="relative">
            <button
              type="button"
              className="composer-plus-btn disabled:cursor-not-allowed disabled:opacity-45"
              data-open={menuOpen}
              title={L(lang, 'إضافة صورة، ملف، مجلد، مهارة، أو موصلات', 'Add an image, file, folder, skill, or connectors')}
              aria-label={L(lang, 'قائمة الإضافات والمهارات والموصلات', 'Attachments, skills, and connectors menu')}
              aria-expanded={menuOpen}
              disabled={noModel}
              onClick={() => {
                if (menuOpen) {
                  closeMenu()
                  return
                }
                setMenuOpen(true)
                setMenuView('main')
                setSkillQuery('')
                void useStore.getState().refreshSkills().catch(() => {})
              }}
            >
              <Plus size={16} strokeWidth={2.4} />
            </button>

            {menuOpen && (
              <div className="composer-menu rise" data-view={menuView} role="menu" aria-label={L(lang, 'إضافات المحادثة', 'Conversation attachments')}>
                {menuView === 'main' ? (
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-menu-item"
                      title={L(lang, 'إرفاق صورة أو لقطة شاشة (Ctrl+V)', 'Attach an image or screenshot (Ctrl+V)')}
                      onClick={() => {
                        closeMenu()
                        fileRef.current?.click()
                      }}
                    >
                      <span className="composer-menu-icon"><ImagePlus size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'إضافة صورة', 'Add image')}</span>
                      <kbd className="composer-menu-kbd" dir="ltr">Ctrl+V</kbd>
                    </button>
                    <button type="button" role="menuitem" className="composer-menu-item" onClick={() => void handlePickNativeFiles()}>
                      <span className="composer-menu-icon"><FilePlus2 size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'إضافة ملف', 'Add file')}</span>
                    </button>
                    <button type="button" role="menuitem" className="composer-menu-item" onClick={() => void handlePickNativeFolder()}>
                      <span className="composer-menu-icon"><FolderPlus size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'إضافة مجلد', 'Add folder')}</span>
                    </button>
                    <div className="composer-menu-sep" />
                    <button type="button" role="menuitem" className="composer-menu-item" onClick={() => setMenuView('skills')}>
                      <span className="composer-menu-icon"><Sparkles size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'المهارات', 'Skills')}</span>
                      <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="sky">{skills.length}</span>
                      <ChevronLeft size={13} className="shrink-0 text-faint" />
                    </button>
                    <button type="button" role="menuitem" className="composer-menu-item" disabled={!sessionId} onClick={() => setMenuView('connectors')}>
                      <span className="composer-menu-icon"><Plug size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'الموصلات', 'Connectors')}</span>
                      <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="sky">{enabledCount}/{connected.length}</span>
                      <ChevronLeft size={13} className="shrink-0 text-faint" />
                    </button>
                    <div className="composer-menu-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-menu-item"
                      onClick={() => {
                        closeMenu()
                        if (!text.trim()) updateText(L(lang, 'الهدف: ', 'Goal: '))
                        ta.current?.focus()
                      }}
                    >
                      <span className="composer-menu-icon"><Target size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'هدف', 'Goal')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-menu-item"
                      onClick={() => {
                        closeMenu()
                        void applyPermissionMode('plan').then((ok) => {
                          if (ok) notify(L(lang, 'فُعّل وضع الخطة: فحص وعرض خطة دون تنفيذ', 'Plan mode on: inspect and present a plan without executing'), 'info')
                        })
                      }}
                    >
                      <span className="composer-menu-icon"><ListChecks size={12} /></span>
                      <span className="min-w-0 flex-1 truncate">{L(lang, 'خطة', 'Plan')}</span>
                    </button>
                  </div>
                ) : menuView === 'skills' ? (
                  <div className="space-y-1">
                    <div className="composer-menu-search">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuView('main')
                          setSkillQuery('')
                        }}
                        className="composer-menu-back"
                        aria-label={L(lang, 'رجوع', 'Back')}
                        title={L(lang, 'رجوع', 'Back')}
                      >
                        <ChevronLeft size={13} className="rotate-180" />
                      </button>
                      <Search size={12} className="shrink-0" />
                      <input
                        value={skillQuery}
                        onChange={(e) => setSkillQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            setMenuView('main')
                            setSkillQuery('')
                            return
                          }
                          if (e.key === 'Enter' && skillFiltered[0]) {
                            e.preventDefault()
                            handleSelectSkill(skillFiltered[0])
                          }
                        }}
                        placeholder={L(lang, 'ابحث عن مهارة', 'Search skills')}
                        aria-label={L(lang, 'ابحث عن مهارة', 'Search skills')}
                        autoFocus
                        spellCheck={false}
                      />
                    </div>
                    <div className="composer-menu-scroll">
                      {skillFiltered.map((skill) => {
                        const selected = activeSkill?.id === skill.id
                        return (
                          <button key={skill.id} type="button" onClick={() => handleSelectSkill(skill)} className="composer-menu-item" title={skillDesc(skill, lang) || skillLabel(skill, lang)}>
                            <span className="skill-avatar" data-tone={skillTone(skill.id)}>{skillInitial(skillLabel(skill, lang), skill.id)}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-semibold text-ink">{skillLabel(skill, lang)}</span>
                              <span className="block truncate t-2xs text-mute">{skillDesc(skill, lang)}</span>
                            </span>
                            {selected && <Check size={13} strokeWidth={3} className="shrink-0 text-brass-hi" />}
                          </button>
                        )
                      })}
                      {skillFiltered.length === 0 && (
                        <p className="px-2 py-3 text-center t-xs text-mute">{L(lang, 'لا مهارة مطابقة', 'No matching skill')}</p>
                      )}
                    </div>
                    <div className="composer-menu-sep" />
                    <button type="button" className="composer-menu-item" onClick={() => void handleImportSkills()} disabled={importing}>
                      <span className="composer-menu-icon">
                        {importing ? <LoaderCircle size={12} className="spin" /> : <Upload size={12} />}
                      </span>
                      <span className="min-w-0 flex-1">{L(lang, 'إضافة مهارة من جهازك', 'Add skill from local')}</span>
                    </button>
                    <button
                      type="button"
                      className="composer-menu-item"
                      onClick={() => {
                        closeMenu()
                        openSettingsTab('skills')
                      }}
                    >
                      <span className="composer-menu-icon"><Settings2 size={12} /></span>
                      <span className="min-w-0 flex-1">{L(lang, 'إدارة المهارات', 'Manage skills')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="composer-menu-search">
                      <button type="button" onClick={() => setMenuView('main')} className="composer-menu-back" aria-label={L(lang, 'رجوع', 'Back')} title={L(lang, 'رجوع', 'Back')}>
                        <ChevronLeft size={13} className="rotate-180" />
                      </button>
                      <Plug size={12} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-semibold text-ink">{L(lang, 'الموصلات', 'Connectors')}</span>
                      <span className="t-2xs num">{enabledCount}/{connected.length}</span>
                    </div>
                    <div className="composer-menu-scroll">
                      {connected.map((connector) => {
                        const on = isConnectorEnabled(sessionConnectors, connector.id)
                        return (
                          <button
                            key={connector.id}
                            type="button"
                            role="switch"
                            aria-checked={on}
                            className="composer-menu-item int-pick-row"
                            onClick={() => toggleConnector(connector.id)}
                          >
                            <span className="int-icon" style={{ color: platformAccent(connector.id) }}>
                              <PlatformIcon id={connector.id} size={13} />
                            </span>
                            <span className="min-w-0 flex-1 truncate font-semibold text-ink">{PLATFORMS[connector.id].name[lang]}</span>
                            <span className="int-switch" data-on={on} aria-hidden><span /></span>
                          </button>
                        )
                      })}
                      {connected.length === 0 && (
                        <p className="int-pick-empty">{L(lang, 'لا يوجد موصل متصل بعد.', 'No connector is connected yet.')}</p>
                      )}
                    </div>

                    <div className="composer-menu-sep" />

                    <button
                      type="button"
                      className="composer-menu-item"
                      onClick={() => {
                        closeMenu()
                        useStore.getState().setOverlay('integrations')
                      }}
                    >
                      <span className="composer-menu-icon"><Settings2 size={12} /></span>
                      <span className="min-w-0 flex-1">{L(lang, 'إدارة الموصلات', 'Manage connectors')}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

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
            disabled={!canSubmit}
            onClick={() => void submit()}
            aria-label={L(lang, 'إرسال', 'Send')}
            title={L(lang, 'إرسال', 'Send')}
          >
            <ArrowUp size={16} strokeWidth={2.4} />
          </button>
        </div>
      </div>

      {activeSkill && SKILL_ENV[activeSkill.id] && (
        <div className="start-env-row" role="status">
          <span className="start-env-label">
            <Sparkles size={12} className="shrink-0" />
            {L(lang, 'بيئة العمل جاهزة', 'Work environment ready')}
          </span>
          {SKILL_ENV[activeSkill.id].map((item) => (
            <span key={item} className="start-env-chip mono" dir="ltr">
              {item}
            </span>
          ))}
        </div>
      )}

      {mode === 'studio' && (
        <div className="composer-dock">
          <ProjectPicker />
        </div>
      )}

      <div className="start-suggest-row" aria-label={L(lang, 'اقتراحات للبدء', 'Starter suggestions')}>
        {SUGGESTIONS.map((suggestion) => {
          const Icon = suggestion.icon
          return (
            <button key={suggestion.labelEn} type="button" className="start-suggest-chip" onClick={() => applySuggestion(suggestion)}>
              <Icon size={13} className="shrink-0" />
              <span className="truncate">{lang === 'ar' ? suggestion.labelAr : suggestion.labelEn}</span>
            </button>
          )
        })}
      </div>

      <div className="start-cards" aria-label={L(lang, 'ابدأ بمثال', 'Start with an example')}>
        {SUGGESTIONS.slice(0, 4).map((suggestion, index) => {
          const Icon = suggestion.icon
          return (
            <button
              key={suggestion.labelEn}
              type="button"
              className="start-card"
              data-tone={index}
              data-active={activeSkill?.id === suggestion.skillId ? true : undefined}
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
    </div>
  )
}
