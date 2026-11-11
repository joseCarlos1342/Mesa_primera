import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'

const badgeTones: Record<Tone, string> = {
  neutral: 'border-adm-line-strong bg-adm-surface-2 text-adm-fg-muted',
  success: 'border-adm-success/25 bg-adm-success/10 text-adm-success',
  warning: 'border-adm-warning/25 bg-adm-warning/10 text-adm-warning',
  danger: 'border-adm-danger/25 bg-adm-danger/10 text-adm-danger',
  info: 'border-adm-info/25 bg-adm-info/10 text-adm-info',
  accent: 'border-adm-accent/25 bg-adm-accent/10 text-adm-accent',
}

const dotTones: Record<Tone, string> = {
  neutral: 'bg-adm-fg-subtle',
  success: 'bg-adm-success',
  warning: 'bg-adm-warning',
  danger: 'bg-adm-danger',
  info: 'bg-adm-info',
  accent: 'bg-adm-accent',
}

type BadgeProps = HTMLAttributes<HTMLSpanElement> & { tone?: Tone; dot?: boolean }

export function Badge({ tone = 'neutral', dot = false, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex h-5 max-w-full shrink-0 items-center gap-1.5 rounded-full border px-2 text-[12px] font-medium leading-none whitespace-nowrap',
        badgeTones[tone],
        className,
      )}
      {...props}
    >
      {dot ? <StatusDot tone={tone} /> : null}
      <span className="truncate">{children}</span>
    </span>
  )
}

type StatusDotProps = HTMLAttributes<HTMLSpanElement> & { tone?: Tone; pulse?: boolean; label?: string }

export function StatusDot({ tone = 'neutral', pulse = false, label, className, ...props }: StatusDotProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('relative inline-flex size-2 shrink-0 rounded-full', dotTones[tone], className)}
      {...props}
    >
      {pulse ? <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', dotTones[tone])} /> : null}
    </span>
  )
}

/** Contador compacto para navegación y filas de atención. */
export function CountBadge({ count, tone = 'neutral', className }: { count: number; tone?: Tone; className?: string }) {
  if (count <= 0) return null
  return (
    <span
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 font-mono text-[11px] font-medium tabular-nums leading-none',
        tone === 'neutral' ? 'bg-adm-hover text-adm-fg-muted' : badgeTones[tone],
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
