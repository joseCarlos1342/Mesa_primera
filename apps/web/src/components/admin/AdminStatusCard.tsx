'use client'

import type { ReactNode } from 'react'
import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StatusDot } from './ui/badge'

export type AdminStatusTone = 'success' | 'warning' | 'danger' | 'neutral'

const titleTone: Record<AdminStatusTone, string> = {
  success: 'text-adm-success',
  warning: 'text-adm-warning',
  danger: 'text-adm-danger',
  neutral: 'text-adm-fg-muted',
}

interface AdminStatusCardProps {
  label: string
  tone: AdminStatusTone
  icon?: ReactNode
  title: string
  detail?: string
  tooltip: ReactNode
  className?: string
}

/** Estado de salud con detalle desplegable (funciona igual con dedo, teclado y ratón). */
export function AdminStatusCard({ label, tone, title, detail, tooltip, className }: AdminStatusCardProps) {
  const [isOpen, setIsOpen] = useState(false)
  const panelId = useId()

  return (
    <div className={cn('min-w-0', className)}>
      <button
        type="button"
        aria-controls={panelId}
        aria-expanded={isOpen}
        aria-label={`Ver detalle de ${label}`}
        onClick={() => setIsOpen((current) => !current)}
        className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-adm-hover/60"
      >
        <StatusDot tone={tone === 'neutral' ? 'neutral' : tone} pulse={tone === 'danger'} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-adm-fg">{label}</span>
          {detail ? <span className="block truncate text-[12px] text-adm-fg-subtle">{detail}</span> : null}
        </span>
        <span className={cn('shrink-0 text-[12px] font-medium', titleTone[tone])}>{title}</span>
        <ChevronDown
          className={cn('size-4 shrink-0 text-adm-fg-subtle transition-transform duration-150', isOpen && 'rotate-180')}
          aria-hidden
        />
      </button>

      {isOpen ? (
        <div
          id={panelId}
          data-testid="admin-status-card-panel"
          className="border-t border-adm-line bg-adm-surface-2 px-4 py-3 text-[13px] text-adm-fg-muted"
        >
          {tooltip}
        </div>
      ) : null}
    </div>
  )
}
