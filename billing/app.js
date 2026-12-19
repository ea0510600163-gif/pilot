import { SUPABASE_URL, PUBLISHABLE_KEY, createCheckoutTicket } from './config.js?v=122'
import { clearSessionIfUnchanged, readBrowserSession, restoreSession, sessionFromToken, storeBrowserSession } from './auth-flow.js?v=122'
import './effects.js?v=122'

import { languageUrl, siteLanguage } from './site-language.js?v=122'
import { fetchPlans, planDescriptions } from './catalog.js?v=122'

const copy = {
  title: ['أسعار Pilot لويندوز | الباقات الشهرية والسنوية', 'Pilot pricing for Windows | Monthly and yearly plans'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  navHome: ['الرئيسية', 'Home'],
  navAccount: ['تسجيل الدخول', 'Sign in'],
  myAccount: ['حسابي', 'My account'],
  navPlans: ['الباقات', 'Plans'],
  navHelp: ['الأسئلة الشائعة', 'FAQ'],
  navDownload: ['التحميل', 'Download'],
  headline: ['اختر رصيدك الشهري', 'Choose your monthly credits'],
  intro: ['نفس أدوات Pilot في كل باقة. ادفع كل شهر أو مرة في السنة، ويصلك الرصيد شهريًا.', 'All plans include the same Pilot tools. Pay monthly or yearly and receive credits each month.'],
  tryFree: ['جرّب Pilot مجانًا', 'Try Pilot free'],
  trialHint: ['28 كريدت للحسابات المؤهلة، ضمن الحد اليومي وبدون بطاقة.', '28 credits for eligible accounts, subject to a daily limit. No card needed.'],
  checkBalance: ['دفعت بالفعل؟ تحقّق من رصيدك', 'Already paid? Check your balance'],
  receiptEmail: ['استخدم هذا البريد في Gumroad لإضافة الرصيد إلى حسابك', 'Use this email at Gumroad to credit your account'],
  changedAccount: ['تغيّر الحساب في المتصفح. راجع البريد قبل المتابعة.', 'Your browser account changed. Check the email before continuing.'],
  yearlyUnavailable: ['الدفع السنوي غير متاح لهذه الباقة الآن. يمكنك اختيار الشهري.', 'Yearly billing is unavailable for this plan. You can choose monthly billing.'],
  monthlyAverage: ['متوسط شهري', 'monthly average'],
  creditUnit: ['كريدت', 'credits'],
  plansTitle: ['الباقات', 'Plans'],
  loading: ['جارٍ تحميل الباقات…', 'Loading plans…'],
  unavailable: ['تعذّر تحميل الباقات الآن. يمكنك إعادة المحاولة.', 'We could not load the plans. Please try again.'],
  prelaunch: ['سنفتح الشراء فور اكتمال تجهيز الخدمة — الباقات ظاهرة للمعاينة الآن.', 'Purchases open as soon as the service is ready — plans are previewable now.'],
  coming: ['قريبًا', 'Coming soon'],
  subscribe: ['تابع إلى الدفع', 'Continue to checkout'],
  review: ['راجع الباقة', 'Review plan'],
  reviewLabel: ['مراجعة الاشتراك', 'Subscription review'],
  reviewBilling: ['الدفع الشهري', 'Monthly billing'],
  reviewCredits: ['الرصيد مع كل دفعة', 'Credits per payment'],
  reviewNote: ['الإجمالي النهائي والضرائب — إن وجدت — يظهران في صفحة Gumroad قبل تأكيد الدفع. الاشتراك يتجدد شهريًا، ويمكنك إيقاف التجديد في أي وقت من رابط إدارة الاشتراك في إيصالك.', 'The final total and any taxes appear in Gumroad before you pay. Renews monthly — cancel anytime from the manage-subscription link in your receipt.'],
  reviewBack: ['رجوع للباقات', 'Back to plans'],
  signInContinue: ['سجّل الدخول للمتابعة', 'Sign in to continue'],
  checkoutFailed: ['تعذّر فتح صفحة الدفع هذه المرة، ولم يصلنا تأكيد شراء. حاول لاحقًا — وإن أكملت الدفع في Gumroad فعلًا فتحقق من إيصالك قبل المحاولة مجددًا كي لا تدفع مرتين.', 'Checkout could not open this time and no purchase was confirmed. Try again later — and if you did complete payment in Gumroad, check your receipt before retrying so you do not pay twice.'],
  checkoutUnavailable: ['الباقة ظاهرة للمعاينة، لكن تجهيز صفحة دفع Gumroad تعذّر هذه المرة — لم تُفتح أي صفحة دفع. حاول مجددًا بعد قليل.', 'The plan shows as previewable, but preparing your Gumroad checkout failed this time — no checkout page was opened. Try again shortly.'],
  checkoutExpired: ['انتهت جلسة دخولك. سجّل الدخول مجددًا وسنعيدك إلى هذه الباقة مباشرة.', 'Your sign-in session ended. Sign in again and we will bring you straight back to this plan.'],
  checkoutPending: ['جارٍ تجهيز صفحة دفع آمنة عبر Gumroad…', 'Preparing secure Gumroad checkout…'],
  retry: ['إعادة المحاولة', 'Try again'],
  month: ['/ شهريًا', '/ month'],
  periodMonth: ['شهري', 'Monthly'],
  periodYear: ['سنوي', 'Yearly'],
  periodLabel: ['مدة الدفع', 'Billing period'],
  yearlySave: ['وفّر حتى ٣٠٪', 'Save up to 30%'],
  billedYearly: ['تُدفع سنويًا', 'billed yearly'],
  reviewBillingYear: ['الدفع السنوي', 'Yearly billing'],
  reviewCreditsYear: ['الرصيد كل شهر لمدة سنة', 'Credits every month for a year'],
  reviewNoteYear: ['الإجمالي النهائي والضرائب — إن وجدت — يظهران في صفحة Gumroad قبل تأكيد الدفع. تدفع مرة كل سنة ويُضاف رصيد الباقة كل شهر طوال السنة، ويمكنك إيقاف التجديد من رابط إدارة الاشتراك في إيصالك.', 'The final total and any taxes appear in Gumroad before you pay. You pay once a year and your plan credits are added every month of that year — cancel renewal anytime from the manage-subscription link in your receipt.'],
  perCycle: ['كريدت مع كل دفعة شهرية', 'credits with each monthly payment'],
  perMonth: ['كريدت كل شهر', 'credits every month'],
  checkoutNote: ['الدفع بأمان عبر Gumroad. يُضاف رصيد الباقة تلقائيًا بعد تأكيد الدفعة، وتدير التجديد والإلغاء من رابط الاشتراك في إيصالك.', 'Secure checkout via Gumroad. Plan credits are added automatically once payment is confirmed — manage renewal or cancellation from your receipt link.'],
  trust1: ['دفع آمن عبر Gumroad', 'Secure checkout via Gumroad'],
  trust2: ['أوقف التجديد من إيصالك في أي وقت', 'Cancel renewal anytime from your receipt'],
  trust3: ['يُضاف الرصيد بعد تأكيد الدفعة', 'Credits added after payment confirmation'],
  trust4: ['الضرائب تظهر قبل تأكيد الدفع', 'Taxes shown before you pay'],
  q1: ['أين أرى رصيدي؟', 'Where can I see my balance?'],
  a1: ['من قسم الاشتراك داخل Pilot: الرصيد المتاح والمحجوز واستهلاكك الأخير في مكان واحد.', 'From the Subscription section in Pilot: available and reserved balance plus recent usage, in one place.'],
  q2: ['ما الذي يستهلك الكريدت بالضبط؟', 'What exactly uses credits?'],
  a2: ['تستهلك طلبات Pilot المدمجة رصيدًا حسب النموذج وطول السياق والرد. قد تتضمن المهمة عدة طلبات، وتُجمع كسور الكريدت. مفاتيحك الخاصة تُحاسَب لدى المزوّد مباشرة.', 'Built-in Pilot requests use credits based on the model, context and output. A task can include several requests. Fractions carry over. Your own API keys bill your provider account directly.'],
  q3: ['كيف أوقف التجديد؟', 'How do I stop renewal?'],
  a3: ['من رابط إدارة الاشتراك الموجود في إيصال Gumroad: السعر وموعد التجديد ظاهران دائمًا قبل الدفع، وبدون أي التزام بعد الإلغاء.', 'From the manage-subscription link in your Gumroad receipt: price and renewal date are always shown before payment, with no commitment after you cancel.'],
  q4: ['دفعت ولم يظهر الرصيد، ماذا أفعل؟', 'I paid but credits are missing — what now?'],
  a4: ['افتح حسابك ببريد إيصال Gumroad واضغط «تحديث الرصيد». إن بقيت الدفعة معلّقة احتفظ بالإيصال وتواصل مع البائع قبل الدفع مرة أخرى.', 'Sign in with your Gumroad receipt email, open My account and select Refresh balance. If still missing, keep the receipt and contact the seller before paying again.'],
  store: ['متجر Gumroad', 'Gumroad store'],
  bridgeReady: ['تم التعرف على حسابك من التطبيق ✓', 'Signed in from the app ✓'],
  bridgeFailed: ['انتهت صلاحية رابط الدخول من التطبيق. سجّل الدخول من جديد للمتابعة.', 'This app link expired. Sign in again to continue.'],
}


const hash = new URLSearchParams(location.hash.slice(1))
const selectedPlan = hash.get('plan')
const bridgeTicket = hash.get('bridge')
const requestedYear = hash.get('period') === 'year'
let account = readBrowserSession(localStorage)
let bridgeStatus = ''
if (selectedPlan || bridgeTicket) history.replaceState(null, '', '#plans')

const catalog = document.getElementById('catalog')
const status = document.getElementById('status')
const retry = document.getElementById('retry')
let lang
let plans = []
let statusKey = 'loading'
let checkoutBusy = false
let reviewedPlan
let period = requestedYear ? 'year' : 'month'
const periodSwitch = document.getElementById('period')
const dialog = document.getElementById('review')
dialog.addEventListener('click', (event) => { if (!checkoutBusy && event.target === dialog) dialog.close() })
dialog.addEventListener('cancel', event => { if (checkoutBusy) event.preventDefault() })
const pay = document.getElementById('go-pay')
const reviewStatus = document.getElementById('review-status')

const choose = (pair) => (pair ? pair[lang === 'ar' ? 0 : 1] : '')
const msg = (key) => choose(copy[key])
const localNumber = (value) => new Intl.NumberFormat(lang === 'ar' ? 'ar-SA' : 'en-US').format(value)
const price = (amount) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount / 100)

function element(tag, className, content) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content) node.textContent = content
  return node
}

function announce(key = '') {
  statusKey = key
  status.textContent = key ? msg(key) : ''
  status.hidden = !key
  retry.hidden = key !== 'unavailable'
}

function makeCard(plan, baseline) {
  const card = element('article', 'plan')
  card.dataset.featured = String(plan.id === 'plus')
  card.dataset.selected = String(plan.id === selectedPlan)
  const header = element('div', 'plan-head')
  header.append(element('h3', '', plan.name))
  const difference = baseline ? Math.round(100 * (1 - (plan.price_usd_cents * baseline.credits) / (baseline.price_usd_cents * plan.credits))) : 0
  if (difference > 0 && period === 'month') {
    const tag = lang === 'ar' ? 'أقل ' + localNumber(difference) + '٪ لكل كريدت' : localNumber(difference) + '% less per credit'
    const comparison = element('span', 'offer', tag)
    comparison.title = lang === 'ar' ? 'مقارنةً بباقة Starter' : 'Compared with Starter'
    header.append(comparison)
  }
  const yearly = period === 'year' && plan.yearly_price_usd_cents
  const cost = element('p', 'price')
  const value = element('b', '', price(yearly ? plan.yearly_price_usd_cents / 12 : plan.price_usd_cents))
  value.dir = 'ltr'
  cost.append(value, element('span', '', msg(yearly ? 'monthlyAverage' : 'month')))
  if (yearly) {
    const saving = Math.round(100 * (1 - plan.yearly_price_usd_cents / (plan.price_usd_cents * 12)))
    const total = element('span', 'billed', price(plan.yearly_price_usd_cents) + ' ' + msg('billedYearly'))
    total.dir = lang === 'ar' ? 'rtl' : 'ltr'
    cost.append(total)
    header.append(element('span', 'offer', lang === 'ar' ? 'وفّر ' + localNumber(saving) + '٪' : 'Save ' + saving + '%'))
  }
  const credits = element('p', 'allotment')
  credits.append(element('strong', '', localNumber(plan.credits)), document.createTextNode(' ' + msg(yearly ? 'perMonth' : 'perCycle')))
  const available = plan.checkout_available && (period === 'month' || yearly)
  if (period === 'year' && !yearly) cost.replaceChildren(msg('yearlyUnavailable'))
  const action = element('button', plan.id === 'plus' ? 'button primary' : 'button secondary', msg(available ? 'review' : 'coming'))
  action.type = 'button'
  action.disabled = !available || checkoutBusy
  action.addEventListener('click', () => openReview(plan))
  card.append(header, cost, element('p', 'plan-desc', planDescriptions[plan.id] ? choose(planDescriptions[plan.id]) : plan.name), credits, action)
  return card
}

function render() {
  const baseline = plans.find((plan) => plan.id === 'starter')
  const yearlyReady = plans.some((plan) => plan.yearly_price_usd_cents)
  periodSwitch.hidden = !yearlyReady
  if (plans.length && !yearlyReady) period = 'month'
  for (const option of periodSwitch.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option.dataset.period === period))
  catalog.replaceChildren(...plans.map((plan) => makeCard(plan, baseline)))
  announce(statusKey)
}

function localPage(page) {
  return languageUrl(new URL(page, location.href), lang)
}

function translate() {
  lang = document.documentElement.lang
  document.getElementById('welcome-offer').hidden = !!account
  const navAccount = document.querySelector('.nav-account')
  if (navAccount) {
    navAccount.href = localPage(account ? './account.html' : './sign-in.html').href
    navAccount.textContent = msg(account ? 'myAccount' : 'navAccount')
    if (account) {
      navAccount.title = account.email
      navAccount.dataset.session = 'true'
    } else {
      navAccount.removeAttribute('title')
      delete navAccount.dataset.session
    }
  }
  render()
  if (dialog.open) openReview(reviewedPlan)
}

function openReview(plan) {
  reviewedPlan = plan
  document.getElementById('review-title').textContent = plan.name
  const yearly = period === 'year' && plan.yearly_price_usd_cents
  document.getElementById('review-price').textContent = price(yearly ? plan.yearly_price_usd_cents : plan.price_usd_cents)
  document.querySelector('[data-text="reviewBilling"]').textContent = msg(yearly ? 'reviewBillingYear' : 'reviewBilling')
  document.querySelector('[data-text="reviewCredits"]').textContent = msg(yearly ? 'reviewCreditsYear' : 'reviewCredits')
  document.querySelector('[data-text="reviewNote"]').textContent = msg(yearly ? 'reviewNoteYear' : 'reviewNote')
  document.getElementById('review-credits').textContent = localNumber(plan.credits) + ' ' + msg('creditUnit')
  pay.textContent = msg(account ? 'subscribe' : 'signInContinue')
  const email = document.getElementById('review-email')
  email.hidden = !account
  email.querySelector('bdi').textContent = account?.email ?? ''
  reviewStatus.hidden = true
  if (!dialog.open) dialog.showModal()
}

pay.addEventListener('click', () => {
  if (!reviewedPlan || checkoutBusy) return
  if (account) void checkout(reviewedPlan.id)
  else {
    const signIn = localPage('./sign-in.html')
    signIn.searchParams.set('plan', reviewedPlan.id)
    signIn.searchParams.set('period', period)
    location.assign(signIn.href)
  }
})

async function loadCatalog() {
  catalog.setAttribute('aria-busy', 'true')
  announce('loading')
  try {
    plans = await fetchPlans()
    statusKey = plans.some((plan) => plan.checkout_available) ? '' : 'prelaunch'
  } catch {
    plans = []
    statusKey = 'unavailable'
  } finally {
    catalog.setAttribute('aria-busy', 'false')
    render()
  }
  if (bridgeStatus && plans.length) announce(bridgeStatus)
  if (selectedPlan) reviewSelection()
}

function reviewSelection() {
  const plan = plans.find(item => item.id === selectedPlan && item.checkout_available)
  if (!plan) return
  if (requestedYear && !plan.yearly_price_usd_cents) return announce('yearlyUnavailable')
  if (bridgeStatus !== 'bridgeFailed') openReview(plan)
}

async function checkout(plan) {
  const billingPeriod = period
  checkoutBusy = true
  pay.disabled = true
  dialog.querySelector('form button').disabled = true
  reviewStatus.hidden = false
  reviewStatus.textContent = msg('checkoutPending')
  try {
    const saved = await restoreSession(localStorage)
    if (!saved) throw new Error('checkout_expired')
    if (saved.email !== account.email || saved.id !== account.id) {
      account = saved
      translate()
      reviewStatus.hidden = false
      reviewStatus.textContent = msg('changedAccount')
      return
    }
    account = saved
    const paymentTicket = await createCheckoutTicket(saved.access_token, plan)
    if (!paymentTicket) {
      clearSessionIfUnchanged(localStorage, saved)
      throw new Error('checkout_expired')
    }
    const response = await fetch(SUPABASE_URL + '/functions/v1/billing-checkout', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ plan, ticket: paymentTicket, period: billingPeriod }),
      signal: AbortSignal.timeout(8000)
    })
    if (response.status === 410) throw new Error('checkout_expired')
    if (!response.ok) throw new Error(response.status === 503 ? 'checkout_unavailable' : 'checkout')
    const url = new URL((await response.json()).url)
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+[.]gumroad[.]com$/.test(url.hostname) ||
        url.port || url.username || url.password || !/^\/l\/[a-zA-Z0-9_-]+$/.test(url.pathname)) throw new Error('checkout')
    if (url.searchParams.get('recurrence') !== (billingPeriod === 'year' ? 'yearly' : 'monthly') ||
        url.searchParams.get('email')?.toLowerCase() !== saved.email.toLowerCase()) throw new Error('checkout')
    reviewStatus.hidden = true
    dialog.close()
    location.assign(url.href)
  } catch (error) {
    if (error instanceof Error && error.message === 'checkout_expired') {
      account = null
      pay.textContent = msg('signInContinue')
      translate()
      reviewStatus.hidden = false
    }
    reviewStatus.textContent = msg(
      error instanceof Error && error.message === 'checkout_unavailable'
        ? 'checkoutUnavailable'
        : error instanceof Error && error.message === 'checkout_expired'
          ? 'checkoutExpired'
          : 'checkoutFailed'
    )
  } finally {
    checkoutBusy = false
    pay.disabled = false
    dialog.querySelector('form button').disabled = false
  }
}

async function connectBridge(rawTicket) {
  const exchange = await fetch(SUPABASE_URL + '/functions/v1/account-bridge', {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'exchange', ticket: rawTicket }),
    signal: AbortSignal.timeout(10000)
  })
  if (!exchange.ok) throw new Error('bridge_exchange')
  const exchanged = await exchange.json()
  if (typeof exchanged?.token_hash !== 'string' || typeof exchanged?.email !== 'string') throw new Error('bridge_exchange')
  const verify = await fetch(SUPABASE_URL + '/auth/v1/verify', {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash: exchanged.token_hash }),
    signal: AbortSignal.timeout(10000)
  })
  if (!verify.ok) throw new Error('bridge_verify')
  const saved = sessionFromToken(await verify.json())
  if (!saved) throw new Error('bridge_verify')
  storeBrowserSession(localStorage, saved)
  account = saved
}

retry.addEventListener('click', () => { void loadCatalog() })
periodSwitch.addEventListener('click', (event) => {
  const option = event.target instanceof Element ? event.target.closest('button[data-period]') : null
  if (!option || option.dataset.period === period) return
  period = option.dataset.period === 'year' ? 'year' : 'month'
  render()
})
siteLanguage(copy, translate)
async function start() {
  if (bridgeTicket) {
    try {
      await connectBridge(bridgeTicket)
      bridgeStatus = 'bridgeReady'
    } catch {
      account = null
      bridgeStatus = 'bridgeFailed'
    }
  } else {
    account = (await restoreSession(localStorage)) ?? readBrowserSession(localStorage)
  }
  translate()
  await loadCatalog()
}
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
void start()
