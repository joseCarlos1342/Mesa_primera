import { ArrowDownRight, ArrowUpRight, ChevronRight, Minus } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { CountBadge, type Tone } from './badge'
import { Sparkline, type ChartTone } from './charts'

type DeltaProps = { value: number | null; className?: string }

/** Variación porcentual con signo y color (verde sube, rojo baja). */
export function Delta({ value, className }: DeltaProps) {
  if (value === null) return <span className={cn('text-[12px] text-adm-fg-subtle', className)}>Sin periodo previo</span>
  const rounded = Math.round(value)
  const Icon = rounded > 0 ? ArrowUpRight : rounded < 0 ? ArrowDownRight : Minus
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 font-mono text-[12px] tabular-nums',
        rounded > 0 ? 'text-adm-success' : rounded < 0 ? 'text-adm-danger' : 'text-adm-fg-subtle',
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {rounded > 0 ? '+' : ''}
      {rounded}%<span className="sr-only"> frente al periodo anterior</span>
    </span>
  )
}

type KpiTileProps = {
  label: string
  value: ReactNode
  href?: string
  delta?: number | null
  hint?: ReactNode
  series?: number[]
  seriesTone?: ChartTone
  className?: string
}

export function KpiTile({ label, value, href, delta, hint, series, seriesTone = 'fg', className }: KpiTileProps) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-[13px] text-adm-fg-muted">{label}</p>
        {href ? <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden /> : null}
      </div>
      <div className="mt-2 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-mono text-[22px] font-medium leading-none tracking-[-0.02em] tabular-nums text-adm-fg lg:text-2xl">{value}</p>
          <div className="mt-2 flex min-h-4 items-center gap-2">
            {delta !== undefined ? <Delta value={delta} /> : null}
            {hint ? <span className="truncate text-[12px] text-adm-fg-subtle">{hint}</span> : null}
          </div>
        </div>
        {series ? <Sparkline values={series} label={`Tendencia de ${label}`} tone={seriesTone} className="w-24 shrink-0 sm:w-28" /> : null}
      </div>
    </>
  )
  const classes = cn('group block min-w-0 rounded-xl border border-adm-line bg-adm-surface p-4 transition-colors duration-150', className)
  return href ? (
    <Link href={href} className={cn(classes, 'hover:border-adm-line-strong hover:bg-adm-surface-2')}>
      {body}
    </Link>
  ) : (
    <div className={classes}>{body}</div>
  )
}

type AttentionRowProps = {
  href: string
  icon: ReactNode
  title: string
  detail?: ReactNode
  count: number | null
  tone?: Tone
}

/** Fila de cola pendiente. El contador solo se colorea cuando hay trabajo. */
export function AttentionRow({ href, icon, title, detail, count, tone = 'warning' }: AttentionRowProps) {
  const pending = count !== null && count > 0
  return (
    <Link
      href={href}
      className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-adm-hover/60 active:bg-adm-hover"
    >
      <span
        aria-hidden
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-[6px] border [&_svg]:size-4',
          pending ? 'border-adm-line-strong text-adm-fg' : 'border-adm-line text-adm-fg-subtle',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-[14px] font-medium', pending ? 'text-adm-fg' : 'text-adm-fg-muted')}>{title}</span>
        {detail ? <span className="mt-0.5 block truncate text-[12px] text-adm-fg-subtle">{detail}</span> : null}
      </span>
      {pending ? (
        <CountBadge count={count} tone={tone} className="h-6 min-w-6 text-[12px]" />
      ) : (
        <span className="text-[12px] text-adm-fg-subtle">{count === null ? 'Sin datos' : 'Al día'}</span>
      )}
      <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
    </Link>
  )
}

type MetricRowProps = { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }

/** Fila de etiqueta y valor (estilo "Usage" de Vercel). */
export function MetricRow({ label, value, hint, tone }: MetricRowProps) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-[13px] text-adm-fg">{label}</p>
        {hint ? <p className="truncate text-[12px] text-adm-fg-subtle">{hint}</p> : null}
      </div>
      <p
        className={cn(
          'shrink-0 font-mono text-[13px] tabular-nums',
          tone === 'danger' ? 'text-adm-danger' : tone === 'warning' ? 'text-adm-warning' : tone === 'success' ? 'text-adm-success' : 'text-adm-fg',
        )}
      >
        {value}
      </p>
    </div>
  )
}
