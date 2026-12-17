import { FolderOpen, Gauge, Globe, Info, Languages, Monitor, Moon, Palette, ShieldCheck, Sun, Volume2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_COMMAND_TIMEOUT_SEC,
  DEFAULT_COMPACT_AT_PERCENT,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_RUN_MS,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_TOTAL_STEPS,
  type AppInfo,
  type Lang
} from '@shared/types'
import { BROWSERS } from '@shared/browsers'
import { useStore } from '@/lib/store'
import { useTheme, type ThemeMode } from '@/lib/theme'
import { useLang } from '@/lib/i18n'
import { errText, SectionCard } from '@/components/settingsShared'
import { PERMISSION_OPTIONS, applyPermissionMode, pickPermissionText } from '@/components/PermissionPicker'
import { CapNum } from '@/components/ProviderForm'
import { TOOL_META_KEYS } from '@/lib/toolMeta'
import { parseIntegrationTool } from '@shared/integrations'

type LimitKey = 'maxSteps' | 'maxTotalStepsAcrossResumes' | 'maxRunMs' | 'commandTimeoutSec' | 'compactAtPercent' | 'maxOutputTokens' | 'autoArchiveDays'

const LIMITS: { k: LimitKey; min: number; max: number; scale?: number; defaultValue: number }[] = [
  { k: 'maxSteps', min: 1, max: 100000, defaultValue: DEFAULT_MAX_STEPS },
  { k: 'maxTotalStepsAcrossResumes', min: 1, max: 1000000, defaultValue: DEFAULT_MAX_TOTAL_STEPS },
  { k: 'maxRunMs', min: 1, max: 1440, scale: 60_000, defaultValue: DEFAULT_MAX_RUN_MS },
  { k: 'commandTimeoutSec', min: 1, max: 86400, defaultValue: DEFAULT_COMMAND_TIMEOUT_SEC },
  { k: 'compactAtPercent', min: 10, max: 99, defaultValue: DEFAULT_COMPACT_AT_PERCENT },
  { k: 'maxOutputTokens', min: 256, max: 2000000, defaultValue: DEFAULT_MAX_OUTPUT_TOKENS },
  { k: 'autoArchiveDays', min: 0, max: 3650, defaultValue: 0 }
]

function limitText(lang: Lang, k: LimitKey): { label: string; hint: string } {
  switch (k) {
    case 'maxSteps': return { label: lang === 'ar' ? 'حد الخطوات لكل جولة' : 'Step limit per run', hint: lang === 'ar' ? '1 – 100,000 دورة' : '1 – 100,000 cycles' }
    case 'maxTotalStepsAcrossResumes': return { label: lang === 'ar' ? 'حد الخطوات الإجمالي للمهمة' : 'Total step limit per task', hint: lang === 'ar' ? '1 – 1,000,000 دورة عبر الاستئنافات' : '1 – 1,000,000 cycles across resumes' }
    case 'maxRunMs': return { label: lang === 'ar' ? 'حد زمن الجولة (دقيقة)' : 'Run time limit (minutes)', hint: lang === 'ar' ? '1 – 1,440 دقيقة' : '1 – 1,440 minutes' }
    case 'commandTimeoutSec': return { label: lang === 'ar' ? 'مهلة الأمر (ثانية)' : 'Command timeout (seconds)', hint: lang === 'ar' ? '1 – 86,400 ثانية' : '1 – 86,400 seconds' }
    case 'compactAtPercent': return { label: lang === 'ar' ? 'تلخيص السياق عند %' : 'Compact context at %', hint: '10 – 99%' }
    case 'maxOutputTokens': return { label: lang === 'ar' ? 'أقصى tokens للرد' : 'Max reply tokens', hint: '256 – 2,000,000' }
    case 'autoArchiveDays': return { label: lang === 'ar' ? 'الأرشفة التلقائية بعد (يوم) — 0 = إيقاف' : 'Auto-archive after (days) — 0 = off', hint: lang === 'ar' ? '0 – 3,650 يوماً بلا نشاط' : '0 – 3,650 days idle' }
  }
}

const parseToolList = (value: string): string[] => value.split(/[\s,]+/).filter(Boolean)

const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_META_KEYS.filter((k) => k !== '__invalid_call'))

const unknownToolNames = (value: string): string[] => {
  const seen = new Set<string>()
  return parseToolList(value).slice(0, 500).filter((name) => {
    if (seen.has(name)) return false
    seen.add(name)
    return !KNOWN_TOOL_NAMES.has(name) && !parseIntegrationTool(name)
  })
}

const shownUnknown = (names: string[]): string => names.slice(0, 8).join(', ') + (names.length > 8 ? ` … +${names.length - 8}` : '')

function themeLabel(lang: Lang, m: 'dark' | 'light' | 'system'): string {
  if (lang === 'en') return m === 'dark' ? 'Dark' : m === 'light' ? 'Light' : 'System'
  return m === 'dark' ? 'ليلي' : m === 'light' ? 'نهاري' : 'النظام'
}

export default function SystemTab() {
  const settings = useStore((s) => s.settings)
  const defaultPrompts = useStore((s) => s.defaultPrompts)
  const setSettings = useStore((s) => s.setSettings)
  const notify = useStore((s) => s.notify)
  const sessionOverride = useStore((s) => s.sessions.find((x) => x.id === s.sessionId)?.permissionMode ?? null)
  const theme = useTheme()
  const { lang, setLang } = useLang()

  const [root, setRoot] = useState(settings?.workspaceRoot ?? '')
  useEffect(() => { setRoot(settings?.workspaceRoot ?? '') }, [settings?.workspaceRoot])
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [allowText, setAllowText] = useState('')
  const [disallowText, setDisallowText] = useState('')
  const allowDirtyRef = useRef(false)
  const disallowDirtyRef = useRef(false)
  useEffect(() => { if (!allowDirtyRef.current) setAllowText((settings?.permissionAllowedTools ?? []).join(', ')) }, [settings?.permissionAllowedTools])
  useEffect(() => { if (!disallowDirtyRef.current) setDisallowText((settings?.permissionDisallowedTools ?? []).join(', ')) }, [settings?.permissionDisallowedTools])
  const commitToolList = (value: string, key: 'permissionAllowedTools' | 'permissionDisallowedTools') => {
    if (key === 'permissionAllowedTools') allowDirtyRef.current = false
    else disallowDirtyRef.current = false
    const seen = new Set<string>()
    const list = parseToolList(value).filter((x) => !seen.has(x) && (seen.add(x), true))
    void setSettings({ [key]: list }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ القائمة: ${errText(e)}` : `Could not save list: ${errText(e)}`, 'error'))
  }
  useEffect(() => {
    let alive = true
    void window.nt.app.info().then((x) => { if (alive) setAppInfo(x) }).catch(() => {})
    return () => { alive = false }
  }, [])

  const [installedBrowsers, setInstalledBrowsers] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    void window.nt.app.browsers().then((x) => { if (alive) setInstalledBrowsers(x) }).catch(() => {})
    return () => { alive = false }
  }, [])

  if (!settings) return null

  const saveBrowser = (patch: Pick<Partial<typeof settings>, 'externalBrowser' | 'externalBrowserPrivate'>) => {
    void setSettings(patch).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ المتصفح: ${errText(e)}` : `Could not save browser: ${errText(e)}`, 'error'))
  }

  const rootTrim = root.trim()
  const rootError = rootTrim === '' ? (lang === 'ar' ? 'المسار مطلوب.' : 'Path is required.') : /[\\/]$/.test(rootTrim) ? (lang === 'ar' ? 'لا تجعل المسار ينتهي بفاصل (\\ أو /).' : 'Path must not end with a separator (\\ or /).') : ''
  const commitRoot = () => {
    if (rootError) {
      notify(lang === 'ar' ? `مجلد مساحة العمل: ${rootError}` : `Workspace folder: ${rootError}`, 'warn')
      setRoot(settings.workspaceRoot)
      return
    }
    if (rootTrim !== settings.workspaceRoot) {
      void setSettings({ workspaceRoot: rootTrim }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ المجلد: ${errText(e)}` : `Could not save folder: ${errText(e)}`, 'error'))
    }
  }

  const effectivePermissionMode = sessionOverride ?? settings.permissionMode
  const activePermission = PERMISSION_OPTIONS.find((o) => o.id === effectivePermissionMode) ?? PERMISSION_OPTIONS[0]
  const allowUnknown = unknownToolNames(allowText)
  const disallowUnknown = unknownToolNames(disallowText)

  return (
    <div className="set-stack">
      <SectionCard
        icon={ShieldCheck}
        title={lang === 'ar' ? 'صلاحيات الأدوات' : 'Tool permissions'}
        desc={lang === 'ar' ? 'من يقرّر تنفيذ الإجراء الخطر: أنت أم النموذج.' : 'Who approves risky actions: you or the model.'}
      >
        <div className="seg set-seg" role="listbox" aria-label={lang === 'ar' ? 'صلاحيات الأدوات' : 'Tool permissions'}>
          {PERMISSION_OPTIONS.map((o) => {
            const I = o.icon
            const t = pickPermissionText(o, lang)
            return (
              <button key={o.id} type="button" role="option" aria-selected={effectivePermissionMode === o.id} title={`${t.label} — ${t.hint}`} onClick={() => void applyPermissionMode(o.id)} className="seg-item">
                <I size={15} /> {t.short}
              </button>
            )
          })}
        </div>
        <p className="set-hint">{pickPermissionText(activePermission, lang).hint}</p>
        {sessionOverride && <p className="set-hint mt-1">{lang === 'ar' ? 'للجلسة الحالية تجاوز خاص — الاختيار هنا يغيّر هذه الجلسة فقط. لتغيير الوضع العام: بدّل من جلسة بلا تجاوز (يُلغي كل التجاوزات) أو اخرج من وضع الخطة.' : 'The current session has its own override — choosing here changes this session only. To change the global mode, switch from a session without an override (clears all overrides) or exit plan mode.'}</p>}
        <label className="mt-3 flex items-center gap-2 t-sm">
          <input
            type="checkbox"
            checked={settings.autoApproveHighRisk === true}
            onChange={(e) => void setSettings({ autoApproveHighRisk: e.target.checked }).catch((err) => notify(lang === 'ar' ? `تعذّر حفظ الإعداد: ${errText(err)}` : `Could not save setting: ${errText(err)}`, 'error'))}
          />
          <span>{lang === 'ar' ? 'الموافقة التلقائية على الإجراءات عالية الخطورة غير الحرجة (في وضعي السؤال والتعديلات)' : 'Auto-approve high-risk but non-critical actions (in Ask and Accept-edits modes)'}</span>
        </label>
        <div className="mt-4">
          <label className="set-label" htmlFor="perm-allowed-tools">{lang === 'ar' ? 'أدوات مسموحة دائماً (افصل بفاصلة) — تتجاوز سؤال الوضعين ask/edit' : 'Always-allowed tools (comma-separated) — bypass prompts in ask/edit modes'}</label>
          <input
            id="perm-allowed-tools"
            dir="ltr"
            className="field mono"
            value={allowText}
            onChange={(e) => { allowDirtyRef.current = true; setAllowText(e.target.value) }}
            onBlur={() => commitToolList(allowText, 'permissionAllowedTools')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitToolList(allowText, 'permissionAllowedTools') } }}
            placeholder="write_file, run_command"
          />
          {allowUnknown.length > 0 && <p role="alert" className="set-hint mt-1 text-coral">{lang === 'ar' ? `أسماء غير معروفة (بلا أثر): ${shownUnknown(allowUnknown)}` : `Unknown names (no effect): ${shownUnknown(allowUnknown)}`}</p>}
          {(settings.permissionAllowedTools ?? []).length > 0 && (
            <button type="button" className="chip mt-2" onClick={() => { allowDirtyRef.current = false; setAllowText(''); void setSettings({ permissionAllowedTools: [] }) }}>
              {lang === 'ar' ? 'استعادة الافتراضي (فارغ)' : 'Restore default (empty)'}
            </button>
          )}
        </div>
        <div className="mt-4">
          <label className="set-label" htmlFor="perm-disallowed-tools">{lang === 'ar' ? 'أدوات ممنوعة دائماً (افصل بفاصلة) — تُرفض في كل الأوضاع عدا التام والمستقل' : 'Always-denied tools (comma-separated) — rejected in every mode except full and guarded'}</label>
          <input
            id="perm-disallowed-tools"
            dir="ltr"
            className="field mono"
            value={disallowText}
            onChange={(e) => { disallowDirtyRef.current = true; setDisallowText(e.target.value) }}
            onBlur={() => commitToolList(disallowText, 'permissionDisallowedTools')}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitToolList(disallowText, 'permissionDisallowedTools') } }}
            placeholder="publish_site"
          />
          {disallowUnknown.length > 0 && <p role="alert" className="set-hint mt-1 text-coral">{lang === 'ar' ? `أسماء غير معروفة (بلا أثر): ${shownUnknown(disallowUnknown)}` : `Unknown names (no effect): ${shownUnknown(disallowUnknown)}`}</p>}
          {(settings.permissionDisallowedTools ?? []).length > 0 && (
            <button type="button" className="chip mt-2" onClick={() => { disallowDirtyRef.current = false; setDisallowText(''); void setSettings({ permissionDisallowedTools: [] }) }}>
              {lang === 'ar' ? 'استعادة الافتراضي (فارغ)' : 'Restore default (empty)'}
            </button>
          )}
        </div>
        <p className="set-hint mt-3">{lang === 'ar' ? 'الأسماء يجب أن تطابق أسماء الأدوات حرفياً؛ الأسماء المميزة بالأحمر غير معروفة وبلا أي أثر. تُحفظ القوائم عند مغادرة الحقل أو Enter.' : 'Names must match tool names exactly; names flagged in red are unrecognized and have no effect. Lists save on blur or Enter.'}</p>
      </SectionCard>

      <SectionCard
        icon={Palette}
        title={lang === 'ar' ? 'المظهر الهندسي' : 'Engineering appearance'}
        desc={lang === 'ar' ? 'ليلي (Obsidian Cyber) أو نهاري أو تبعاً للنظام.' : 'Dark (Obsidian Cyber), light, or system.'}
      >
        <div className="seg set-seg" role="listbox" aria-label={lang === 'ar' ? 'المظهر' : 'Appearance'}>
          {([['dark', Moon], ['light', Sun], ['system', Monitor]] as const).map(([m, I]) => (
            <button key={m} type="button" role="option" aria-selected={theme.mode === m} onClick={() => theme.setMode(m as ThemeMode)} className="seg-item">
              <I size={15} /> {themeLabel(lang, m)}
            </button>
          ))}
        </div>
      </SectionCard>

      <SectionCard
        icon={Languages}
        title={lang === 'ar' ? 'اللغة' : 'Language'}
        desc={lang === 'ar' ? 'لغة الواجهة — تُطبَّق فوراً على كل الشاشات.' : 'Interface language — applies instantly to all screens.'}
        action={lang !== 'ar' ? (
          <button type="button" className="chip" onClick={() => setLang('ar')}>
            Restore default
          </button>
        ) : undefined}
      >
        <div className="seg set-seg" role="listbox" aria-label={lang === 'ar' ? 'اللغة' : 'Language'}>
          {(['ar', 'en'] as const).map((l) => (
            <button key={l} type="button" role="option" aria-selected={lang === l} onClick={() => setLang(l)} className="seg-item">
              {l === 'ar' ? 'العربية' : 'English'}
            </button>
          ))}
        </div>
      </SectionCard>

      <SectionCard
        icon={Volume2}
        title={lang === 'ar' ? 'صوت الروبوت' : 'Robot voice'}
        desc={lang === 'ar' ? 'جمل صوتية قصيرة بلغة الواجهة عند بدء المهمة وانتهائها وعند السؤال أو الخطأ. عند الإيقاف تُستخدم نغمة التنبيه فقط.' : 'Short spoken lines in the interface language when a task starts, finishes, asks or fails. When off, only the notification chime plays.'}
        action={settings.robotVoice === false ? (
          <button type="button" className="chip" onClick={() => void setSettings({ robotVoice: true }).catch((e) => notify(errText(e), 'error'))}>
            {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
          </button>
        ) : undefined}
      >
        <label className="flex items-center gap-2 t-sm">
          <input
            type="checkbox"
            checked={settings.robotVoice !== false}
            onChange={(e) => void setSettings({ robotVoice: e.target.checked }).catch((err) => notify(errText(err), 'error'))}
          />
          <span>{lang === 'ar' ? 'تشغيل صوت الروبوت' : 'Enable robot voice'}</span>
        </label>
      </SectionCard>

      <SectionCard
        icon={Globe}
        title={lang === 'ar' ? 'متصفح الربط' : 'Link browser'}
        desc={lang === 'ar' ? 'المتصفح الذي تُفتح فيه روابط ربط الموصلات وتسجيل الدخول، لتختار الحساب المناسب.' : 'The browser that opens connector and sign-in links, so you can pick the right account.'}
        action={(settings.externalBrowser ?? '') !== '' || settings.externalBrowserPrivate === true ? (
          <button type="button" className="chip" onClick={() => saveBrowser({ externalBrowser: '', externalBrowserPrivate: false })}>
            {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
          </button>
        ) : undefined}
      >
        <div className="seg set-seg" role="listbox" aria-label={lang === 'ar' ? 'متصفح الربط' : 'Link browser'}>
          <button type="button" role="option" aria-selected={(settings.externalBrowser ?? '') === ''} onClick={() => saveBrowser({ externalBrowser: '' })} className="seg-item">
            {lang === 'ar' ? 'افتراضي النظام' : 'System default'}
          </button>
          {BROWSERS.filter((b) => installedBrowsers.includes(b.id) || b.id === settings.externalBrowser).map((b) => (
            <button key={b.id} type="button" role="option" aria-selected={settings.externalBrowser === b.id} onClick={() => saveBrowser({ externalBrowser: b.id })} className="seg-item">
              {b.name}
            </button>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-2 t-sm">
          <input
            type="checkbox"
            disabled={(settings.externalBrowser ?? '') === ''}
            checked={settings.externalBrowserPrivate === true}
            onChange={(e) => saveBrowser({ externalBrowserPrivate: e.target.checked })}
          />
          <span>{lang === 'ar' ? 'فتح الروابط في نافذة خاصة (بلا حسابات مسجّلة مسبقاً)' : 'Open links in a private window (no pre-signed-in accounts)'}</span>
        </label>
      </SectionCard>

      <SectionCard
        icon={FolderOpen}
        title={lang === 'ar' ? 'مجلد مساحة العمل' : 'Workspace folder'}
        desc={lang === 'ar' ? 'كل مشروع جديد يُنشأ داخل هذا المجلد في مجلد فرعي باسمه.' : 'Every new project is created inside this folder in a subfolder with its name.'}
        action={defaultPrompts.workspaceRoot && root.trim() !== defaultPrompts.workspaceRoot ? (
          <button
            type="button"
            className="chip"
            onClick={() => {
              setRoot(defaultPrompts.workspaceRoot)
              void setSettings({ workspaceRoot: defaultPrompts.workspaceRoot }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ المجلد: ${errText(e)}` : `Could not save folder: ${errText(e)}`, 'error'))
            }}
          >
            {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
          </button>
        ) : undefined}
      >
        <div>
          <input
            dir="ltr"
            className="field mono"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
            onBlur={commitRoot}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitRoot())}
            aria-invalid={!!rootError || undefined}
            aria-label={lang === 'ar' ? 'مجلد مساحة العمل' : 'Workspace folder'}
          />
          {rootError && <p className="set-hint mt-2 text-coral">{rootError}</p>}
        </div>
      </SectionCard>

      <SectionCard
        icon={Gauge}
        title={lang === 'ar' ? 'حدود التشغيل المتقدمة' : 'Advanced runtime limits'}
        desc={lang === 'ar' ? 'سقوف الوكيل — تُطبَّق على كل الجلسات فوراً. تُحفظ القيم عند مغادرة الحقل أو Enter.' : 'Agent ceilings — applied to all sessions immediately. Values save on blur or Enter.'}
      >
        <div className="set-grid set-grid-2">
          {LIMITS.map((f) => {
            const t = limitText(lang, f.k)
            const scale = f.scale ?? 1
            return (
              <div key={f.k} className="set-limit">
                {settings[f.k] !== f.defaultValue && (
                  <div className="flex justify-end">
                    <button type="button" className="set-link" onClick={() => void setSettings({ [f.k]: f.defaultValue }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ الحد: ${errText(e)}` : `Could not save limit: ${errText(e)}`, 'error'))}>
                      {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
                    </button>
                  </div>
                )}
                <CapNum
                  label={t.label}
                  hint={t.hint}
                  value={(settings[f.k] ?? f.defaultValue) / scale}
                  min={f.min}
                  max={f.max}
                  onCommit={(n) => void setSettings({ [f.k]: n * scale }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ الحد: ${errText(e)}` : `Could not save limit: ${errText(e)}`, 'error'))}
                />
              </div>
            )
          })}
        </div>
      </SectionCard>

      <SectionCard
        icon={Info}
        title={lang === 'ar' ? 'حول التطبيق والخصوصية' : 'About & privacy'}
        desc={lang === 'ar' ? 'الإصدار والمنصة وأماكن تخزين بياناتك.' : 'Version, platform, and where your data lives.'}
      >
        {appInfo && (
          <div className="set-grid set-grid-2">
            {[
              [lang === 'ar' ? 'الإصدار' : 'Version', appInfo.version],
              ['Electron / Chrome / Node', `${appInfo.electron} / ${appInfo.chrome} / ${appInfo.node}`],
              [lang === 'ar' ? 'المنصة' : 'Platform', `${appInfo.platform} ${appInfo.arch}`],
              [lang === 'ar' ? 'مجلد البيانات' : 'Data folder', appInfo.userData],
              [lang === 'ar' ? 'السجلات' : 'Logs', appInfo.logsDir]
            ].map(([label, value]) => (
              <div key={label} className="set-limit">
                <span className="set-label">{label}</span>
                <span className="mono t-sm break-all text-mute" dir="ltr">{value}</span>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" onClick={() => void window.nt.app.openDataFolder('data').catch(() => {})}>
            <FolderOpen size={15} /> {lang === 'ar' ? 'فتح مجلد البيانات' : 'Open data folder'}
          </button>
          <button type="button" className="btn" onClick={() => void window.nt.app.openDataFolder('logs').catch(() => {})}>
            <FolderOpen size={15} /> {lang === 'ar' ? 'فتح السجلات' : 'Open logs'}
          </button>
        </div>
        <p className="set-hint">
          {lang === 'ar'
            ? 'لم يظهر في مراجعة الكود عميل تحليلات أو تيليمترية داخل التطبيق، لكن بعض الميزات تستخدم خدمات خارجية: تسجيل الدخول والمحفظة والاشتراك عبر Supabase، والمشتريات عبر Gumroad. عند تفعيل Pilot، تمر الطلبات عبر خادم Pilot إلى مزوّد النموذج المدمج؛ ومزوّدك الخاص يتلقى السياق مباشرةً. قد يشمل السياق رسائل ونتائج أدوات، وفي وضع Agent لقطات شاشة أو محتوى الحافظة. مفاتيح API ورموز الجلسة تُحفظ عبر تشفير Windows، بينما المحادثات والإعدادات المحلية غير مشفّرة. حذف مجلد البيانات لا يحذف حسابك أو سجلات الدفع والرصيد لدى الخدمات الخارجية.'
            : 'A code review found no analytics or telemetry client in the app, but some features use external services: sign-in, wallet, and subscription data through Supabase, and purchases through Gumroad. When enabled, Pilot requests pass through Pilot’s server to its configured model provider; your own provider receives context directly. Context may include messages and tool results, and Agent mode may send screenshots or clipboard content. API keys and session tokens are stored using Windows encryption, while local chats and settings are not encrypted. Deleting the local data folder does not delete your account or remote billing and credit records.'}
        </p>
      </SectionCard>
    </div>
  )
}
