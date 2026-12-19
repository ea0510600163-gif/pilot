const $ = (sel, root = document) => root.querySelector(sel)
const CONTROL_LABELS = {
  pause: { ar: 'إيقاف مؤقت', en: 'Pause' },
  attack: { ar: 'ضربة', en: 'Attack' },
  jump: { ar: 'قفز', en: 'Jump' }
}

export function createUI({ lang = document.documentElement.lang || 'en', strings = {} } = {}) {
  const t = (key) => strings[key]?.[lang] ?? strings[key]?.en ?? key
  const loading = $('[data-ui=loading]')
  const bar = $('[data-ui=progress]')
  const percent = $('[data-ui=percent]')
  const errorBox = $('[data-ui=error]')
  const menu = $('[data-ui=menu]')
  const hud = $('[data-ui=hud]')
  const toastBox = $('[data-ui=toast]')
  const touch = $('[data-ui=touch]')
  const title = t('title')
  document.title = title
  const loadingTitle = loading?.querySelector('.ui-title')
  if (loadingTitle) loadingTitle.textContent = title
  $('#game')?.setAttribute('aria-label', title)
  for (const [action, labels] of Object.entries(CONTROL_LABELS)) {
    $(`[data-ui=${action}], [data-action=${action}]`)?.setAttribute('aria-label', labels[lang] ?? labels.en)
  }
  let toastTimer = 0

  const show = (el, on) => el && el.toggleAttribute('hidden', !on)
  const isTouch = matchMedia('(pointer: coarse)').matches
  show(touch, false)

  function panel({ title, body = '', actions }) {
    menu.innerHTML = ''
    const card = document.createElement('div')
    card.className = 'ui-card'
    const h = document.createElement('h1')
    h.textContent = title
    card.append(h)
    if (body) {
      const p = document.createElement('p')
      p.textContent = body
      card.append(p)
    }
    const row = document.createElement('div')
    row.className = 'ui-actions'
    for (const a of actions) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = a.primary ? 'ui-btn ui-btn-primary' : 'ui-btn'
      b.textContent = a.label
      b.addEventListener('click', a.onClick)
      row.append(b)
    }
    card.append(row)
    menu.append(card)
    show(menu, true)
    row.querySelector('button')?.focus()
  }

  return {
    t,
    progress(value) {
      const p = Math.round(Math.min(1, Math.max(0, value)) * 100)
      if (bar) bar.style.width = `${p}%`
      if (percent) percent.textContent = `${p}%`
    },
    error(message, onRetry) {
      if (!errorBox) return
      errorBox.textContent = message
      if (onRetry) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'ui-btn'
        b.textContent = t('retry')
        b.addEventListener('click', onRetry)
        errorBox.append(document.createElement('br'), b)
      }
      show(errorBox, true)
    },
    loaded() {
      show(loading, false)
    },
    menu(opts) {
      show(hud, false)
      show(touch, false)
      panel(opts)
    },
    play() {
      show(menu, false)
      show(hud, true)
      show(touch, isTouch)
    },
    set(key, value) {
      const el = $(`[data-hud=${key}]`)
      if (el) el.textContent = String(value)
    },
    meter(key, ratio) {
      const el = $(`[data-meter=${key}]`)
      if (el) el.style.setProperty('--fill', `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`)
    },
    toast(text, ms = 1800) {
      if (!toastBox) return
      toastBox.textContent = text
      show(toastBox, true)
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => show(toastBox, false), ms)
    }
  }
}
