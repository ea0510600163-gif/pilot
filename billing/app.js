import { SUPABASE_URL, PUBLISHABLE_KEY, createCheckoutTicket } from './config.js?v=4'
import { clearSessionIfUnchanged, readBrowserSession, restoreSession, sessionFromToken, storeBrowserSession } from './auth-flow.js?v=1'
import './effects.js?v=2'

import { languageUrl, siteLanguage } from './site-language.js?v=5'

const copy = {
  title: ['باقات Pilot', 'Pilot plans'],
  madar: ['Pilot', 'Pilot'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  navHome: ['الرئيسية', 'Home'],
  navAccount: ['تسجيل الدخول', 'Sign in'],
  myAccount: ['حسابي', 'My account'],
  navPlans: ['الباقات', 'Plans'],
  navHelp: ['الأسئلة الشائعة', 'FAQ'],
  navDownload: ['التحميل', 'Download'],
  headline: ['رصيد Pilot… بقدر ما تبني', 'Pilot credits — sized to what you build'],
  intro: ['كل باقة تشمل Pilot Lite وPilot وPilot Pro وإضافة مزوّدك الخاص. اختر رصيدك الشهري.', 'All plans include Pilot Lite, Pilot and Pilot Pro plus support for your own provider. Choose your monthly credits.'],
  compare: ['قارن الباقات', 'Compare plans'],
  wallet: ['رصيد باقة Plus', 'Plus credit allotment'],
  creditUnit: ['كريدت', 'credits'],
  walletNote: ['يُضاف مع كل دفعة شهرية مؤكدة', 'Added with each confirmed monthly payment'],
  plansTitle: ['اختر رصيدك الشهري', 'Choose your monthly credits'],
  plansIntro: ['أسعار بالدولار الأمريكي، وإجمالي نهائي واضح في صفحة Gumroad قبل أي تأكيد.', 'Prices in USD, with the final total shown clearly in Gumroad before you confirm anything.'],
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
  trust2: ['تجديد شهري — أوقفه متى شئت من إيصالك', 'Monthly renewal — cancel anytime from your receipt'],
  trust3: ['يُضاف الرصيد بعد تأكيد الدفعة', 'Credits added after payment confirmation'],
  trust4: ['الضرائب تظهر قبل تأكيد الدفع', 'Taxes shown before you pay'],
  q1: ['أين أرى رصيدي؟', 'Where can I see my balance?'],
  a1: ['من قسم الاشتراك داخل Pilot: الرصيد المتاح والمحجوز واستهلاكك الأخير في مكان واحد.', 'From the Subscription section in Pilot: available and reserved balance plus recent usage, in one place.'],
  q2: ['ما الذي يستهلك الكريدت بالضبط؟', 'What exactly uses credits?'],
  a2: ['طلبات نموذج Pilot المدمج فقط. يُخصم كل رد بتكلفته الفعلية بدقة جزء من الكريدت — بلا تقريب لأعلى ولا رسوم خفية. مفاتيح المزوّدين الخاصة بك تبقى على حساباتهم ولا تمس رصيدك.', 'Only requests to the built-in Pilot model. Each reply is charged its actual cost, to a fraction of a credit — no rounding up and no hidden fees. Your own provider keys bill through their accounts and never touch your credits.'],
  q3: ['كيف أوقف التجديد؟', 'How do I stop renewal?'],
  a3: ['من رابط إدارة الاشتراك الموجود في إيصال Gumroad: السعر وموعد التجديد ظاهران دائمًا قبل الدفع، وبدون أي التزام بعد الإلغاء.', 'From the manage-subscription link in your Gumroad receipt: price and renewal date are always shown before payment, with no commitment after you cancel.'],
  q4: ['دفعت ولم يظهر الرصيد، ماذا أفعل؟', 'I paid but credits are missing — what now?'],
  a4: ['أولًا تأكد أنك سجّلت الدخول بنفس بريد الشراء. ثم احتفظ بإيصال Gumroad وتواصل مع دعم البائع من صفحة المتجر عند الحاجة.', 'First make sure you are signed in with the same email used at checkout. Keep your Gumroad receipt and contact seller support from the store page if you still need help.'],
  store: ['متجر Gumroad', 'Gumroad store'],
  bridgeReady: ['تم التعرف على حسابك من التطبيق ✓', 'Signed in from the app ✓'],
  bridgeFailed: ['انتهت صلاحية رابط الدخول من التطبيق. سجّل الدخول من جديد للمتابعة.', 'This app link expired. Sign in again to continue.'],
}

const descriptions = {
  starter: ['للمهام الخفيفة والتجربة المنتظمة.', 'For light tasks and regular trying out.'],
  plus: ['للعمل اليومي على مشروع أو اثنين.', 'For everyday work on a project or two.'],
  pro: ['للمشاريع الكبيرة والجلسات الطويلة.', 'For big projects and long sessions.']
}

const hash = new URLSearchParams(location.hash.slice(1))
const selectedPlan = hash.get('plan')
const bridgeTicket = hash.get('bridge')
let autoCheckout = hash.get('resume') === '1'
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
let period = 'month'
const periodSwitch = document.getElementById('period')
const dialog = document.getElementById('review')
dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close() })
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
  const value = element('b', '', price(yearly ? Math.floor(plan.yearly_price_usd_cents / 12) : plan.price_usd_cents))
  value.dir = 'ltr'
  cost.append(value, element('span', '', msg('month')))
  if (yearly) {
    const saving = Math.round(100 * (1 - plan.yearly_price_usd_cents / (plan.price_usd_cents * 12)))
    const total = element('span', 'billed', price(plan.yearly_price_usd_cents) + ' ' + msg('billedYearly'))
    total.dir = lang === 'ar' ? 'rtl' : 'ltr'
    cost.append(total)
    header.append(element('span', 'offer', lang === 'ar' ? 'وفّر ' + localNumber(saving) + '٪' : 'Save ' + saving + '%'))
  }
  const credits = element('p', 'allotment')
  credits.append(element('strong', '', localNumber(plan.credits)), document.createTextNode(' ' + msg(yearly ? 'perMonth' : 'perCycle')))
  const action = element('button', plan.id === 'plus' ? 'button primary' : 'button secondary', msg(plan.checkout_available ? 'review' : 'coming'))
  action.type = 'button'
  action.disabled = !plan.checkout_available || checkoutBusy
  action.addEventListener('click', () => openReview(plan))
  card.append(header, cost, element('p', 'plan-desc', descriptions[plan.id] ? choose(descriptions[plan.id]) : plan.name), credits, action)
  return card
}

function render() {
  const baseline = plans.find((plan) => plan.id === 'starter')
  const plus = plans.find((plan) => plan.id === 'plus')
  document.getElementById('preview-wallet').hidden = !plus
  document.getElementById('preview-credits').textContent = plus ? localNumber(plus.credits) : ''
  const yearlyReady = plans.some((plan) => plan.yearly_price_usd_cents)
  periodSwitch.hidden = !yearlyReady
  if (!yearlyReady) period = 'month'
  for (const option of periodSwitch.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option.dataset.period === period))
  catalog.replaceChildren(...plans.map((plan) => makeCard(plan, baseline)))
  announce(statusKey)
}

function localPage(page) {
  return languageUrl(new URL(page, location.href), lang)
}

function translate() {
  lang = document.documentElement.lang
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
  reviewStatus.hidden = true
  dialog.showModal()
}

pay.addEventListener('click', () => {
  if (!reviewedPlan || checkoutBusy) return
  if (account) void checkout(reviewedPlan.id)
  else {
    const signIn = localPage('./sign-in.html')
    signIn.searchParams.set('plan', reviewedPlan.id)
    location.assign(signIn.href)
  }
})

async function loadCatalog() {
  catalog.setAttribute('aria-busy', 'true')
  announce('loading')
  try {
    const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_billing_catalog', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(8000)
    })
    if (!response.ok) throw new Error('catalog')
    const data = await response.json()
    if (!Array.isArray(data)) throw new Error('catalog')
    plans = data.filter((plan) => plan && plan.interval === 'month' && typeof plan.id === 'string' &&
      typeof plan.name === 'string' && Number.isSafeInteger(plan.price_usd_cents) && plan.price_usd_cents > 0 &&
      Number.isSafeInteger(plan.credits) && plan.credits > 0)
    if (!plans.length) throw new Error('catalog')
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
  openReview(plan)
  if (account && autoCheckout) void checkout(plan.id)
  autoCheckout = false
}

async function checkout(plan) {
  checkoutBusy = true
  pay.disabled = true
  reviewStatus.hidden = false
  reviewStatus.textContent = msg('checkoutPending')
  try {
    const saved = (await restoreSession(localStorage)) ?? readBrowserSession(localStorage)
    if (!saved) throw new Error('checkout_expired')
    account = saved
    const paymentTicket = await createCheckoutTicket(saved.access_token, plan)
    if (!paymentTicket) {
      clearSessionIfUnchanged(localStorage, saved)
      throw new Error('checkout_expired')
    }
    const response = await fetch(SUPABASE_URL + '/functions/v1/billing-checkout', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ plan, ticket: paymentTicket, period: reviewedPlan?.yearly_price_usd_cents ? period : 'month' }),
      signal: AbortSignal.timeout(8000)
    })
    if (response.status === 410) throw new Error('checkout_expired')
    if (!response.ok) throw new Error(response.status === 503 ? 'checkout_unavailable' : 'checkout')
    const url = new URL((await response.json()).url)
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+[.]gumroad[.]com$/.test(url.hostname) ||
        url.port || url.username || url.password || !/^\/l\/[a-zA-Z0-9_-]+$/.test(url.pathname)) throw new Error('checkout')
    location.assign(url.href)
  } catch (error) {
    if (error instanceof Error && error.message === 'checkout_expired') {
      account = null
      pay.textContent = msg('signInContinue')
      translate()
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
      autoCheckout = true
      bridgeStatus = 'bridgeReady'
    } catch {
      autoCheckout = false
      bridgeStatus = 'bridgeFailed'
    }
  } else {
    account = (await restoreSession(localStorage)) ?? readBrowserSession(localStorage)
  }
  translate()
  await loadCatalog()
}
void start()
