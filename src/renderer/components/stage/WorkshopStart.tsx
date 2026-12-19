import { Clapperboard, Gamepad2, Globe, Smartphone, Camera, type LucideIcon } from 'lucide-react'
import type { WorkbenchMode } from '@/lib/store'
import { L, useLang } from '@/lib/i18n'

interface Workshop {
  icon: LucideIcon
  titleAr: string
  titleEn: string
}

const WORKSHOPS: Record<WorkbenchMode, Workshop> = {
  site: { icon: Globe, titleAr: 'موقع', titleEn: 'Website' },
  app: { icon: Smartphone, titleAr: 'تطبيق', titleEn: 'App' },
  game: { icon: Gamepad2, titleAr: 'لعبة', titleEn: 'Game' },
  montage: { icon: Clapperboard, titleAr: 'مونتاج', titleEn: 'Montage' },
  image: { icon: Camera, titleAr: 'صور', titleEn: 'Images' }
}

export default function WorkshopStart({ kind }: { kind: WorkbenchMode }) {
  const { lang } = useLang()
  const w = WORKSHOPS[kind]
  const Icon = w.icon

  return (
    <section data-tour="workshop-start" className="ws-start rise" aria-labelledby={`ws-start-${kind}`}>
      <span className="ws-start-icon" aria-hidden><Icon size={26} strokeWidth={1.2} /></span>
      <h2 id={`ws-start-${kind}`} className="font-display t-xl font-bold text-ink">{L(lang, w.titleAr, w.titleEn)}</h2>
    </section>
  )
}
