'use client'

import { useId, useState, type PointerEvent } from 'react'
import { formatCompactCurrency, formatNumber } from '@/lib/admin-format'
import { cn } from '@/lib/utils'

export type ChartTone = 'fg' | 'accent' | 'success' | 'warning' | 'danger' | 'info'

const strokeTone: Record<ChartTone, string> = {
  fg: 'text-adm-fg',
  accent: 'text-adm-accent',
  success: 'text-adm-success',
  warning: 'text-adm-warning',
  danger: 'text-adm-danger',
  info: 'text-adm-info',
}

/** Convierte valores en coordenadas dentro de [0,width]x[pad,height-pad]. 0, 1 o N puntos. */
export function toPoints(values: number[], width: number, height: number, pad = 2) {
  if (values.length === 0) return []
  const max = Math.max(...values)
  const min = Math.min(0, ...values)
  const range = max - min || 1
  const step = values.length > 1 ? width / (values.length - 1) : 0
  return values.map((value, index) => ({
    x: values.length > 1 ? index * step : width / 2,
    y: height - pad - ((value - min) / range) * (height - pad * 2),
  }))
}

function linePath(points: Array<{ x: number; y: number }>) {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')
}

type SparklineProps = { values: number[]; label: string; tone?: ChartTone; className?: string }

export function Sparkline({ values, label, tone = 'fg', className }: SparklineProps) {
  const gradientId = useId()
  const width = 120
  const height = 36
  const points = toPoints(values, width, height)
  const isFlat = values.every((value) => value === 0)

  return (
    <svg
      role="img"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={cn('h-9 w-full overflow-visible', strokeTone[tone], className)}
    >
      <title>{label}</title>
      <defs>
        <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.16} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </linearGradient>
      </defs>
      {points.length === 0 || isFlat ? (
        <line x1={0} x2={width} y1={height - 2} y2={height - 2} stroke="currentColor" strokeOpacity={0.3} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      ) : points.length === 1 ? (
        <circle cx={points[0].x} cy={points[0].y} r={2} fill="currentColor" />
      ) : (
        <>
          <path d={`${linePath(points)} L${width},${height} L0,${height} Z`} fill={`url(#${gradientId})`} />
          <path d={linePath(points)} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </>
      )}
    </svg>
  )
}

export type AreaPoint = { label: string; value: number }

export type ChartValueFormat = 'currency' | 'number'

const FORMATTERS: Record<ChartValueFormat, (value: number) => string> = {
  currency: formatCompactCurrency,
  number: formatNumber,
}

type AreaChartProps = {
  data: AreaPoint[]
  label: string
  /** Formato de los valores (serializable para usarlo desde Server Components). */
  format?: ChartValueFormat
  tone?: ChartTone
  className?: string
}

/** Gráfica de área con eje Y mínimo, etiquetas de extremos y lectura al pasar el dedo o el ratón. */
export function AreaChart({ data, label, format = 'number', tone = 'accent', className }: AreaChartProps) {
  const formatValue = FORMATTERS[format]
  const gradientId = useId()
  const [active, setActive] = useState<number | null>(null)
  const width = 600
  const height = 180
  const values = data.map((point) => point.value)
  const points = toPoints(values, width, height, 8)
  const max = values.length ? Math.max(...values) : 0
  const total = values.reduce((sum, value) => sum + value, 0)
  const summary = `${label}: ${data.length} puntos, total ${formatValue(total)}, máximo ${formatValue(max)}.`

  if (data.length === 0) {
    return (
      <div className={cn('flex h-44 items-center justify-center rounded-[6px] border border-dashed border-adm-line-strong text-[13px] text-adm-fg-muted', className)}>
        Sin datos para el periodo
      </div>
    )
  }

  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - rect.left) / rect.width
    if (!Number.isFinite(ratio)) return
    setActive(Math.max(0, Math.min(data.length - 1, Math.round(ratio * (data.length - 1)))))
  }

  const activePoint = active !== null ? points[active] : null

  return (
    <figure className={cn('relative', className)}>
      <div className="mb-2 flex items-baseline justify-between gap-3 text-[12px] text-adm-fg-subtle">
        <span className="font-mono tabular-nums">{formatValue(max)}</span>
        {active !== null ? (
          <span className="font-mono text-[13px] tabular-nums text-adm-fg" aria-live="polite">
            {data[active].label} · {formatValue(data[active].value)}
          </span>
        ) : null}
      </div>
      <svg
        role="img"
        aria-label={summary}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setActive(null)}
        className={cn('h-44 w-full touch-pan-y overflow-visible', strokeTone[tone])}
      >
        <title>{summary}</title>
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.14} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((ratio) => (
          <line key={ratio} x1={0} x2={width} y1={height * ratio} y2={height * ratio} className="text-adm-line" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        <line x1={0} x2={width} y1={height - 0.5} y2={height - 0.5} className="text-adm-line-strong" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {points.length > 1 ? (
          <>
            <path d={`${linePath(points)} L${width},${height} L0,${height} Z`} fill={`url(#${gradientId})`} />
            <path d={linePath(points)} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </>
        ) : (
          <circle cx={points[0].x} cy={points[0].y} r={3} fill="currentColor" />
        )}
        {activePoint ? (
          <line x1={activePoint.x} x2={activePoint.x} y1={0} y2={height} stroke="currentColor" strokeOpacity={0.35} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ) : null}
      </svg>
      <figcaption className="mt-2 flex justify-between text-[12px] text-adm-fg-subtle">
        <span>{data[0].label}</span>
        {data.length > 1 ? <span>{data[data.length - 1].label}</span> : null}
      </figcaption>
    </figure>
  )
}
