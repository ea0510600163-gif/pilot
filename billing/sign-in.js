import { AUTH_ENABLED, SUPABASE_URL, PUBLISHABLE_KEY, createCheckoutTicket } from './config.js?v=4'
import './effects.js?v=2'
import { siteLanguage } from './site-language.js?v=4'
import {
  authFetch, bearerFetch, clearSessionIfUnchanged, isEmail, parseAuthCallback, readBrowserSession,
  restoreSession, sessionFromToken, storeBrowserSession, validPort, withoutCallbackParams
} from './auth-flow.js?v=1'

const copy = {
  title: ['تسجيل الدخول — Pilot', 'Sign in — Pilot'],
  nav: ['التنقل الرئيسي', 'Main navigation'],
  home: ['الرئيسية', 'Home'],
  plans: ['الباقات', 'Plans'],
  download: ['التحميل', 'Download'],
  titleMain: ['أهلًا بك في Pilot', 'Welcome to Pilot'],
  intro: ['سجّل دخولك مرة واحدة لمتابعة رصيدك واشتراكاتك — في المتصفح وداخل التطبيق.', 'Sign in once to manage your credits and subscriptions — in the browser and inside the app.'],
  privacy: ['بلا كلمات مرور ولا رموز سرية: يصلك رابط دخول مؤقت إلى بريدك فقط، ولا نطلب أي بيانات أخرى.', 'No passwords, no codes to remember — only a temporary sign-in link goes to your inbox.'],
  google: ['المتابعة مع Google', 'Continue with Google'],
  github: ['المتابعة مع GitHub', 'Continue with GitHub'],
  email: ['البريد الإلكتروني', 'Email address'],
  emailButton: ['أرسل رابط الدخول بريديًا', 'Email me a sign-in link'],
  resend: ['إعادة الإرسال خلال {s} ث', 'Resend in {s}s'],
  remembered: ['سنرسل الرابط إلى بريدك المحفوظ على هذا الجهاز.', 'We will send the link to your remembered email on this device.'],
  welcome: ['رصيدك واشتراكاتك بانتظارك — سجّل الدخول وستجد كل شيء كما تركته.', 'Your credits and subscriptions are waiting — sign in and pick up right where you left off.'],
  loading: ['جارٍ التحقق من طرق الدخول…', 'Checking sign-in methods…'],
  unavailable: ['التسجيل قيد التجهيز مؤقتًا. يمكنك تصفح الموقع والباقات بحرية.', 'Sign-in is being set up right now. You can browse the site and plans freely.'],
  initial: ['لإنشاء حساب أو الدخول، افتح رابط البريد في المتصفح نفسه الذي بدأت منه. لم تجده؟ تحقّق من مجلد الرسائل غير المرغوب فيها.', 'To create an account or sign in, open the email link in this same browser. Can’t find it? Check your spam folder.'],
  social: ['اختر طريقة الدخول المتاحة.', 'Choose an available sign-in method.'],
  sending: ['جارٍ إرسال الرابط…', 'Sending your link…'],
  sent: ['أرسلنا رابط الدخول. افتحه في هذا المتصفح خلال دقائق — وإن لم تجده فتحقّق من مجلد الرسائل غير المرغوب فيها.', 'Your sign-in link is on its way. Open it in this browser within minutes — check your spam folder if it is not there.'],
  rateLimited: ['أرسلنا روابط حديثًا. انتظر دقيقة تقريبًا ثم حاول مجددًا، أو تحقّق من بريدك.', 'We sent links just now. Wait about a minute and try again, or check your inbox.'],
  invalidEmail: ['تحقّق من كتابة البريد الإلكتروني ثم أعد المحاولة.', 'Check that your email address is written correctly and try again.'],
  failed: ['تعذّر إكمال تسجيل الدخول. ابدأ من جديد من هذه الصفحة — خيارات الدخول ما زالت متاحة.', 'Sign-in could not be completed. Start again from this page — your sign-in options are still here.'],
  sameBrowser: ['افتح رابط البريد في المتصفح نفسه الذي بدأت منه الدخول. إن فتحته على جهاز آخر، فابدأ من جديد من هذه الصفحة.', 'Open the email link in the same browser you started from. If you opened it on another device, start again from this page.'],
  exchange: ['جارٍ تأكيد تسجيل الدخول…', 'Confirming sign-in…'],
  desktopReady: ['تم التحقق من بريدك. افتح Pilot الآن لإكمال الربط.', 'Email verified. Open Pilot now to finish connecting.'],
  signedIn: ['تم تسجيل الدخول بنجاح. أهلًا بك في Pilot!', 'Signed in successfully. Welcome to Pilot!'],
  alreadySignedIn: ['أنت مسجّل الدخول. افتح Pilot على جهازك أو حمّل المثبّت.', 'You’re signed in. Open Pilot or download the installer.'],
  welcomeGranted: ['أهلاً بك في Pilot! حصلت على 20 كريديت مجاناً للبدء — موجودة الآن في حسابك داخل التطبيق.', 'Welcome to Pilot! You received 20 free credits to get started — they are in your account in the app now.'],
  myAccount: ['حسابي', 'My account'],
  openWeb: ['حمّل Pilot الآن', 'Download Pilot now'],
  open: ['فتح Pilot', 'Open Pilot'],
  continue: ['تابع مراجعة الباقة', 'Continue to plan review'],
  opening: ['جارٍ فتح صفحة الدفع بأمان…', 'Opening secure checkout…'],
  planError: ['تعذّر فتح هذه الباقة الآن. يمكنك الرجوع إلى الباقات والمحاولة بعد قليل.', 'We could not open this plan right now. Head back to plans and try again shortly.']
}

const storeKey = 'nt.desktop-or-browser-pkce'
const verifierPattern = /^[A-Za-z0-9_-]{43}$/
const desktopStatePattern = /^[A-Za-z0-9_-]{24,128}$/
const flowAge = 20 * 60 * 1000
const callback = parseAuthCallback(location.href)
const address = new URL(withoutCallbackParams(location.href))
if (callback.present && getFlow()?.lang === 'en') address.searchParams.set('lang', 'en')
history.replaceState(null, '', address.href)
const fragment = new URLSearchParams(address.hash.slice(1))
const challenge = fragment.get('challenge')
const state = fragment.get('state')
const desktop = /^[A-Za-z0-9_-]{43}$/.test(challenge ?? '') && desktopStatePattern.test(state ?? '') ? { challenge, state } : null
const loopback = desktop && validPort(fragment.get('port')) ? fragment.get('port') : null
const launch = !desktop && fragment.get('desktop') === '1' && desktopStatePattern.test(state ?? '') && validPort(fragment.get('port')) ? { state, port: fragment.get('port') } : null
const planQuery = address.searchParams.get('plan') ?? (callback.present ? getFlow()?.plan : null)
const wantedPlan = /^(starter|plus|pro)$/.test(planQuery ?? '') ? planQuery : null

const status = document.getElementById('auth-status')
delete status.dataset.text
const emailForm = document.getElementById('email-form')
const email = document.getElementById('email')
const rememberedEmail = fragment.get('email') ?? ''
if (isEmail(rememberedEmail)) email.value = rememberedEmail
const submitEmail = document.getElementById('email-submit')
const google = document.getElementById('google')
const github = document.getElementById('github')
const options = document.getElementById('auth-options')
const actions = document.getElementById('auth-actions')
const openStudio = document.getElementById('open-studio')
const openWeb = document.getElementById('open-web')
const openAccount = document.getElementById('open-account')
const continuePlan = document.getElementById('continue-plan')
const rememberedHint = document.getElementById('remembered-hint')
const navAccount = document.querySelector('.nav-account')
let statusKey = 'loading'
let providers
let session
let pendingPlan
let resendAt = 0

const label = siteLanguage(copy, (t) => {
  status.textContent = t(statusKey)
  if (rememberedHint && !rememberedHint.hidden) rememberedHint.textContent = t('remembered')
  updateSubmit()
})
function announce(key) {
  statusKey = key
  status.dataset.state = key
  status.textContent = label(key)
}

function updateSubmit() {
  if (!providers) return
  const left = Math.ceil((resendAt - Date.now()) / 1000)
  submitEmail.disabled = !providers.email || left > 0
  submitEmail.textContent = left > 0 ? label('resend').replace('{s}', String(left)) : label('emailButton')
}
setInterval(() => {
  if (resendAt && Date.now() >= resendAt) {
    resendAt = 0
    updateSubmit()
  } else if (resendAt) {
    updateSubmit()
  }
}, 1000)

if (email.value && rememberedHint) {
  rememberedHint.hidden = false
  rememberedHint.textContent = label('remembered')
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function getFlow() {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey))
    return saved && Number.isFinite(saved.expires) && saved.expires > Date.now() ? saved : null
  } catch {
    return null
  }
}

async function prepareFlow() {
  const lang = document.documentElement.lang
  const pending = { expires: Date.now() + flowAge, plan: wantedPlan, lang }
  if (desktop) {
    pending.desktopState = desktop.state
    pending.challenge = desktop.challenge
    if (loopback) pending.loopback = loopback
  } else {
    pending.verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
    pending.challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier))))
  }
  if (launch) {
    pending.launchState = launch.state
    pending.launchPort = launch.port
  }
  localStorage.setItem(storeKey, JSON.stringify(pending))
  return pending.challenge
}

function returnURL() {
  return new URL('./sign-in.html', address.href).toString()
}

async function oauth(provider) {
  if (!providers?.[provider]) return
  try {
    const url = new URL(SUPABASE_URL + '/auth/v1/authorize')
    url.search = new URLSearchParams({
      provider,
      redirect_to: returnURL(),
      code_challenge: await prepareFlow(),
      code_challenge_method: 's256'
    })
    location.assign(url.href)
  } catch {
    announce('failed')
  }
}

google.addEventListener('click', () => { void oauth('google') })
github.addEventListener('click', () => { void oauth('github') })
emailForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!providers?.email || submitEmail.disabled) return
  const value = email.value.trim()
  if (!isEmail(value)) {
    announce('invalidEmail')
    email.focus()
    return
  }
  submitEmail.disabled = true
  announce('sending')
  try {
    const response = await authFetch('otp?' + new URLSearchParams({ redirect_to: returnURL() }), {
      method: 'POST',
      body: JSON.stringify({
        email: value,
        create_user: true,
        code_challenge: await prepareFlow(),
        code_challenge_method: 's256'
      })
    })
    if (response.ok) {
      resendAt = Date.now() + 45000
      announce('sent')
    } else {
      announce(response.status === 429 ? 'rateLimited' : 'failed')
    }
  } catch {
    announce('failed')
  } finally {
    updateSubmit()
  }
})

async function claimWelcome(token) {
  try {
    let device = localStorage.getItem('nt.browser-device')
    if (!/^[a-f0-9]{64}$/.test(device ?? '')) {
      device = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
      localStorage.setItem('nt.browser-device', device)
    }
    const response = await bearerFetch('/rest/v1/rpc/claim_welcome_credits', token, {
      method: 'POST',
      body: JSON.stringify({ p_device_key: device })
    })
    if (!response.ok) return false
    const grant = await response.json()
    return grant?.status === 'granted'
  } catch {
    return false
  }
}

async function exchangeCode(pending) {
  if (!verifierPattern.test(pending.verifier ?? '')) throw new Error('missing_verifier')
  const response = await authFetch('token?grant_type=pkce', {
    method: 'POST',
    body: JSON.stringify({ auth_code: callback.code, code_verifier: pending.verifier })
  })
  localStorage.removeItem(storeKey)
  if (!response.ok) throw new Error('session_exchange')
  return sessionFromToken(await response.json())
}

async function verifyTokenHash() {
  const response = await authFetch('verify', {
    method: 'POST',
    body: JSON.stringify({ type: callback.type ?? 'magiclink', token_hash: callback.tokenHash })
  })
  localStorage.removeItem(storeKey)
  if (!response.ok) throw new Error('session_verify')
  return sessionFromToken(await response.json())
}

async function readImplicitSession() {
  const userResponse = await authFetch('user', { headers: { apikey: PUBLISHABLE_KEY, authorization: 'Bearer ' + callback.accessToken } })
  localStorage.removeItem(storeKey)
  if (!userResponse.ok) throw new Error('session_user')
  const user = await userResponse.json()
  return sessionFromToken({
    access_token: callback.accessToken,
    refresh_token: callback.refreshToken,
    expires_at: callback.expiresAt ?? Math.floor(Date.now() / 1000) + callback.expiresIn,
    user
  })
}

function showSessionActions() {
  options.hidden = true
  actions.hidden = false
  openWeb.hidden = false
  openAccount.hidden = false
  if (navAccount) {
    navAccount.textContent = label('myAccount')
    navAccount.dataset.session = 'true'
  }
  continuePlan.hidden = !pendingPlan
}

async function completeBrowserSession(saved, pending) {
  if (!saved) throw new Error('missing_session')
  session = saved.access_token
  storeBrowserSession(localStorage, saved)
  if (pending?.launchState && pending.launchPort && await handToDesktop(session, pending.launchState, pending.launchPort)) return
  pendingPlan = wantedPlan ?? (/^(starter|plus|pro)$/.test(pending?.plan ?? '') ? pending.plan : null)
  showSessionActions()
  announce((await claimWelcome(session)) ? 'welcomeGranted' : 'signedIn')
}

async function finishSignIn() {
  const pending = getFlow()
  options.hidden = true
  if (callback.error) {
    localStorage.removeItem(storeKey)
    announce('failed')
    return
  }
  if (callback.code) {
    if (!pending) {
      announce('sameBrowser')
      return
    }
    if (desktopStatePattern.test(pending.desktopState ?? '')) {
      const params = new URLSearchParams({ code: callback.code, state: pending.desktopState })
      showDesktopLink(validPort(pending.loopback) ? 'http://127.0.0.1:' + pending.loopback + '/?' + params : 'nt-studio://account/sign-in?' + params)
      return
    }
    announce('exchange')
    await completeBrowserSession(await exchangeCode(pending), pending)
    return
  }
  if (callback.tokenHash) {
    announce('exchange')
    const saved = await verifyTokenHash()
    if (pending && desktopStatePattern.test(pending.desktopState ?? '') && saved) {
      if (await handToDesktop(saved.access_token, pending.desktopState, validPort(pending.loopback) ? pending.loopback : null)) return
    }
    await completeBrowserSession(saved, pending)
    return
  }
  if (callback.accessToken && callback.refreshToken) {
    announce('exchange')
    await completeBrowserSession(await readImplicitSession(), pending)
    return
  }
  announce('failed')
}

continuePlan.addEventListener('click', async () => {
  if (!session || !pendingPlan) return
  continuePlan.disabled = true
  announce('opening')
  try {
    const ticket = await createCheckoutTicket(session, pendingPlan)
    if (!ticket) {
      const saved = readBrowserSession(localStorage)
      if (saved?.access_token === session) clearSessionIfUnchanged(localStorage, saved)
      const next = new URL(location.href)
      next.searchParams.set('plan', pendingPlan)
      location.replace(next.href)
      return
    }
    const next = new URL('./plans.html', location.href)
    if (document.documentElement.lang === 'en') next.searchParams.set('lang', 'en')
    next.hash = new URLSearchParams({ plan: pendingPlan, ticket })
    session = undefined
    location.assign(next.href)
  } catch {
    announce('planError')
  } finally {
    continuePlan.disabled = false
  }
})

function showDesktopLink(target) {
  openStudio.href = target
  options.hidden = true
  actions.hidden = false
  announce('desktopReady')
  localStorage.removeItem(storeKey)
  if (target.startsWith('http://127.0.0.1:')) setTimeout(() => location.assign(target), 900)
}

async function handToDesktop(token, launchState, launchPort) {
  if (!validPort(launchPort)) return false
  try {
    const response = await bearerFetch('/rest/v1/rpc/create_account_bridge_ticket', token, { method: 'POST', body: '{}' })
    const ticket = await response.json().catch(() => null)
    if (!response.ok || !/^[a-f0-9]{64}$/.test(ticket ?? '')) return false
    showDesktopLink('http://127.0.0.1:' + launchPort + '/?' + new URLSearchParams({ ticket, state: launchState }))
    return true
  } catch {
    return false
  }
}

async function init() {
  if (!AUTH_ENABLED) {
    announce('unavailable')
    return
  }
  if (!desktop && !callback.present) {
    const restored = await restoreSession(localStorage)
    if (restored) {
      session = restored.access_token
      if (launch) {
        if (await handToDesktop(session, launch.state, launch.port)) return
      } else {
        options.hidden = true
        actions.hidden = false
        openWeb.hidden = false
        openAccount.hidden = false
        announce('alreadySignedIn')
        if (wantedPlan) {
          pendingPlan = wantedPlan
          continuePlan.hidden = false
          continuePlan.click()
        }
        return
      }
    }
  }
  if (callback.present) {
    try { await finishSignIn() } catch { announce('failed') }
    if (statusKey !== 'failed' && statusKey !== 'sameBrowser') return
    options.hidden = false
  }
  let settingsData
  for (let attempt = 0; attempt < 3 && !settingsData; attempt++) {
    try {
      const response = await authFetch('settings')
      if (!response.ok) throw new Error('providers')
      settingsData = await response.json()
    } catch {
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1200))
    }
  }
  if (!settingsData) {
    announce('unavailable')
    return
  }
  providers = settingsData.external
  google.hidden = google.disabled = !providers?.google
  github.hidden = github.disabled = !providers?.github
  google.parentElement.hidden = google.hidden && github.hidden
  emailForm.hidden = email.disabled = !providers?.email
  updateSubmit()
  if (statusKey !== 'failed' && statusKey !== 'sameBrowser') announce(providers?.email ? 'initial' : providers?.github || providers?.google ? 'social' : 'unavailable')
}
void init()
