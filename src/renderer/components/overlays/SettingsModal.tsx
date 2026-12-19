import { Bot, Boxes, CircleHelp, CreditCard, Play, Plug, SlidersHorizontal, Sparkles, X, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Lang } from '@shared/types'
import { useStore, type SettingsTab } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import ProviderForm from '@/components/ProviderForm'
import { confirmAction } from '@/components/ConfirmDialog'
import Modal from './Modal'
import ProvidersTab from './settings/ProvidersTab'
import PromptsTab from './settings/PromptsTab'
import SkillsTab from './settings/SkillsTab'
import SubscriptionTab from './settings/SubscriptionTab'
import SystemTab from './settings/SystemTab'
import IntegrationsHub from '@/components/integrations/IntegrationsHub'
import { TOUR_GUIDES, type TourGuideId } from '@/lib/welcomeTour'

const SETTINGS_TABS: { id: SettingsTab; icon: LucideIcon; label: Record<Lang, string> }[] = [
  { id: 'system', icon: SlidersHorizontal, label: { ar: 'عام', en: 'General' } },
  { id: 'subscription', icon: CreditCard, label: { ar: 'الحساب والاشتراك', en: 'Account & billing' } },
  { id: 'providers', icon: Boxes, label: { ar: 'النماذج', en: 'Models' } },
  { id: 'skills', icon: Sparkles, label: { ar: 'المهارات', en: 'Skills' } },
  { id: 'integrations', icon: Plug, label: { ar: 'التكاملات', en: 'Integrations' } },
  { id: 'prompts', icon: Bot, label: { ar: 'التعليمات', en: 'Instructions' } },
  { id: 'help', icon: CircleHelp, label: { ar: 'المساعدة والجولات', en: 'Help and tours' } }
]

export default function SettingsModal({ onReplayTour, tourTab }: { onReplayTour: (id: TourGuideId) => void; tourTab?: SettingsTab }) {
  const canManage = useStore(s => s.canManageProviders)
  const providers = useStore((s) => s.providers)
  const settings = useStore((s) => s.settings)
  const running = useStore((s) => s.running)
  const currentTab = useStore((s) => s.settingsTab)
  const settingsTab = tourTab ?? currentTab
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const setOverlay = useStore((s) => s.setOverlay)
  const { lang } = useLang()

  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [promptsDirty, setPromptsDirty] = useState(false)
  const [editingDirty, setEditingDirty] = useState(false)

  useEffect(() => {
    if (!canManage || (editing && editing !== 'new' && !providers.some((p) => p.id === editing))) setEditing(null)
  }, [editing, providers, canManage])

  if (!settings) return null

  const confirmDiscard = async (): Promise<boolean> => confirmAction({
    title: L(lang, 'تجاهل التغييرات غير المحفوظة؟', 'Discard unsaved changes?'),
    message: L(lang, 'لديك تعديلات لم تُحفظ بعد. إغلاقها الآن سيلغيها نهائياً.', 'You have edits that have not been saved yet. Closing now will discard them permanently.'),
    confirmLabel: L(lang, 'تجاهل التغييرات', 'Discard changes'),
    tone: 'coral'
  })

  const tryCloseSettings = async () => {
    if (settingsTab === 'prompts' && promptsDirty && !(await confirmDiscard())) return
    setOverlay(null)
  }

  const trySwitchTab = async (id: SettingsTab) => {
    if (id === settingsTab) return
    if (settingsTab === 'prompts' && promptsDirty && !(await confirmDiscard())) return
    openSettingsTab(id)
  }

  const closeEditing = async () => {
    if (editingDirty && !(await confirmDiscard())) return
    setEditing(null)
  }

  if (editing && canManage) {
    const provider = providers.find((p) => p.id === editing)
    return (
      <Modal key={editing} title={provider?.name ?? L(lang, 'إضافة مزوّد', 'Add provider')} size={provider ? 'sm' : 'lg'} onClose={() => void closeEditing()}>
        <ProviderForm initial={provider} onDone={() => setEditing(null)} onCancel={() => void closeEditing()} onDirty={setEditingDirty} />
      </Modal>
    )
  }

  const active = SETTINGS_TABS.find((t) => t.id === settingsTab) ?? SETTINGS_TABS[0]

  return (
    <Modal key="settings" title={L(lang, 'الإعدادات', 'Settings')} onClose={() => void tryCloseSettings()} size="md" bare>
      <div className="set-shell">
        <aside className="set-rail">
          <h2 className="set-brand-title">{L(lang, 'الإعدادات', 'Settings')}</h2>
          <nav className="set-nav" role="tablist" aria-orientation="vertical" aria-label={lang === 'ar' ? 'أقسام الإعدادات' : 'Settings sections'}>
            {SETTINGS_TABS.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`settings-tab-${id}`}
                aria-controls={`settings-panel-${id}`}
                aria-selected={settingsTab === id}
                onClick={() => void trySwitchTab(id)}
                className="set-nav-item"
              >
                <Icon size={16} />
                <span>{label[lang]}</span>
              </button>
            ))}
          </nav>
        </aside>

        <div className="set-main">
          <header className="set-main-head">
            <h3 className="set-main-title">{active.label[lang]}</h3>
            <button className="icon-btn" onClick={() => void tryCloseSettings()} aria-label={lang === 'ar' ? 'إغلاق' : 'Close'}><X size={17} /></button>
          </header>

          <div className="set-scroll" key={settingsTab} id={`settings-panel-${active.id}`} role="tabpanel" data-tour={`settings-${active.id}`} aria-labelledby={`settings-tab-${active.id}`}>
            {settingsTab === 'providers' && <ProvidersTab onEdit={setEditing} />}
            {settingsTab === 'prompts' && <PromptsTab onDirty={setPromptsDirty} />}
            {settingsTab === 'skills' && <SkillsTab />}
            {settingsTab === 'integrations' && <IntegrationsHub />}
            {settingsTab === 'subscription' && <SubscriptionTab />}
            {settingsTab === 'system' && <SystemTab />}
            {settingsTab === 'help' && (
              <div className="set-stack">
                <p className="t-sm text-mute">{L(lang, 'اختر الصفحة اللي تبي تتعرّف على أزرارها.', 'Choose a page to learn what its controls do.')}</p>
                {running && <p className="t-sm text-mute">{L(lang, 'تتوفر الجولات بعد انتهاء المهمة الحالية.', 'Tours are available after the current task ends.')}</p>}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {(Object.keys(TOUR_GUIDES) as TourGuideId[]).map((id) => (
                    <button key={id} type="button" className="btn" onClick={() => onReplayTour(id)} disabled={running || providers.length === 0}>
                      <Play size={15} aria-hidden="true" />{TOUR_GUIDES[id].title[lang === 'ar' ? 0 : 1]}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
