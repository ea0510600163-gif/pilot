import { Boxes, Layers, Pencil, Plus, Trash2 } from 'lucide-react'
import { PRESETS } from '@shared/models'
import { useStore } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'
import { ProviderIcon } from '@/lib/providerIcons'
import { confirmAction } from '@/components/ConfirmDialog'
import { errText, SectionCard } from '@/components/settingsShared'

export default function ProvidersTab({ onEdit }: { onEdit: (id: string) => void }) {
  const canManage = useStore(s => s.canManageProviders)
  const providers = useStore((s) => s.providers)
  const settings = useStore((s) => s.settings)
  const setSettings = useStore((s) => s.setSettings)
  const refreshProviders = useStore((s) => s.refreshProviders)
  const notify = useStore((s) => s.notify)
  const { lang } = useLang()
  if (!settings) return null
  const models = providers.flatMap((p) => p.models.map((m) => ({ providerId: p.id, modelId: m.id, label: `${p.name} · ${m.id}` })))
  const key = (r: { providerId: string; modelId: string } | null) => (r ? `${r.providerId}::${r.modelId}` : '')
  const pick = (v: string) => { const [providerId, ...rest] = v.split('::'); return v ? { providerId, modelId: rest.join('::') } : null }
  const staleRef = (r: { providerId: string; modelId: string } | null) => !!r && !models.some((m) => m.providerId === r.providerId && m.modelId === r.modelId)
  const staleDefault = staleRef(settings.defaultModel)
  const staleFallback = staleRef(settings.fallbackModel)

  const remove = (p: { id: string; name: string }) => {
    void (async () => {
      const ok = await confirmAction({
        title: lang === 'ar' ? 'حذف المزود' : 'Delete provider',
        message: lang === 'ar' ? `سيُحذف «${p.name}» وكل نماذجه من الإعدادات. لا يمكن التراجع عن الحذف.` : `"${p.name}" and all its models will be removed from settings. Deletion cannot be undone.`,
        confirmLabel: lang === 'ar' ? 'حذف' : 'Delete',
        tone: 'coral'
      })
      if (!ok) return
      try {
        await window.nt.providers.remove(p.id)
        await refreshProviders()
        notify(lang === 'ar' ? 'تم حذف المزود' : 'Provider deleted', 'info')
      } catch (e) {
        notify(lang === 'ar' ? `تعذّر حذف المزود: ${errText(e)}` : `Could not delete provider: ${errText(e)}`, 'error')
      }
    })()
  }

  return (
    <div className="set-stack">
      <SectionCard
        icon={Boxes}
        title={lang === 'ar' ? 'المزوّدون' : 'Providers'}
        action={canManage && <button className="btn btn-brass" onClick={() => onEdit('new')}><Plus size={15} /> {lang === 'ar' ? 'إضافة مزود' : 'Add provider'}</button>}
      >
        {!canManage && <p className="set-hint">{L(lang, 'تستخدم حاليًا Pilot. اشترك في أي باقة لإضافة مزوّد بمفتاحك الخاص.', 'You’re using Pilot. Subscribe to any plan to add your own provider.')}</p>}
        {providers.length === 0 ? (
          <div className="set-empty">
            <Boxes size={22} />
            <p>{lang === 'ar' ? 'لا مزوّدين بعد — أضف أول مزود لبدء الجلسات.' : 'No providers yet — add your first provider to start sessions.'}</p>
          </div>
        ) : (
          <div className="int-rows">
            {providers.map((p) => (
              <article key={p.id} className="int-item provider-saved-row">
                <button type="button" className="int-summary" disabled={!canManage} aria-label={L(lang, `تعديل ${p.name}`, `Edit ${p.name}`)} onClick={() => onEdit(p.id)}>
                  <ProviderIcon name={PRESETS.find((preset) => preset.baseUrl === p.baseUrl)?.name ?? p.name} />
                  <span className="int-name"><bdi>{p.name}</bdi></span>
                  {canManage && <Pencil size={15} className="int-chevron" />}
                </button>
                {canManage && <button type="button" className="icon-btn" aria-label={L(lang, `حذف ${p.name}`, `Delete ${p.name}`)} onClick={() => remove(p)}><Trash2 size={15} /></button>}
              </article>
            ))}
          </div>
        )}
      </SectionCard>

      <SectionCard
        icon={Layers}
        title={lang === 'ar' ? 'النماذج النشطة' : 'Active models'}
      >
        <div className="set-grid set-grid-2">
          <div>
            <label className="set-label" htmlFor="settings-default-model">{lang === 'ar' ? 'النموذج الافتراضي' : 'Default model'}</label>
            <select id="settings-default-model" className="field" value={key(settings.defaultModel)} onChange={(e) => void setSettings({ defaultModel: pick(e.target.value) })}>
              <option value="">{lang === 'ar' ? '— اختر —' : '— Select —'}</option>
              {staleDefault && settings.defaultModel && <option value={key(settings.defaultModel)}>{`${settings.defaultModel.modelId} (${lang === 'ar' ? 'غير متاح' : 'unavailable'})`}</option>}
              {models.map((m) => <option key={key(m)} value={key(m)}>{m.label}</option>)}
            </select>
            {staleDefault && <p className="set-hint mt-1 text-coral">{lang === 'ar' ? 'النموذج الافتراضي المحفوظ لم يعد موجوداً في أي مزوّد — اختر نموذجاً جديداً.' : 'The saved default model no longer exists in any provider — pick a new one.'}</p>}
          </div>
          <div>
            <label className="set-label" htmlFor="settings-fallback-model">{lang === 'ar' ? 'النموذج الاحتياطي (عند تكرار الفشل)' : 'Fallback model (on repeated failure)'}</label>
            <select id="settings-fallback-model" className="field" value={key(settings.fallbackModel)} onChange={(e) => void setSettings({ fallbackModel: pick(e.target.value) })}>
              <option value="">{lang === 'ar' ? '— بلا —' : '— None —'}</option>
              {staleFallback && settings.fallbackModel && <option value={key(settings.fallbackModel)}>{`${settings.fallbackModel.modelId} (${lang === 'ar' ? 'غير متاح' : 'unavailable'})`}</option>}
              {models.map((m) => <option key={key(m)} value={key(m)}>{m.label}</option>)}
            </select>
            {staleFallback && <p className="set-hint mt-1 text-coral">{lang === 'ar' ? 'النموذج الاحتياطي المحفوظ لم يعد موجوداً — اختر بديلاً أو اتركه بلا احتياطي.' : 'The saved fallback model no longer exists — pick another or leave it unset.'}</p>}
          </div>
        </div>
        {!staleDefault && !staleFallback && <p className="set-hint">{lang === 'ar' ? 'الاحتياطي يعمل فقط بعد تكرار فشل النموذج الافتراضي.' : 'The fallback engages only after the default model fails repeatedly.'}</p>}
      </SectionCard>
    </div>
  )
}
