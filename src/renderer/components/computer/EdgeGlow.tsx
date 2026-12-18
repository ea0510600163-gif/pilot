import { useEffect, useState, type CSSProperties } from 'react'
import type { HudPayload } from '@shared/types'
import { statusMeta } from '@/lib/computerUi'
import { ROBOT_ACTION_POSE } from '@shared/robotPoseMap'
import pilotMark from '@/assets/logo.png'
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
  const pose = action && (action.pose || ROBOT_ACTION_POSE[action.kind])
  const activity = () => {
    if (status !== 'acting') return statusMeta(status, lang).label
    switch (pose) {
      case 'camera': return t('يلتقط الشاشة', 'Capturing the screen')
      case 'monitor':
      case 'search': return t('يفحص الواجهة', 'Inspecting the interface')
      case 'checklist': return t('يتحقق من النتيجة', 'Checking the result')
      case 'pointer': return action?.kind === 'mouse_move' ? t('ينتقل للهدف', 'Moving to target') : t('يتفاعل مع العنصر', 'Interacting with target')
      case 'pen': return t('يحرّك الأداة', 'Moving the tool')
      case 'scroll': return t('يمرّر الصفحة', 'Scrolling')
      case 'keyboard': return t('يستخدم لوحة المفاتيح', 'Using the keyboard')
      default: return t('ينفّذ المهمة', 'Working')
    }
  }
  return <main className="edge-glow" data-status={status} aria-hidden="true">
    <span className="edge-ring" />
    {action?.id && <span key={action.id} className="edge-beat" />}
    {focus && status !== 'takeover' && <span key={focus.id} className="edge-focus" style={{ '--fx': focus.x + 'px', '--fy': focus.y + 'px' } as CSSProperties} />}
    <div className="edge-pill" data-bottom={focus && focus.y < 72 && Math.abs(focus.x - innerWidth / 2) < 360 || undefined}>
      <img className="edge-mark" src={pilotMark} alt="" />
      <b>Pilot · {activity()}</b>
      <span className="edge-motion"><i /><i /><i /></span>
      {killKey && <>
        <span className="edge-sep" />
        <span className="edge-kill"><kbd dir="ltr">{keyLabel(killKey)}</kbd>{t('للإيقاف', 'to stop')}</span>
      </>}
    </div>
  </main>
}
