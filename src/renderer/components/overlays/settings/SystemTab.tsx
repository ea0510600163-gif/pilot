import { Monitor, Moon, Sun } from 'lucide-react'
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
import { errText, SetGroup, SetRow, Switch } from '@/components/settingsShared'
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

  const fail = (e: unknown) => notify(errText(e), 'error')

  return (
    <div className="set-stack">
      <SetGroup>
        <SetRow label={lang === 'ar' ? 'اللغة' : 'Language'}>
          <div data-tour="settings-display" className="seg set-seg-sm" role="listbox" aria-label={lang === 'ar' ? 'اللغة' : 'Language'}>
            {(['ar', 'en'] as const).map((l) => (
              <button key={l} type="button" role="option" aria-selected={lang === l} onClick={() => setLang(l)} className="seg-item">
                {l === 'ar' ? 'العربية' : 'English'}
              </button>
            ))}
          </div>
        </SetRow>
        <SetRow label={lang === 'ar' ? 'المظهر' : 'Appearance'}>
          <div className="seg set-seg-sm" role="listbox" aria-label={lang === 'ar' ? 'المظهر' : 'Appearance'}>
            {([['dark', Moon], ['light', Sun], ['system', Monitor]] as const).map(([m, I]) => (
              <button key={m} type="button" role="option" aria-selected={theme.mode === m} onClick={() => theme.setMode(m as ThemeMode)} className="seg-item">
                <I size={14} /> {themeLabel(lang, m)}
              </button>
            ))}
          </div>
        </SetRow>
        <SetRow label={lang === 'ar' ? 'صوت الروبوت' : 'Robot voice'} desc={lang === 'ar' ? 'جمل قصيرة عند بدء المهمة وانتهائها. عند الإيقاف تُسمع نغمة التنبيه فقط.' : 'Short lines when a task starts or ends. When off, only the chime plays.'}>
          <Switch on={settings.robotVoice !== false} label={lang === 'ar' ? 'صوت الروبوت' : 'Robot voice'} onChange={(v) => void setSettings({ robotVoice: v }).catch(fail)} />
        </SetRow>
        <SetRow label={lang === 'ar' ? 'المهام المجدولة' : 'Scheduled tasks'} desc={lang === 'ar' ? 'تشغيل المهام المجدولة (cron) في مواعيدها أثناء فتح التطبيق. الإيقاف يمنع كل تشغيل مجدول دون حذف المهام.' : 'Run scheduled (cron) tasks at their times while the app is open. Off blocks every scheduled run without deleting jobs.'}>
          <Switch on={settings.cronEnabled !== false} label={lang === 'ar' ? 'المهام المجدولة' : 'Scheduled tasks'} onChange={(v) => void setSettings({ cronEnabled: v }).catch(fail)} />
        </SetRow>
        <SetRow label={lang === 'ar' ? 'متصفح الربط' : 'Link browser'} desc={lang === 'ar' ? 'تُفتح فيه روابط ربط الموصلات وتسجيل الدخول.' : 'Opens connector and sign-in links.'}>
          <select className="field set-select" data-tour="settings-browser" value={settings.externalBrowser ?? ''} onChange={(e) => saveBrowser({ externalBrowser: e.target.value })} aria-label={lang === 'ar' ? 'متصفح الربط' : 'Link browser'}>
            <option value="">{lang === 'ar' ? 'افتراضي النظام' : 'System default'}</option>
            {BROWSERS.filter((b) => installedBrowsers.includes(b.id) || b.id === settings.externalBrowser).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </SetRow>
        <SetRow label={lang === 'ar' ? 'نافذة خاصة' : 'Private window'} desc={lang === 'ar' ? 'فتح روابط الربط بلا حسابات مسجّلة مسبقاً.' : 'Open link-browser pages without signed-in accounts.'}>
          <Switch on={settings.externalBrowserPrivate === true} disabled={(settings.externalBrowser ?? '') === ''} label={lang === 'ar' ? 'نافذة خاصة' : 'Private window'} onChange={(v) => saveBrowser({ externalBrowserPrivate: v })} />
        </SetRow>
        <SetRow
          label={lang === 'ar' ? 'مجلد مساحة العمل' : 'Workspace folder'}
          desc={rootError ? <span className="text-coral">{rootError}</span> : defaultPrompts.workspaceRoot && root.trim() !== defaultPrompts.workspaceRoot ? (
            <button
              type="button"
              className="set-link"
              onClick={() => {
                setRoot(defaultPrompts.workspaceRoot)
                void setSettings({ workspaceRoot: defaultPrompts.workspaceRoot }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ المجلد: ${errText(e)}` : `Could not save folder: ${errText(e)}`, 'error'))
              }}
            >
              {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
            </button>
          ) : (lang === 'ar' ? 'تُنشأ المشاريع الجديدة داخله.' : 'New projects are created inside it.')}
        >
          <input
            dir="ltr"
            className="field mono set-input"
            value={root}
            data-tour="settings-workspace"
            onChange={(e) => setRoot(e.target.value)}
            onBlur={commitRoot}
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commitRoot())}
            aria-invalid={!!rootError || undefined}
            aria-label={lang === 'ar' ? 'مجلد مساحة العمل' : 'Workspace folder'}
          />
        </SetRow>
      </SetGroup>

      <SetGroup title={lang === 'ar' ? 'الصلاحيات' : 'Permissions'}>
        <SetRow
          label={lang === 'ar' ? 'متى يسألك Pilot' : 'When Pilot asks'}
          desc={<>
            {pickPermissionText(activePermission, lang).hint}
            {sessionOverride && <><br />{lang === 'ar' ? 'للجلسة الحالية تجاوز خاص، والاختيار هنا يغيّرها وحدها.' : 'This session has its own override; choosing here changes it only.'}</>}
          </>}
        >
          <select className="field set-select" data-tour="settings-permissions" value={effectivePermissionMode} onChange={(e) => void applyPermissionMode(e.target.value as typeof effectivePermissionMode)} aria-label={lang === 'ar' ? 'صلاحيات الأدوات' : 'Tool permissions'}>
            {PERMISSION_OPTIONS.map((o) => <option key={o.id} value={o.id}>{pickPermissionText(o, lang).label}</option>)}
          </select>
        </SetRow>
        <SetRow label={lang === 'ar' ? 'موافقة تلقائية على الخطر العالي' : 'Auto-approve high risk'} desc={lang === 'ar' ? 'للإجراءات عالية الخطورة غير الحرجة في وضعي الافتراضي والتعديل.' : 'High-risk, non-critical actions in Ask and Accept-edits modes.'}>
          <Switch on={settings.autoApproveHighRisk === true} label={lang === 'ar' ? 'موافقة تلقائية على الخطر العالي' : 'Auto-approve high risk'} onChange={(v) => void setSettings({ autoApproveHighRisk: v }).catch(fail)} />
        </SetRow>
        <details className="set-line-details">
          <summary>{lang === 'ar' ? 'قوائم الأدوات المسموحة والممنوعة' : 'Allowed and denied tool lists'}</summary>
          <div className="set-line-details-body">
            <div>
              <label className="set-label" htmlFor="perm-allowed-tools">{lang === 'ar' ? 'مسموحة دائماً — تتجاوز السؤال في الافتراضي والتعديل' : 'Always allowed — skip prompts in Ask and Edit'}</label>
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
                <button type="button" className="set-link mt-1" onClick={() => { allowDirtyRef.current = false; setAllowText(''); void setSettings({ permissionAllowedTools: [] }) }}>
                  {lang === 'ar' ? 'استعادة الافتراضي (فارغ)' : 'Restore default (empty)'}
                </button>
              )}
            </div>
            <div>
              <label className="set-label" htmlFor="perm-disallowed-tools">{lang === 'ar' ? 'ممنوعة دائماً — تُرفض في كل الأوضاع عدا المستقل والكامل' : 'Always denied — rejected in every mode except guarded and full'}</label>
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
                <button type="button" className="set-link mt-1" onClick={() => { disallowDirtyRef.current = false; setDisallowText(''); void setSettings({ permissionDisallowedTools: [] }) }}>
                  {lang === 'ar' ? 'استعادة الافتراضي (فارغ)' : 'Restore default (empty)'}
                </button>
              )}
            </div>
            <p className="set-hint">{lang === 'ar' ? 'افصل الأسماء بفاصلة، ويجب أن تطابق أسماء الأدوات حرفياً. تُحفظ عند مغادرة الحقل أو Enter.' : 'Comma-separated; names must match tool names exactly. Saved on blur or Enter.'}</p>
          </div>
        </details>
      </SetGroup>

      <SetGroup title={lang === 'ar' ? 'حدود التشغيل' : 'Runtime limits'}>
        {LIMITS.map((f) => {
          const t = limitText(lang, f.k)
          const scale = f.scale ?? 1
          return (
            <SetRow
              key={f.k}
              label={t.label}
              desc={settings[f.k] !== f.defaultValue ? (
                <button type="button" className="set-link" onClick={() => void setSettings({ [f.k]: f.defaultValue }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ الحد: ${errText(e)}` : `Could not save limit: ${errText(e)}`, 'error'))}>
                  {lang === 'ar' ? 'استعادة الافتراضي' : 'Restore default'}
                </button>
              ) : t.hint}
            >
              <div className="set-num" data-tour="settings-limits">
                <CapNum
                  label={t.label}
                  hint=""
                  value={(settings[f.k] ?? f.defaultValue) / scale}
                  min={f.min}
                  max={f.max}
                  onCommit={(n) => void setSettings({ [f.k]: n * scale }).catch((e) => notify(lang === 'ar' ? `تعذّر حفظ الحد: ${errText(e)}` : `Could not save limit: ${errText(e)}`, 'error'))}
                />
              </div>
            </SetRow>
          )
        })}
      </SetGroup>

      <SetGroup title={lang === 'ar' ? 'حول التطبيق' : 'About'}>
        {appInfo && <SetRow label={lang === 'ar' ? 'الإصدار' : 'Version'}><span className="mono t-sm text-mute" dir="ltr">{appInfo.version} · {appInfo.platform} {appInfo.arch}</span></SetRow>}
        <SetRow label={lang === 'ar' ? 'مجلد البيانات' : 'Data folder'} desc={appInfo && <span className="mono break-all" dir="ltr">{appInfo.userData}</span>}>
          <button type="button" className="chip" data-tour="settings-data" onClick={() => void window.nt.app.openDataFolder('data').catch(() => {})}>{lang === 'ar' ? 'فتح' : 'Open'}</button>
        </SetRow>
        <SetRow label={lang === 'ar' ? 'السجلات' : 'Logs'} desc={appInfo && <span className="mono break-all" dir="ltr">{appInfo.logsDir}</span>}>
          <button type="button" className="chip" onClick={() => void window.nt.app.openDataFolder('logs').catch(() => {})}>{lang === 'ar' ? 'فتح' : 'Open'}</button>
        </SetRow>
        <details className="set-line-details">
          <summary>{lang === 'ar' ? 'الخصوصية' : 'Privacy'}</summary>
          <p className="set-hint set-line-details-body">
            {lang === 'ar'
              ? 'لم يظهر في مراجعة الكود عميل تحليلات أو تيليمترية داخل التطبيق، لكن بعض الميزات تستخدم خدمات خارجية: تسجيل الدخول والمحفظة والاشتراك عبر Supabase، والمشتريات عبر Gumroad. عند تفعيل Pilot، تمر الطلبات عبر خادم Pilot إلى مزوّد النموذج المدمج؛ ومزوّدك الخاص يتلقى السياق مباشرةً. قد يشمل السياق رسائل ونتائج أدوات، وفي وضع Agent لقطات شاشة أو محتوى الحافظة. مفاتيح API ورموز الجلسة تُحفظ عبر تشفير Windows، بينما المحادثات والإعدادات المحلية غير مشفّرة. حذف مجلد البيانات لا يحذف حسابك أو سجلات الدفع والرصيد لدى الخدمات الخارجية.'
              : 'A code review found no analytics or telemetry client in the app, but some features use external services: sign-in, wallet, and subscription data through Supabase, and purchases through Gumroad. When enabled, Pilot requests pass through Pilot’s server to its configured model provider; your own provider receives context directly. Context may include messages and tool results, and Agent mode may send screenshots or clipboard content. API keys and session tokens are stored using Windows encryption, while local chats and settings are not encrypted. Deleting the local data folder does not delete your account or remote billing and credit records.'}
          </p>
        </details>
      </SetGroup>
    </div>
  )
}
