import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ExternalLink, History, KeyRound, LoaderCircle, RefreshCw, Wallet } from 'lucide-react'
import type { AccountActivityEntry, AccountState, AccountWallet, AccountWalletEvent } from '@shared/ipc'
import { useLang, L } from '@/lib/i18n'
import { SectionCard } from '@/components/settingsShared'
import { confirmAction } from '@/components/ConfirmDialog'

export default function SubscriptionTab() {
  const { lang } = useLang()
  const [account, setAccount] = useState<AccountState | null>(null)
  const [wallet, setWallet] = useState<AccountWallet | null>(null)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [licenseKey, setLicenseKey] = useState('')
  const [licenseBusy, setLicenseBusy] = useState(false)
  const [licenseNotice, setLicenseNotice] = useState('')
  const [licenseFailure, setLicenseFailure] = useState(false)
  const [activity, setActivity] = useState<AccountActivityEntry[] | null>(null)
  const [activityFailed, setActivityFailed] = useState(false)
  const activityGen = useRef(0)
  const loadActivity = useCallback(async () => {
    const mine = ++activityGen.current
    try {
      const rows = await window.nt.account.activity()
      if (mine !== activityGen.current) return
      setActivity(rows)
      setActivityFailed(false)
    } catch {
      if (mine === activityGen.current) setActivityFailed(true)
    }
  }, [])
  const planLabel = (id: string): string =>
    id === 'free' ? L(lang, 'مجاني', 'Free') : ({ starter: 'Starter', plus: 'Plus', pro: 'Pro' } as Record<string, string>)[id] ?? id
  const statusLabels: Record<string, string> = {
    none: L(lang, 'لا يوجد اشتراك مدفوع', 'No paid subscription'),
    active: L(lang, 'نشط', 'Active'),
    cancelled: L(lang, 'ملغي — يبقى حتى نهاية الفترة', 'Cancelled — active until period end'),
    past_due: L(lang, 'الدفع متأخر', 'Payment due'),
    ended: L(lang, 'منتهٍ', 'Ended'),
    refunded: L(lang, 'مسترد', 'Refunded'),
    disputed: L(lang, 'قيد النزاع', 'Disputed')
  }
  const inflightRef = useRef<Promise<void> | null>(null)
  const genRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refresh = useCallback((force = false): Promise<void> => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
    if (inflightRef.current && !force) return inflightRef.current
    const myGen = ++genRef.current
    let run!: Promise<void>
    run = (async () => {
      setBusy(true)
      setError(false)
      try {
        const current = await window.nt.account.state()
        if (myGen !== genRef.current) return
        setAccount(current)
        const next = current.authenticated ? await window.nt.account.wallet() : null
        if (myGen !== genRef.current) return
        setWallet(next)
        if (current.authenticated) void loadActivity()
        else setActivity(null)
        if (current.error) setError(true)
      } catch {
        if (myGen === genRef.current) {
          setWallet(null)
          setError(true)
        }
      } finally {
        if (inflightRef.current === run) inflightRef.current = null
        if (myGen === genRef.current) setBusy(false)
      }
    })()
    inflightRef.current = run
    return run
  }, [loadActivity])
  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { timerRef.current = null; void refresh() }, 300)
  }, [refresh])
  useEffect(() => {
    void refresh()
    const offAccount = window.nt.on<AccountState>('account:changed', () => { schedule() })
    const offWallet = window.nt.on<AccountWalletEvent>('account:wallet-changed', (event) => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
      genRef.current++
      inflightRef.current = null
      setWallet(event.wallet)
      setError(!!event.error)
      setBusy(false)
      if (event.wallet) void loadActivity()
    })
    const onVis = () => { if (document.visibilityState === 'visible') schedule() }
    window.addEventListener('focus', schedule)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      genRef.current++
      if (timerRef.current) clearTimeout(timerRef.current)
      offAccount()
      offWallet()
      window.removeEventListener('focus', schedule)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refresh, schedule, loadActivity])
  const signOut = async () => {
    setBusy(true)
    try {
      await window.nt.account.signOut()
      setWallet(null)
      setLicenseKey('')
      setLicenseNotice('')
      await refresh(true)
    } catch { setError(true) } finally { setBusy(false) }
  }
  const eraseAccount = async () => {
    const ok = await confirmAction({
      title: L(lang, 'حذف الحساب نهائياً؟', 'Delete account permanently?'),
      message: L(lang, 'سيتم حذف حسابك وكل بياناته نهائياً ولا يمكن استعادته.', 'Your account and all its data will be permanently deleted. This cannot be undone.'),
      confirmLabel: L(lang, 'حذف نهائي', 'Delete permanently'),
      tone: 'coral'
    })
    if (!ok) return
    setBusy(true)
    try {
      await window.nt.account.deleteAccount()
      setWallet(null)
      setLicenseKey('')
      setLicenseNotice('')
      await refresh(true)
    } catch { setError(true) } finally { setBusy(false) }
  }
  const activateLicense = async () => {
    const key = licenseKey.trim()
    if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) return
    setLicenseBusy(true)
    setLicenseNotice('')
    setLicenseFailure(false)
    try {
      const result = await window.nt.account.activateLicense(key)
      setLicenseKey('')
      setLicenseNotice(result.status === 'stale'
        ? L(lang, 'تم التحقق؛ الدفعة كانت مسجلة مسبقًا.', 'Verified; this payment was already recorded.')
        : L(lang, `تم تفعيل الدفعة وإضافة ${result.delta ?? 0} كريدت.`, `Payment activated; ${result.delta ?? 0} credits added.`))
      await refresh(true)
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      const message = code.includes('license_not_matched')
        ? L(lang, 'المفتاح غير صحيح أو لا يطابق بريد الحساب الحالي.', 'The key is invalid or does not match this account email.')
        : code.includes('license_not_eligible')
          ? L(lang, 'هذه الدفعة غير مؤهلة للتفعيل.', 'This payment is not eligible for activation.')
          : code.includes('billing_unavailable')
            ? L(lang, 'خدمة الدفع غير مهيأة حاليًا.', 'Billing is not configured yet.')
            : L(lang, 'تعذّر التفعيل؛ تحقق من المفتاح والاتصال.', 'Activation failed; check the key and connection.')
      setLicenseFailure(true)
      setLicenseNotice(message)
    } finally { setLicenseBusy(false) }
  }
  const planName = (id: string | null) => (id ? planLabel(id) : '')
  const activityLabel = (entry: AccountActivityEntry): string => {
    if (entry.reason === 'usage') return entry.model ? L(lang, `استخدام · ${entry.model}`, `Usage · ${entry.model}`) : L(lang, 'استخدام', 'Usage')
    if (entry.reason === 'gumroad_payment') return entry.delta >= 0 ? L(lang, `دفعة اشتراك ${planName(entry.plan)}`, `${planName(entry.plan)} subscription payment`).trim() : L(lang, `استرداد ${planName(entry.plan)}`, `${planName(entry.plan)} refund`).trim()
    if (entry.reason === 'signup_bonus') return L(lang, 'رصيد الترحيب', 'Welcome credits')
    return L(lang, 'تعديل على الرصيد', 'Balance adjustment')
  }
  const expired = wallet?.current_period_end && Date.parse(wallet.current_period_end) <= Date.now() && ['active', 'cancelled'].includes(wallet.subscription_status)
  const when = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-ca-gregory' : 'en', { dateStyle: 'medium', timeStyle: 'short' })
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString()}`
  return (
    <div className="set-stack">
      <SectionCard icon={Wallet} title={L(lang, 'الحساب والاشتراك', 'Account and subscription')} desc={account?.email ?? L(lang, 'تعذّر قراءة الحساب', 'Account unavailable')}>
        {wallet && <div className="sub-current"><div>
          <span className="sub-kicker">{L(lang, 'الباقة', 'Plan')}</span>
          <strong className="sub-current-plan">{planLabel(wallet.plan_id)}</strong>
          {wallet.lifetime_access && <span className="badge" data-tone="jade">{L(lang, 'دائم — مالك البرنامج', 'Lifetime — program owner')}</span>}
          <p className="set-hint">{L(lang, 'حالة الاشتراك', 'Subscription status')} · {expired ? statusLabels.ended : statusLabels[wallet.subscription_status] ?? wallet.subscription_status}</p>
          <p className="set-hint">{L(lang, 'الرصيد المتاح', 'Available credits')} · <strong dir="ltr">{wallet.lifetime_access ? '∞' : wallet.available.toLocaleString()}</strong></p>
          {wallet.credits < 0 && <p className="set-hint">{L(lang, 'تعديل مستحق بعد استرجاع دفعة', 'Outstanding credit adjustment after a reversal')} · {Math.abs(wallet.credits).toLocaleString()}</p>}
          {wallet.payment_status === 'sync_incomplete' && <p role="status" className="set-hint">{L(lang, 'دفعة قيد المطابقة. حدّث الرصيد بعد قليل ولا تدفع مجددًا.', 'Payment being matched. Refresh shortly and avoid paying again.')}</p>}
          {wallet.reserved > 0 && <p className="set-hint">{L(lang, 'قيد الاستخدام في الطلب الجاري (يُخصم منه المستهلك فعلياً فقط):', 'Held for the running request (only actual usage is deducted):')} <strong dir="ltr">{wallet.reserved.toLocaleString()}</strong></p>}
          {wallet.current_period_end && <p className="set-hint">{L(lang, 'نهاية الفترة', 'Period end')} · <strong dir="ltr">{when.format(new Date(wallet.current_period_end))}</strong></p>}
        </div></div>}
        {error && <p role="alert" className="set-hint">{L(lang, 'تعذّر تحديث بيانات الاشتراك؛ أخفينا الرصيد حتى لا نعرض قيمة قديمة على أنها مؤكدة.', 'Subscription details could not be refreshed; the balance is hidden so an old value is not shown as current.')}</p>}
        {account?.authenticated && <p className="set-hint">{L(lang, `محادثاتك ورصيدك محفوظان على حسابك (${account.email ?? ''}) وينتقلان معك إلى أي جهاز تسجل الدخول فيه.`, `Your chats and credits are saved to your account (${account.email ?? ''}) and follow you to any device you sign in on.`)}</p>}
        {wallet?.plan_id === 'free' && !wallet.lifetime_access && wallet.payment_status !== 'sync_incomplete' && <div className="sub-starter">
          <div>
            <strong>{L(lang, 'Starter · 1,000 كريدت', 'Starter · 1,000 credits')}</strong>
            <p className="set-hint">{L(lang, 'من 2.99 دولار بالدفع الشهري. قارن بالسنوي في صفحة الباقات واستخدم بريد حسابك عند الدفع.', '$2.99 billed monthly. Compare annual billing on the plans page and pay with your account email.')}</p>
          </div>
          <button className="btn btn-brass" disabled={busy} onClick={() => { setBusy(true); void window.nt.account.openCheckout('starter').catch(() => setError(true)).finally(() => setBusy(false)) }}>
            <ExternalLink size={14} /> {L(lang, 'اختيار Starter', 'Choose Starter')}
          </button>
        </div>}
        {account?.authenticated && <details className="provider-details mt-4">
          <summary>{L(lang, 'لديّ مفتاح ترخيص من Gumroad', 'I have a Gumroad license key')}<ChevronDown size={16} /></summary>
          <div className="provider-details-body">
            <div>
              <label className="set-label" htmlFor="license-key">{L(lang, 'تفعيل شراء Gumroad', 'Activate a Gumroad purchase')}</label>
              <p className="set-hint">{L(lang, 'استخدمه فقط إذا اشتريت ولم يصل الرصيد بعد: أدخل مفتاح الترخيص من إيصال الشراء، ويجب أن يطابق بريد الشراء بريد حسابك. عادة يصل الرصيد تلقائيًا بعد تأكيد الدفعة.', 'Use this only if you bought a plan and the credits have not arrived: enter the license key from your receipt; the purchase email must match your account email. Credits normally arrive automatically once the payment is confirmed.')}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input id="license-key" dir="ltr" autoComplete="off" className="field mono min-w-0 flex-1" value={licenseKey} maxLength={64} onChange={(e) => setLicenseKey(e.target.value)} placeholder={L(lang, 'مفتاح الترخيص', 'License key')} />
              <button className="btn btn-brass" disabled={licenseBusy || !/^[A-Za-z0-9-]{8,64}$/.test(licenseKey.trim())} onClick={() => void activateLicense()}>
                {licenseBusy ? <LoaderCircle size={14} className="spin" /> : <KeyRound size={14} />}
                {L(lang, 'تفعيل', 'Activate')}
              </button>
            </div>
            {licenseNotice && <p role={licenseFailure ? 'alert' : 'status'} className={`set-hint ${licenseFailure ? 'text-coral' : 'text-jade'}`}>{licenseNotice}</p>}
          </div>
        </details>}
        <div className="flex flex-wrap gap-2 mt-4">
          <button className="btn btn-brass" disabled={busy} data-tour="settings-billing" onClick={() => void refresh(true)}><RefreshCw size={14} className={busy ? 'spin' : undefined} /> {L(lang, 'تحديث', 'Refresh')}</button>
          <button className="btn" disabled={busy} onClick={() => { setBusy(true); void window.nt.account.openCheckout(null).catch(() => setError(true)).finally(() => setBusy(false)) }}><ExternalLink size={14} /> {L(lang, 'عرض الباقات', 'View plans')}</button>
          <button className="btn" disabled={busy} data-tour="settings-account-actions" onClick={() => void signOut()}>{L(lang, 'تسجيل الخروج', 'Sign out')}</button>
        </div>
        {account?.authenticated && <div className="mt-6 border-t border-hair pt-4">
          <p className="set-hint">{L(lang, 'أوقف التجديد أولًا من رابط إدارة الاشتراك في إيصال Gumroad. حذف الحساب يمحو المحادثات السحابية والرصيد وبيانات الاستخدام نهائيًا ولا يلغي الفوترة لدى Gumroad.', 'Cancel renewal first using the subscription link in your Gumroad receipt. Deletion permanently erases cloud chats, credits and usage data. Gumroad billing is managed separately.')}</p>
          <button className="btn btn-danger mt-2" disabled={busy} onClick={() => void eraseAccount()}>{L(lang, 'حذف الحساب نهائياً', 'Delete account permanently')}</button>
        </div>}
      </SectionCard>
      {account?.authenticated && !wallet?.lifetime_access && <SectionCard icon={History} title={L(lang, 'سجل الكريدت', 'Credit activity')} desc={L(lang, 'آخر الإضافات والاستهلاك على حسابك، مع الرصيد بعد كل حركة.', 'Recent additions and usage on your account, with the balance after each entry.')}>
        {activity === null && !activityFailed && <p role="status" className="set-hint flex items-center gap-2"><LoaderCircle size={14} className="spin" />{L(lang, 'جارٍ تحميل السجل…', 'Loading activity…')}</p>}
        {activityFailed && <p role="alert" className="set-hint text-coral">{L(lang, 'تعذّر تحميل سجل الكريدت؛ اضغط «تحديث» للمحاولة مجددًا.', 'Could not load credit activity; press Refresh to try again.')}</p>}
        {activity?.length === 0 && <p className="set-hint">{L(lang, 'لا توجد حركات بعد. ستظهر هنا الدفعات ورصيد الترحيب واستهلاك كل طلب.', 'No activity yet. Payments, welcome credits and per-request usage will appear here.')}</p>}
        {!!activity?.length && <ul className="sub-activity">
          {activity.map((entry) => (
            <li key={entry.id} className="sub-activity-row">
              <span className="min-w-0">
                <span className="sub-activity-label" dir="auto">{activityLabel(entry)}</span>
                <span className="sub-activity-meta">{when.format(new Date(entry.at))}</span>
              </span>
              <span className="sub-activity-amounts">
                <strong dir="ltr" data-tone={entry.delta > 0 ? 'gain' : 'spend'}>{signed(entry.delta)}</strong>
                <span className="sub-activity-meta" dir="ltr">{L(lang, 'الرصيد', 'Balance')} {entry.balance.toLocaleString()}</span>
              </span>
            </li>
          ))}
        </ul>}
      </SectionCard>}
    </div>
  )
}
