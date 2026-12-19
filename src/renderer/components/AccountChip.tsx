import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ChevronDown, LoaderCircle, LogOut, Settings, Wallet } from 'lucide-react'
import type { AccountState, AccountWallet, AccountWalletEvent } from '@shared/ipc'
import { L, useLang } from '@/lib/i18n'
import { useStore } from '@/lib/store'
import { confirmAction } from './ConfirmDialog'

export default function AccountChip({ rail = false }: { rail?: boolean }) {
  const { lang } = useLang()
  const [account, setAccount] = useState<AccountState | null>(null)
  const [wallet, setWallet] = useState<AccountWallet | null>(null)
  const [loading, setLoading] = useState(true)
  const [walletError, setWalletError] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const openSettingsTab = useStore((s) => s.openSettingsTab)
  const notify = useStore((s) => s.notify)
  useEffect(() => {
    const f = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', f)
    return () => window.removeEventListener('mousedown', f)
  }, [])
  const planLabel = (id: string): string =>
    id === 'free' ? L(lang, 'مجاني', 'Free') : ({ starter: 'Starter', plus: 'Plus', pro: 'Pro' } as Record<string, string>)[id] ?? id
  const signOut = async () => {
    const ok = await confirmAction({
      title: L(lang, 'تسجيل الخروج', 'Sign out'),
      message: L(lang, 'ستبقى محادثاتك ورصيدك على حسابك، ويمكنك تسجيل الدخول مجدداً في أي وقت وعلى أي جهاز.', 'Your chats and credits stay on your account, and you can sign in again anytime on any device.'),
      confirmLabel: L(lang, 'تسجيل الخروج', 'Sign out'),
      tone: 'coral'
    })
    if (!ok) return
    setSigningOut(true)
    try {
      await window.nt.account.signOut()
    } catch {
      notify(L(lang, 'تعذّر تسجيل الخروج؛ حاول مجدداً.', 'Could not sign out; try again.'), 'error')
    } finally {
      setSigningOut(false)
    }
  }
  useEffect(() => {
    const offWelcome = window.nt.on<{ credits: number }>('account:welcome-granted', (event) => {
      notify(lang === 'ar' ? `حصلت على ${event.credits.toLocaleString('ar')} كريديت مجاناً لبدء التجربة` : `You received ${event.credits.toLocaleString()} free credits to get started`, 'info')
    })
    return offWelcome
  }, [lang, notify])
  useEffect(() => {
    let active = true
    let seq = 0
    let loaded = false
    let inFlight: Promise<void> | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const runLoad = (): Promise<void> => {
      if (inFlight) return inFlight
      const mine = ++seq
      if (!loaded) setLoading(true)
      let task!: Promise<void>
      task = (async () => {
        try {
          const current = await window.nt.account.state()
          if (!active || mine !== seq) return
          setAccount(current)
          if (!current.authenticated) {
            setWallet(null)
            setWalletError(false)
            return
          }
          try {
            const nextWallet = await window.nt.account.wallet()
            if (!active || mine !== seq) return
            setWallet(nextWallet)
            setWalletError(false)
          } catch {
            if (!active || mine !== seq) return
            setWallet(null)
            setWalletError(true)
          }
        } catch {
          if (!active || mine !== seq) return
          setAccount(null)
          setWallet(null)
          setWalletError(true)
        } finally {
          if (active && mine === seq) {
            loaded = true
            setLoading(false)
          }
        }
      })()
      inFlight = task
      void task.finally(() => { if (inFlight === task) inFlight = null })
      return task
    }
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; void runLoad() }, 300)
    }
    void runLoad()
    const offAccount = window.nt.on<AccountState>('account:changed', () => { schedule() })
    const offWallet = window.nt.on<AccountWalletEvent>('account:wallet-changed', (event) => {
      if (!active) return
      if (timer) { clearTimeout(timer); timer = null }
      setWallet(event.wallet)
      setWalletError(!!event.error)
      loaded = true
      setLoading(false)
    })
    window.addEventListener('focus', schedule)
    return () => {
      active = false
      seq++
      if (timer) clearTimeout(timer)
      offAccount()
      offWallet()
      window.removeEventListener('focus', schedule)
    }
  }, [])
  if (!account?.authenticated) return null
  const initial = (account.email ?? '?').charAt(0).toUpperCase()
  const railTitle = walletError
    ? L(lang, 'تعذّر تحديث الرصيد؛ قد لا تكون البيانات محدثة.', 'Could not refresh credits; the balance may be out of date.')
    : `${account.email ?? ''}${wallet && !walletError ? ` · ${wallet.lifetime_access ? '∞' : Math.max(0, wallet.credits).toLocaleString()} ${L(lang, 'كريدت', 'credits')}` : ''}`
  return (
    <span ref={ref} data-tour={rail ? 'account' : undefined} className={rail ? 'no-drag relative flex min-w-0' : 'no-drag relative flex items-center gap-1'}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label={L(lang, 'الحساب والاشتراك', 'Account & subscription')} className={rail ? 'side-account' : 'flex items-center gap-2 px-3 t-sm text-mute transition-colors hover:text-ink'} title={rail ? railTitle : walletError ? L(lang, 'تعذّر تحديث الرصيد؛ قد لا تكون البيانات محدثة.', 'Could not refresh credits; the balance may be out of date.') : account.email ?? ''}>
        <span className="relative flex shrink-0 items-center justify-center" aria-hidden="true">
          <span className={`flex h-6 w-6 items-center justify-center rounded-full bg-surface font-bold text-ink ${rail ? 't-sm' : 't-xs'}`}>{initial}</span>
          {rail && walletError && <span className="absolute -end-0.5 -top-0.5 h-2 w-2 rounded-full bg-coral" />}
        </span>
        {rail ? (wallet && !walletError ? <span><bdi className="num">{wallet.lifetime_access ? '∞' : Math.max(0, wallet.credits).toLocaleString()}</bdi> {L(lang, 'كريدت', 'credits')}</span> : <span>{L(lang, 'الحساب', 'Account')}</span>) : <>
          {loading ? <LoaderCircle size={13} className="spin" /> : walletError ? <AlertCircle size={13} className="text-coral" /> : <Wallet size={13} />}
          {!loading && wallet && !walletError && <span dir="ltr">{wallet.lifetime_access ? '∞' : Math.max(0, wallet.credits).toLocaleString()}</span>}
          {walletError && <span>{L(lang, 'الرصيد غير متاح', 'Balance unavailable')}</span>}
          <span className="max-w-[180px] truncate" dir="ltr">{account.email}</span>
          <ChevronDown size={13} className={`shrink-0 text-faint transition ${open ? 'rotate-180' : ''}`} />
        </>}
        <span className="sr-only">{L(lang, 'الحساب والرصيد', 'Account and credits')}</span>
      </button>
      {open && (
        <div className={`pop rise absolute z-50 w-72 r-4 p-2 ${rail ? 'bottom-full start-0 mb-[var(--sp-2)]' : 'end-0 top-full mt-[var(--sp-2)]'}`} role="menu" aria-label={L(lang, 'الحساب', 'Account')} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface t-sm font-bold text-ink" aria-hidden="true">{initial}</span>
            <span className="min-w-0">
              <span className="block max-w-[190px] truncate t-sm font-semibold text-ink" dir="ltr">{account.email}</span>
              <span className="block t-xs text-mute">
                {wallet && !walletError
                  ? `${planLabel(wallet.plan_id)} · ${wallet.lifetime_access ? '∞' : Math.max(0, wallet.credits).toLocaleString()} ${L(lang, 'كريدت', 'credits')}`
                  : L(lang, 'تعذّر تحديث الرصيد', 'Balance unavailable')}
              </span>
            </span>
          </div>
          <div className="border-t border-hair pt-1.5">
            <button type="button" role="menuitem" className="menu-item flex w-full items-center gap-2.5 r-2 px-2.5 py-2 text-start t-sm" onClick={() => { setOpen(false); openSettingsTab('subscription') }}>
              <Settings size={15} className="shrink-0 text-mute" />
              {L(lang, 'عرض الباقات والرصيد', 'View plans & balance')}
            </button>
            <button type="button" role="menuitem" className="menu-item flex w-full items-center gap-2.5 r-2 px-2.5 py-2 text-start t-sm" disabled={signingOut} onClick={() => { setOpen(false); void signOut() }}>
              {signingOut ? <LoaderCircle size={15} className="spin shrink-0 text-mute" /> : <LogOut size={15} className="shrink-0 text-mute" />}
              {L(lang, 'تسجيل الخروج', 'Sign out')}
            </button>
          </div>
        </div>
      )}
    </span>
  )
}
