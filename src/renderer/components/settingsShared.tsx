import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

export const errText = (e: unknown): string => {
  const raw = e instanceof Error ? e.message : String(e)
  return raw.replace(/^Error invoking remote method '[^']+': /, '')
}

export function SectionCard({ icon: Icon, title, desc, action, className, children }: { icon: LucideIcon; title: string; desc?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={className ? `set-card ${className}` : 'set-card'}>
      <div className="set-card-head">
        <span className="set-card-icon"><Icon size={17} /></span>
        <div className="set-card-copy">
          <h3 className="set-card-title">{title}</h3>
          {desc && <p className="set-card-desc">{desc}</p>}
        </div>
        {action && <div className="set-card-action">{action}</div>}
      </div>
      <div className="set-card-body">{children}</div>
    </div>
  )
}

export function SetGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="set-group">
      {title && <h3 className="set-group-title">{title}</h3>}
      <div className="set-group-body">{children}</div>
    </div>
  )
}

export function SetRow({ label, desc, children }: { label: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-line">
      <div className="set-line-copy">
        <span className="set-line-label">{label}</span>
        {desc && <p className="set-line-desc">{desc}</p>}
      </div>
      {children && <div className="set-line-control">{children}</div>}
    </div>
  )
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="int-switch-btn" onClick={() => onChange(!on)}>
      <span className="int-switch" data-on={on} aria-hidden><span /></span>
    </button>
  )
}
