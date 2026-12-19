import { bearerFetch, clearBrowserSession, clearSessionIfUnchanged, readBrowserSession, SESSION_STORE, restoreSession, storeBrowserSession } from './auth-flow.js?v=122'
import { siteLanguage } from './site-language.js?v=122'
import './effects.js?v=122'

const copy = {
  title: ['حسابي — Pilot', 'My account — Pilot'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  home: ['الرئيسية', 'Home'],
  plans: ['الباقات', 'Plans'],
  download: ['التحميل', 'Download'],
  heading: ['حسابي', 'My account'],
  loading: ['جارٍ تحميل حسابك…', 'Loading your account…'],
  unavailable: ['تعذّر تحميل حسابك الآن. تحقّق من اتصالك ثم أعد المحاولة.', 'We could not load your account right now. Check your connection and try again.'],
  signedOut: ['لست مسجّل الدخول. سجّل الدخول لعرض رصيدك واشتراكك.', 'You are not signed in. Sign in to see your credits and subscription.'],
  sessionExpired: ['انتهت صلاحية جلستك. سجّل الدخول مجددًا للمتابعة.', 'Your session expired. Sign in again to continue.'],
  retry: ['إعادة المحاولة', 'Try again'],
  signIn: ['تسجيل الدخول', 'Sign in'],
  signOut: ['خروج', 'Sign out'],
  openApp: ['فتح Pilot', 'Open Pilot'],
  available: ['الرصيد المتاح', 'Available credits'],
  reserved: ['المحجوز مؤقتًا', 'Reserved'],
  planLabel: ['الباقة', 'Plan'],
  renewLabel: ['نهاية الفترة', 'Period ends'],
  refresh: ['تحديث الرصيد', 'Refresh balance'],
  adjustment: ['رصيد مستحق بعد استرجاع دفعة', 'Credit adjustment after a payment reversal'],
  pending: ['دفعة قيد المطابقة. حدّث الرصيد بعد قليل ولا تدفع مجددًا.', 'A payment is still being matched. Refresh shortly and avoid paying again.'],
  paidHint: ['دفعت للتو؟ تأكد أن بريد الإيصال يطابق حسابك ثم حدّث الرصيد قبل إعادة الشراء.', 'Just paid? Match your receipt email to this account and refresh before buying again.'],
  stEnded: ['انتهى الاشتراك', 'Subscription ended'],
  history: ['آخر الحركات', 'Recent activity'],
  noHistory: ['لا توجد حركات على الرصيد بعد.', 'No balance activity yet.'],
  freePlan: ['مجاني', 'Free'],
  lifetime: ['وصول دائم', 'Lifetime access'],
  stNone: ['لا يوجد اشتراك نشط', 'No active subscription'],
  stActive: ['اشتراك نشط', 'Active subscription'],
  stPastDue: ['تأخرت دفعة الاشتراك', 'Subscription payment failed'],
  stCancelled: ['توقف التجديد', 'Renewal cancelled'],
  stRefunded: ['مسترجع', 'Refunded'],
  stDisputed: ['قيد النزاع', 'Disputed'],
  manage: ['إدارة الاشتراك في Gumroad', 'Manage subscription in Gumroad'],
  rSignup: ['رصيد ترحيبي', 'Welcome bonus'],
  rUsage: ['استهلاك Pilot', 'Pilot usage'],
  rPayment: ['دفعة اشتراك', 'Subscription payment'],
  rOther: ['تعديل الرصيد', 'Balance adjustment'],
  dangerTitle: ['حذف الحساب', 'Delete account'],
  dangerBody: ['حذف الحساب نهائيًا يمسح بريدك ورصيدك واشتراكاتك ومحادثاتك السحابية ولا يمكن التراجع عنه. إن كان لديك اشتراك نشط فأوقفه أولًا من رابط إدارة الاشتراك في إيصال Gumroad حتى لا يتجدد.', 'Deleting your account permanently removes your email, credits, subscriptions and cloud chats, and cannot be undone. If you have an active subscription, cancel renewal first from the manage-subscription link in your Gumroad receipt so it does not renew.'],
  confirmLabel: ['اكتب DELETE للتأكيد', 'Type DELETE to confirm'],
  deleteAccount: ['حذف حسابي نهائيًا', 'Delete my account'],
  deleteBusy: ['جارٍ حذف الحساب…', 'Deleting your account…'],
  deleteFailed: ['تعذّر حذف الحساب هذه المرة. لم يُحذف شيء — حاول مجددًا لاحقًا.', 'We could not delete your account. Nothing was removed — try again later.'],
  deleteDone: ['تم حذف حسابك. شكرًا لاستخدامك Pilot.', 'Your account was deleted. Thanks for using Pilot.']
}

const panel = document.getElementById('account')
const loadingPanel = document.getElementById('account-loading')
const status = document.getElementById('account-status')
const retryActions = document.getElementById('account-retry-actions')
const wallet = document.getElementById('account-wallet')
const email = document.getElementById('account-email')
const avatar = document.getElementById('account-avatar')
const state = document.getElementById('account-state')
const available = document.getElementById('account-available')
const reserved = document.getElementById('account-reserved')
const plan = document.getElementById('account-plan')
const renewal = document.getElementById('account-renewal')
const ledgerWrap = document.getElementById('account-ledger-wrap')
const ledger = document.getElementById('account-ledger')
const note = document.getElementById('account-note')
const manage = document.getElementById('account-manage')
const signOut = document.getElementById('account-sign-out')
const confirmInput = document.getElementById('account-confirm')
const deleteButton = document.getElementById('account-delete')
let session
let profile
let entries = []
let lang = 'ar'

const label = siteLanguage(copy, () => {
  lang = document.documentElement.lang
  render()
})
const msg = (key) => label(key)

const number = (value) => new Intl.NumberFormat(lang === 'ar' ? 'ar-SA' : 'en-US').format(value)
const date = (value) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-ca-gregory' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

function element(tag, className, content) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content !== undefined) node.textContent = content
  return node
}

function announce(key, tone) {
  note.hidden = !key
  note.textContent = key ? msg(key) : ''
  note.dataset.state = tone ?? ''
}

function showLoading(key) {
  panel.hidden = true
  loadingPanel.hidden = false
  status.dataset.state = key === 'loading' ? 'loading' : key === 'unavailable' ? 'failed' : 'warn'
  status.textContent = msg(key)
  retryActions.hidden = key === 'loading'
}

function reasonLabel(reason) {
  if (reason === 'signup_bonus') return msg('rSignup')
  if (reason === 'usage') return msg('rUsage')
  if (reason === 'gumroad_payment') return msg('rPayment')
  return msg('rOther')
}

function planName(id) {
  if (!id || id === 'free') return msg('freePlan')
  return id.charAt(0).toUpperCase() + id.slice(1)
}

function render() {
  if (panel.hidden || !profile) return
  email.textContent = session.email
  email.title = session.email
  avatar.textContent = (session.email.match(/[a-z0-9]/i) ?? ['P'])[0]
  const expired = profile.current_period_end && Date.parse(profile.current_period_end) <= Date.now()
  const statusLabel = { none: 'stNone', active: 'stActive', past_due: 'stPastDue', cancelled: 'stCancelled', refunded: 'stRefunded', disputed: 'stDisputed' }[profile.subscription_status]
  state.textContent = profile.lifetime_access ? msg('lifetime') : msg(expired && ['active', 'cancelled'].includes(profile.subscription_status) ? 'stEnded' : statusLabel)
  available.textContent = profile.lifetime_access ? '∞' : number(profile.available)
  announce(profile.payment_status === 'sync_incomplete' ? 'pending' : profile.plan_id === 'free' ? 'paidHint' : '')
  if (profile.credits < 0) {
    note.hidden = false
    note.textContent = msg('adjustment') + ' · ' + number(Math.abs(profile.credits))
  }
  reserved.textContent = number(profile.reserved)
  plan.textContent = planName(profile.plan_id)
  renewal.textContent = profile.current_period_end && profile.subscription_status !== 'none' ? date(profile.current_period_end) : '—'
  manage.hidden = !profile.plan_id || profile.plan_id === 'free' || !['active', 'cancelled', 'past_due'].includes(profile.subscription_status)
  ledgerWrap.hidden = false
  ledger.replaceChildren(...(entries.length ? entries.map((entry) => {
    const item = element('li')
    const amount = element('span', 'amount ' + (entry.delta > 0 ? 'credit' : 'debit'), (entry.delta > 0 ? '+' : '') + number(entry.delta))
    amount.dir = 'ltr'
    item.append(element('span', 'reason', reasonLabel(entry.reason)), amount, element('time', '', date(entry.created_at)))
    return item
  }) : [element('li', 'empty', msg('noHistory'))]))
  deleteButton.disabled = confirmInput.value !== 'DELETE'
  deleteButton.textContent = msg('deleteAccount')
}

async function signOutNow() {
  signOut.disabled = true
  try {
    await bearerFetch('/auth/v1/logout?scope=local', session.access_token, { method: 'POST', body: '{}' })
  } catch {}
  clearBrowserSession(localStorage)
  location.replace(new URL('./', location.href).href)
}

async function ensureIdentity(saved) {
  if (typeof saved.id === 'string' && /^[a-f0-9-]{36}$/.test(saved.id)) return saved
  const response = await bearerFetch('/auth/v1/user', saved.access_token)
  if (!response.ok) return null
  const user = await response.json()
  if (!user || typeof user.id !== 'string' || !user.email_confirmed_at) return null
  const next = { ...saved, id: user.id, email: user.email }
  storeBrowserSession(localStorage, next)
  return next
}

async function removeAccount() {
  deleteButton.disabled = true
  announce('deleteBusy')
  try {
    const response = await bearerFetch('/functions/v1/account-delete', session.access_token, { method: 'POST', body: '{}' })
    if (!response.ok) throw new Error('delete')
    clearBrowserSession(localStorage)
    try { localStorage.removeItem('nt.browser-device') } catch {}
    panel.hidden = true
    loadingPanel.hidden = false
    retryActions.hidden = true
    status.dataset.state = 'signedIn'
    status.textContent = msg('deleteDone')
  } catch {
    announce('deleteFailed', 'failed')
    deleteButton.disabled = false
  }
}

async function load() {
  showLoading('loading')
  confirmInput.value = ''
  let saved
  try {
    saved = await restoreSession(localStorage)
  } catch {
    saved = null
  }
  if (!saved) {
    showLoading('signedOut')
    return
  }
  try {
    session = await ensureIdentity(saved)
    if (!session) {
      clearBrowserSession(localStorage)
      showLoading('sessionExpired')
      return
    }
    const profileResponse = await bearerFetch('/functions/v1/billing-wallet', session.access_token, { method: 'POST', body: '{}' })
    const ledgerResponse = await bearerFetch('/rest/v1/credit_ledger?select=delta,reason,balance_after,created_at&user_id=eq.' + encodeURIComponent(session.id) + '&order=created_at.desc&limit=8', session.access_token)
    if (profileResponse.status === 401 || ledgerResponse.status === 401) {
      clearSessionIfUnchanged(localStorage, session)
      showLoading('sessionExpired')
      return
    }
    if (!profileResponse.ok || !ledgerResponse.ok) throw new Error('account')
    profile = await profileResponse.json()
    if (!Number.isSafeInteger(profile?.available) || !Number.isSafeInteger(profile.reserved) || !profile.plan_id) throw new Error('account')
    const recent = await ledgerResponse.json()
    entries = Array.isArray(recent) ? recent : []
  } catch {
    showLoading('unavailable')
    return
  }
  loadingPanel.hidden = true
  panel.hidden = false
  wallet.setAttribute('aria-busy', 'false')
  render()
}

signOut.addEventListener('click', () => { void signOutNow() })
confirmInput.addEventListener('input', () => { deleteButton.disabled = confirmInput.value !== 'DELETE' })
deleteButton.addEventListener('click', () => { if (confirmInput.value === 'DELETE') void removeAccount() })
document.getElementById('account-retry').addEventListener('click', () => { void load() })
document.getElementById('account-refresh').addEventListener('click', () => { void load() })
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
window.addEventListener('storage', event => { if (event.key === SESSION_STORE && (!event.newValue || readBrowserSession(localStorage)?.id !== session?.id)) location.reload() })
void load()
