import { useEffect, useState, type CSSProperties } from 'react'
import type { HudPayload } from '@shared/types'
import { L } from '@/lib/lang'

const keyLabel = (accelerator: string) => accelerator.replace('Control', 'Ctrl').replace('Escape', 'Esc')

export default function EdgeGlow() {
  const [payload, setPayload] = useState<HudPayload | null>(null)
  useEffect(() => window.nt.on<HudPayload>('computer:hud', value => {
    document.documentElement.lang = value.lang
    document.documentElement.dir = value.lang === 'ar' ? 'rtl' : 'ltr'
    setPayload(value)
  }), [])
  if (!payload) return null
  const { lang, status, action, focus, killKey } = payload
  const t = (ar: string, en: string) => L(lang, ar, en)
  return <main className="edge-glow" data-status={status} aria-hidden="true">
    <span className="edge-ring" />
    {action?.id && <span key={action.id} className="edge-beat" />}
    {focus && status !== 'takeover' && <span key={focus.id} className="edge-focus" style={{ '--fx': focus.x + 'px', '--fy': focus.y + 'px' } as CSSProperties} />}
    <div className="edge-pill">
      <span className="edge-dot" />
      <b>{status === 'takeover' ? t('Pilot ينتظرك', 'Pilot is waiting for you') : t('Pilot يتحكم بجهازك', 'Pilot is controlling your PC')}</b>
      {killKey && <>
        <span className="edge-sep" />
        <span className="edge-kill"><kbd dir="ltr">{keyLabel(killKey)}</kbd>{t('للإيقاف', 'to stop')}</span>
      </>}
    </div>
  </main>
}
