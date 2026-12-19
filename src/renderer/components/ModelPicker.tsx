import { Check, ChevronDown, Sparkles } from 'lucide-react'

const PROVIDER_AVATAR_COLORS = [
  'var(--color-sky)',
  'var(--color-jade)',
  'var(--color-brass-hi)',
  'var(--color-coral)',
  'var(--color-faint)'
]

function providerAvatarColor(name: string): string {
  let sum = 0
  for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i)
  return PROVIDER_AVATAR_COLORS[sum % PROVIDER_AVATAR_COLORS.length]
}

const PILOT_TIERS: Record<string, { name: string; ar: string; en: string; paid: boolean }> = {
  "pilot-lite": { name: "Pilot Lite", ar: "مهام بسيطة", en: "Simple tasks", paid: false },
  pilot: { name: "Pilot", ar: "معظم المهام", en: "Most tasks", paid: true },
  "pilot-pro": { name: "Pilot Pro", ar: "مهام معقدة", en: "Complex tasks", paid: true }
}

function modelName(id: string): string {
  return PILOT_TIERS[id]?.name ?? id
}

function providerInitial(name: string): string {
  const ch = name.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useStore } from '@/lib/store'
import { useLang } from '@/lib/i18n'

export default function ModelPicker({ dropUp = false }: { dropUp?: boolean }) {
  const { lang } = useLang()
  const providers = useStore((s) => s.providers)
  const settings = useStore((s) => s.settings)
  const setSettings = useStore((s) => s.setSettings)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [act, setAct] = useState(-1)
  const ref = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const cur = settings?.defaultModel
  const curProvider = cur ? providers.find((p) => p.id === cur.providerId) : undefined
  const curStale = !!cur && !(curProvider?.models.some((m) => m.id === cur.modelId) ?? false)
  const curTitle = cur
    ? curStale
      ? lang === 'ar' ? `النموذج الحالي: ${cur.modelId} — مرجع لم يعد متاحاً، اختر نموذجاً آخر` : `Current model: ${cur.modelId} — no longer available, choose another`
      : lang === 'ar' ? `النموذج الحالي: ${curProvider?.name ?? cur.providerId} · ${cur.modelId}` : `Current model: ${curProvider?.name ?? cur.providerId} · ${cur.modelId}`
    : lang === 'ar' ? 'اختر نموذجاً' : 'Choose a model'

  const flat = useMemo(() => providers.flatMap((pr) => pr.models.map((m) => ({ providerId: pr.id, modelId: m.id }))), [providers])
  const many = providers.some((pr) => pr.models.length > 12)
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase()
    let i = 0
    return providers
      .map((pr) => ({
        id: pr.id,
        name: pr.name,
        models: pr.models
          .filter((m) => !t || m.id.toLowerCase().includes(t) || pr.name.toLowerCase().includes(t))
          .map((m) => ({ id: m.id, k: i++ }))
      }))
      .filter((g) => g.models.length > 0)
  }, [providers, q])
  const shown = useMemo(() => groups.flatMap((g) => g.models.map((m) => ({ providerId: g.id, modelId: m.id }))), [groups])
  const activeId = open && act >= 0 && act < shown.length ? `mp-opt-${act}` : undefined

  useEffect(() => {
    const f = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', f)
    return () => window.removeEventListener('mousedown', f)
  }, [])
  useEffect(() => { if (open && many) filter.current?.focus() }, [open, many])
  useEffect(() => {
    if (!open || act < 0) return
    ref.current?.querySelector<HTMLElement>(`[data-i="${act}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, act])

  const openList = () => {
    setQ('')
    setOpen(true)
    setAct(Math.max(0, flat.findIndex((m) => cur?.providerId === m.providerId && cur.modelId === m.modelId)))
  }

  const close = () => { setOpen(false); setQ(''); setAct(-1) }

  const pick = (providerId: string, modelId: string) => {
    void setSettings({ defaultModel: { providerId, modelId } })
    close()
    btn.current?.focus()
  }

  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openList() }
      return
    }
    const n = shown.length
    if (e.key === 'ArrowDown') { e.preventDefault(); if (n) setAct((a) => (a + 1) % n) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) setAct((a) => (a - 1 + n) % n) }
    else if (e.key === 'Home') { e.preventDefault(); setAct(0) }
    else if (e.key === 'End') { e.preventDefault(); setAct(Math.max(0, n - 1)) }
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const m = shown[act]
      if (m) pick(m.providerId, m.modelId)
    } else if (e.key === 'Escape') { e.preventDefault(); close() }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (document.activeElement === filter.current) return
      e.preventDefault()
      if (many) {
        setQ((v) => v + e.key)
        filter.current?.focus()
      } else {
        const i = shown.findIndex((m) => m.modelId.toLowerCase().startsWith(e.key.toLowerCase()))
        if (i >= 0) setAct(i)
      }
    }
  }

  return (
    <div ref={ref} className="no-drag relative">
      <button
        ref={btn}
        data-tour="model"
        data-tour-press
        className="model-pill"
        onClick={() => (open ? close() : openList())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-activedescendant={activeId}
        aria-label={curTitle}
        title={curTitle}
        onKeyDown={onKey}
      >
        <Sparkles size={12} className="shrink-0 text-brass-hi" />
        <span className="mono max-w-[150px] truncate t-xs">{cur ? modelName(cur.modelId) : lang === 'ar' ? 'اختر نموذجاً' : 'Choose a model'}</span>
        <ChevronDown size={12} className={`shrink-0 text-faint transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div data-tour="model-panel" className={`pop model-menu rise absolute end-0 z-50 w-80 r-4 ${dropUp ? 'bottom-full mb-[var(--sp-2)]' : 'top-full mt-[var(--sp-2)]'}`}>
          {many && (
            <div className="border-b border-hair p-1.5">
              <input
                ref={filter}
                value={q}
                onChange={(e) => { setQ(e.target.value); setAct(0) }}
                onKeyDown={onKey}
                placeholder={lang === 'ar' ? 'تصفية النماذج…' : 'Filter models…'}
                aria-label={lang === 'ar' ? 'تصفية النماذج' : 'Filter models'}
                aria-controls="mp-list"
                aria-activedescendant={activeId}
                className="field t-xs"
              />
            </div>
          )}
          <div id="mp-list" role="listbox" aria-label={lang === 'ar' ? 'النماذج المتاحة' : 'Available models'} className="model-menu-list max-h-72 overflow-auto p-1.5">
            {groups.length === 0 && <p className="px-2.5 py-4 text-center t-xs text-faint">{lang === 'ar' ? 'لا نموذج مطابق' : 'No matching model'}</p>}
            {groups.map((g, gi) => (
              <div key={g.id} role="group" aria-label={g.name} className={gi > 0 ? 'mt-1.5 border-t border-hair pt-1.5' : ''}>
                <div className="flex items-center gap-2 px-2 pb-1.5 pt-1">
                  <span
                    className="grid size-5 shrink-0 place-items-center r-2 border border-hair t-2xs font-bold"
                    style={{
                      color: providerAvatarColor(g.name),
                      background: `color-mix(in srgb, ${providerAvatarColor(g.name)} 18%, transparent)`
                    }}
                    aria-hidden
                  >
                    {providerInitial(g.name)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-start t-xs font-semibold text-ink">{g.name}</span>
                  <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="sky">{g.models.length}</span>
                </div>
                <div className="ms-[26px] border-s border-hair/70 ps-1">
                  {g.models.map((m) => {
                    const on = cur?.providerId === g.id && cur.modelId === m.id
                    return (
                      <button
                        key={m.id}
                        id={`mp-opt-${m.k}`}
                        data-i={m.k}
                        role="option"
                        aria-selected={on}
                        data-active={m.k === act}
                        data-on={on}
                        onMouseEnter={() => setAct(m.k)}
                        onClick={() => pick(g.id, m.id)}
                        className="mono menu-item flex w-full items-center gap-2 r-2 px-2 py-1.5 text-start t-xs"
                        dir="ltr"
                      >
                        <span className={`truncate ${on ? 'font-semibold text-brass-hi' : ''}`}>{modelName(m.id)}</span>
                        {PILOT_TIERS[m.id] && <span className="truncate t-2xs text-faint" dir={lang === 'ar' ? 'rtl' : 'ltr'}>{lang === 'ar' ? PILOT_TIERS[m.id].ar : PILOT_TIERS[m.id].en}</span>}
                        {PILOT_TIERS[m.id]?.paid && <span className="badge !h-4 !px-1.5 !text-[9.5px]" data-tone="sky">{lang === 'ar' ? 'اشتراك' : 'Subscription'}</span>}
                        {on && <Check size={13} strokeWidth={3} className="ms-auto shrink-0 text-brass-hi" aria-label={lang === 'ar' ? 'الحالي' : 'Current'} />}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
