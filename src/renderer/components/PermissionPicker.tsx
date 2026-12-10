import { ChevronDown, ClipboardList, Pencil, Shield, ShieldCheck, ShieldOff, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Lang, PermissionMode } from '@shared/types'
import { useStore } from '@/lib/store'
import { useLang } from '@/lib/i18n'
import { storedLang } from '@/lib/lang'
import { popStyle } from '@/lib/popover'
import { confirmAction } from './ConfirmDialog'

export interface PermissionOption {
  id: PermissionMode
  label: string
  labelEn: string
  short: string
  shortEn: string
  hint: string
  hintEn: string
  icon: LucideIcon
}

export const PERMISSION_OPTIONS: PermissionOption[] = [
  {
    id: 'plan',
    label: 'وضع الخطة',
    labelEn: 'Plan mode',
    short: 'خطة',
    shortEn: 'Plan',
    hint: 'يفحص الكود ويعرض خطة — لا يحرّر الملفات ولا ينفّذ الأوامر أو عمليات المنصات.',
    hintEn: 'Inspects the code and presents a plan — never edits files, runs commands, or calls platforms.',
    icon: ClipboardList
  },
  {
    id: 'ask',
    label: 'السؤال قبل التغيير',
    labelEn: 'Ask before changes',
    short: 'افتراضي',
    shortEn: 'Ask',
    hint: 'يسأل قبل كل تغيير في الملفات والأوامر. القراءة والبحث والأوامر الآمنة للقراءة فقط تنفّذ تلقائياً.',
    hintEn: 'Ask before each file changes and commands. Reads, search and read-only commands run automatically.',
    icon: ShieldCheck
  },
  {
    id: 'edit',
    label: 'قبول التعديلات',
    labelEn: 'Accept edits',
    short: 'تعديل',
    shortEn: 'Edits',
    hint: 'يقبل تعديلات ملفات مساحة العمل تلقائياً، والباقي يتبع وضع السؤال قبل التغيير.',
    hintEn: 'Accepts workspace file edits automatically; everything else follows Ask-before-changes mode.',
    icon: Pencil
  },
  {
    id: 'guarded',
    label: 'الوضع المستقل',
    labelEn: 'Autonomous mode',
    short: 'مستقل',
    shortEn: 'Guarded',
    hint: 'يسأل عند وجود خطر: الأوامر الخطرة فقط تحتاج موافقتك مرة لكل تنفيذ، وكل شيء آخر ينفّذ تلقائياً.',
    hintEn: "Ask when there's risk: dangerous commands need your approval once per run; everything else runs automatically.",
    icon: Shield
  },
  {
    id: 'full',
    label: 'الوصول الكامل',
    labelEn: 'Full access',
    short: 'وصول كامل',
    shortEn: 'Full access',
    hint: 'ينفّذ كل شيء مباشرة بلا أي سؤال — بما فيه الحذف والنشر وعمليات المنصات الخارجية.',
    hintEn: 'Runs everything directly with no questions at all — including deletion, publishing and external platform operations.',
    icon: ShieldOff
  }
]

export function pickPermissionText(o: PermissionOption, lang: Lang): { label: string; short: string; hint: string } {
  return lang === 'ar' ? { label: o.label, short: o.short, hint: o.hint } : { label: o.labelEn, short: o.shortEn, hint: o.hintEn }
}

function currentLang(): Lang {
  const s = useStore.getState().settings?.language
  if (s === 'ar' || s === 'en') return s
  return storedLang()
}

const WARNED_KEY = 'nt.fullAccessWarned'

export async function applyPermissionMode(mode: PermissionMode): Promise<boolean> {
  const st = useStore.getState()
  const sessionOverride = st.sessions.find((x) => x.id === st.sessionId)?.permissionMode ?? null
  if ((st.settings?.permissionMode ?? 'ask') === mode && !sessionOverride) return true
  const lang = currentLang()
  if (mode === 'full' && !localStorage.getItem(WARNED_KEY)) {
    const ok = await confirmAction({
      title: lang === 'ar' ? 'تفعيل الوصول الكامل' : 'Enable full access',
      message:
        lang === 'ar'
          ? 'سينفّذ النموذج كل إجراء مباشرة بلا أي سؤال — بما فيه حذف الملفات وأوامر النظام والنشر العام وعمليات المنصات الخارجية.\nإن أردت سؤالاً عند الخطر فقط (الأوامر الخطرة) فاختر «الوضع المستقل» بدلاً منه. يمكنك تغيير الوضع في أي وقت.'
          : 'The model will run every action directly with no questions at all — including deleting files, system commands, public publishing and external platform operations.\nFor questions only when there is risk (dangerous commands), choose "Autonomous mode" instead. You can change the mode at any time.',
      confirmLabel: lang === 'ar' ? 'تفعيل' : 'Enable',
      tone: 'coral'
    })
    if (!ok) return false
    localStorage.setItem(WARNED_KEY, '1')
  }
  await useStore.getState().setSettings({ permissionMode: mode })
  return true
}

export default function PermissionPicker({ compact = false }: { compact?: boolean }) {
  const { lang } = useLang()
  const globalMode = useStore((s) => s.settings?.permissionMode ?? 'ask')
  const sessionOverride = useStore((s) => s.sessions.find((x) => x.id === s.sessionId)?.permissionMode ?? null)
  const mode = sessionOverride ?? globalMode
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState<CSSProperties>({})
  const ref = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const active = PERMISSION_OPTIONS.find((o) => o.id === mode) ?? PERMISSION_OPTIONS[0]
  const t = pickPermissionText(active, lang)
  const Icon = active.icon

  useEffect(() => {
    const f = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', f)
    window.addEventListener('keydown', k)
    return () => {
      window.removeEventListener('mousedown', f)
      window.removeEventListener('keydown', k)
    }
  }, [])

  const place = (): CSSProperties => {
    const base = popStyle(btn.current, compact ? 232 : undefined)
    if (!compact || !btn.current) return base
    const r = btn.current.getBoundingClientRect()
    if (window.innerHeight - r.bottom >= 330) return base
    return { ...base, top: 'auto', bottom: window.innerHeight - r.top + 6 }
  }

  useEffect(() => {
    if (!open) return
    const f = () => setStyle(place())
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [open, compact])

  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    setStyle(place())
    setOpen(true)
  }

  const pick = async (id: PermissionMode) => {
    setOpen(false)
    await applyPermissionMode(id)
  }

  return (
    <div ref={ref} className="no-drag">
      <button
        ref={btn}
        className="model-pill"
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={lang === 'ar' ? `صلاحيات الأدوات: ${t.label}` : `Tool permissions: ${t.label}`}
        title={t.hint}
      >
        <Icon size={12} className={`shrink-0 ${mode === 'full' ? 'text-coral' : 'text-jade'}`} />
        <span className="max-w-[110px] truncate t-xs">{t.short}</span>
        <ChevronDown size={12} className={`shrink-0 text-faint transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className={`pop rise z-50 ${compact ? 'p-1' : 'p-1.5'} r-4`} style={style} role="listbox" aria-label={lang === 'ar' ? 'صلاحيات الأدوات' : 'Tool permissions'}>
          {PERMISSION_OPTIONS.map((o) => {
            const I = o.icon
            const on = o.id === mode
            const ot = pickPermissionText(o, lang)
            return (
              <button
                key={o.id}
                role="option"
                aria-selected={on}
                data-on={on}
                onClick={() => void pick(o.id)}
                className={`menu-item flex w-full items-center gap-2.5 r-2 text-start ${compact ? 'px-2 py-1.5' : 'items-start px-2.5 py-2'}`}
              >
                <I size={14} className={`shrink-0 ${compact ? '' : 'mt-0.5'} ${o.id === 'full' ? 'text-coral' : 'text-jade'}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block t-xs font-medium ${on ? 'text-brass-hi' : ''}`}>{ot.label}</span>
                  {!compact && <span className="mt-0.5 block t-2xs leading-[1.6] text-faint">{ot.hint}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
