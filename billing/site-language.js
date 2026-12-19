import { readBrowserSession } from './auth-flow.js?v=122'

const languageKey = 'pilot.lang'

export function languageUrl(url, lang) {
  if (lang === 'ar') url.searchParams.set('lang', 'ar')
  else url.searchParams.delete('lang')
  return url
}

function initialLanguage() {
  const requested = new URLSearchParams(location.search).get('lang')
  if (requested === 'ar' || requested === 'en') {
    localStorage.setItem(languageKey, requested)
    return requested
  }
  return localStorage.getItem(languageKey) === 'ar' ? 'ar' : 'en'
}

export function siteLanguage(labels, onChange) {
  const legal = document.querySelectorAll('main > section[lang]')
  const names = {
    privacy: ['الخصوصية', 'Privacy'],
    terms: ['الشروط', 'Terms'],
    myAccount: ['حسابي', 'My account']
  }
  if (legal.length) {
    Object.assign(labels, {
      home: ['الرئيسية', 'Home'], plans: ['الباقات', 'Plans'],
      download: ['التحميل', 'Download'], signIn: ['تسجيل الدخول', 'Sign in'],
      nav: ['التنقل الرئيسي', 'Main navigation'],
      title: Array.from(legal, section => section.firstElementChild.textContent)
    })
  }
  const button = document.getElementById('language')
  let lang = initialLanguage()
  const text = (key) => {
    const pair = labels[key] ?? names[key]
    return pair ? pair[lang === 'ar' ? 0 : 1] : key
  }
  function render() {
    document.documentElement.lang = lang
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
    if (labels.title) document.title = text('title')
    button.textContent = lang === 'ar' ? 'EN' : 'عربي'
    button.lang = lang === 'ar' ? 'en' : 'ar'
    button.setAttribute('aria-label', lang === 'ar' ? 'English' : 'العربية')
    document.querySelectorAll('[data-text]').forEach((node) => {
      if (labels[node.dataset.text] || names[node.dataset.text]) node.textContent = text(node.dataset.text)
    })
    document.querySelectorAll('[data-label]').forEach((node) => {
      if (labels[node.dataset.label]) node.setAttribute('aria-label', text(node.dataset.label))
    })
    document.querySelectorAll('[data-local-link]').forEach((node) => {
      node.href = languageUrl(new URL(node.href), lang).href
    })
    const account = document.querySelector('.nav-account')
    if (account && readBrowserSession(localStorage)) {
      account.href = languageUrl(new URL('./account.html', location.href), lang).href
      account.textContent = text('myAccount')
      account.title = text('myAccount')
      account.dataset.session = 'true'
    }
    for (const section of legal) section.hidden = section.lang !== lang
    const canonical = document.querySelector('link[rel="canonical"]')
    if (canonical) {
      canonical.href = languageUrl(new URL(canonical.href), lang).href
    }
    onChange?.(text)
  }
  button.addEventListener('click', () => {
    lang = lang === 'ar' ? 'en' : 'ar'
    localStorage.setItem(languageKey, lang)
    history.replaceState(null, '', languageUrl(new URL(location.href), lang))
    render()
  })
  render()
  return text
}

if (document.querySelector('main > section[lang]')) siteLanguage({})
