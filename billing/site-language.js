import { readBrowserSession } from './auth-flow.js?v=1'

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
  let lang = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ar'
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
      const to = new URL(node.href)
      if (lang === 'en') to.searchParams.set('lang', 'en')
      else to.searchParams.delete('lang')
      node.href = to.href
    })
    const account = document.querySelector('.nav-account')
    if (account && readBrowserSession(localStorage)) {
      const to = new URL('./account.html', location.href)
      if (lang === 'en') to.searchParams.set('lang', 'en')
      account.href = to.href
      account.textContent = text('myAccount')
      account.title = text('myAccount')
      account.dataset.session = 'true'
    }
    for (const section of legal) section.hidden = section.lang !== lang
    const canonical = document.querySelector('link[rel="canonical"]')
    if (canonical) {
      const url = new URL(canonical.href)
      if (lang === 'en') url.searchParams.set('lang', lang)
      else url.searchParams.delete('lang')
      canonical.href = url.href
    }
    onChange?.(text)
  }
  button.addEventListener('click', () => {
    lang = lang === 'ar' ? 'en' : 'ar'
    const url = new URL(location.href)
    if (lang === 'en') url.searchParams.set('lang', 'en')
    else url.searchParams.delete('lang')
    history.replaceState(null, '', url)
    render()
  })
  render()
  return text
}

if (document.querySelector('main > section[lang]')) siteLanguage({})
