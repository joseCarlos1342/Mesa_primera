'use client'

import Link from 'next/link'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'
import { CheckCircle2, Clock3, RotateCcw, Search } from 'lucide-react'
import type {
  RecoveryIncidentFilters,
  RecoveryIncidentPage,
} from '@/app/actions/admin-recovery'
import { acknowledgeRecoveryIncident } from '@/app/actions/admin-recovery'
import { RecoveryClosureNotice } from './RecoveryClosureNotice'

type RecoveryExplorerProps = {
  page: RecoveryIncidentPage
  filters: RecoveryIncidentFilters
}

const STATUS_LABEL: Record<string, string> = {
  cancelled_crash: 'Cancelado por caída',
  manual_review: 'Revisión manual',
  closed: 'Cerrado',
}

function formatTimestamp(timestamp: string | null) {
  if (!timestamp) return 'Sin resolución registrada'
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(new Date(timestamp))
}

function buildRecoveryUrl(filters: RecoveryIncidentFilters, cursor?: RecoveryIncidentFilters['cursor']) {
  const params = new URLSearchParams()
  if (filters.status) params.set('status', filters.status)
  if (filters.cause) params.set('cause', filters.cause)
  if (filters.query) params.set('q', filters.query)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (cursor) {
    params.set('cursorDetectedAt', cursor.detectedAt)
    params.set('cursorGameId', cursor.gameId)
  }
  const query = params.toString()
  return query ? `/admin/recovery?${query}` : '/admin/recovery'
}

function buildRecoveryExportUrl(filters: RecoveryIncidentFilters) {
  const params = new URLSearchParams()
  if (filters.status) params.set('status', filters.status)
  if (filters.cause) params.set('cause', filters.cause)
  if (filters.query) params.set('q', filters.query)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  const query = params.toString()
  return query ? `/api/admin/recovery/export?${query}` : '/api/admin/recovery/export'
}

function StatusBadge({ status }: { status: string }) {
  const isCrash = status === 'cancelled_crash'
  const isClosed = status === 'closed'
  const classes = isCrash
    ? 'bg-adm-danger/10 text-adm-danger ring-1 ring-inset ring-adm-danger/30'
    : isClosed ? 'bg-adm-success/10 text-adm-success ring-1 ring-inset ring-adm-success/30' : 'bg-adm-warning/10 text-adm-warning ring-1 ring-inset ring-adm-warning/30'
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ${classes}`}>
      <span className={`size-1.5 rounded-full ${isCrash ? 'bg-adm-danger' : isClosed ? 'bg-adm-success' : 'bg-adm-warning'}`} aria-hidden="true" />
      {STATUS_LABEL[status] ?? status}
    </span>
  )
}

function RefundsBar({ completed, total }: { completed: number; total: number }) {
  const pct = total === 0 ? 0 : Math.min(100, Math.max(0, Math.round((completed / total) * 100)))
  return (
    <div className="space-y-2">
      <div className="flex items-baseline gap-1.5">
        <span className="font-mono text-2xl font-medium tabular-nums text-adm-fg">{completed}</span>
        <span className="font-mono text-sm text-adm-fg-muted tabular-nums">/ {total}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-adm-surface-2" role="progressbar" aria-label="Refunds completados" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-adm-success transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs font-medium text-adm-fg-subtle">Refunds completados</p>
    </div>
  )
}

export function RecoveryExplorer({ page, filters }: RecoveryExplorerProps) {
  const router = useRouter()
  const [query, setQuery] = useState(filters.query ?? '')
  const [status, setStatus] = useState(filters.status ?? '')
  const [cause, setCause] = useState(filters.cause ?? '')
  const [from, setFrom] = useState(filters.from ?? '')
  const [to, setTo] = useState(filters.to ?? '')
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null)
  const [acknowledgementError, setAcknowledgementError] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const causes = [...new Set(page.incidents.map((incident) => incident.cause))].sort()
  const hasFilters = Boolean(filters.status || filters.cause || filters.query || filters.from || filters.to)
  const completedRefunds = page.incidents.reduce((sum, incident) => sum + incident.completedRefunds, 0)
  const totalRefunds = page.incidents.reduce((sum, incident) => sum + incident.totalRefunds, 0)

  useEffect(() => {
    setQuery(filters.query ?? '')
    setStatus(filters.status ?? '')
    setCause(filters.cause ?? '')
    setFrom(filters.from ?? '')
    setTo(filters.to ?? '')
  }, [filters])

  const applyFilters = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    router.push(buildRecoveryUrl({
      status: status === '' ? undefined : status as RecoveryIncidentFilters['status'],
      cause: cause.trim() || undefined,
      query: query.trim() || undefined,
      from: from || undefined,
      to: to || undefined,
    }))
  }

  const acknowledge = (incidentId: string) => {
    setAcknowledgementError(null)
    setAcknowledgingId(incidentId)
    startTransition(async () => {
      try {
        const result = await acknowledgeRecoveryIncident(incidentId)
        if ('error' in result) {
          setAcknowledgementError(result.error)
          return
        }
        router.refresh()
      } catch {
        setAcknowledgementError('No se pudo registrar la revisión. Inténtalo de nuevo.')
      } finally {
        setAcknowledgingId(null)
      }
    })
  }

  return (
    <div className="space-y-6">
      <header className="border-b border-adm-line pb-6">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex items-start gap-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-adm-line bg-adm-surface-2">
              <RotateCcw className="size-6 text-adm-fg-muted" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-adm-fg">Incidentes de recuperación</h1>
              <p className="mt-1 text-sm text-adm-fg-muted">Historial terminal de recuperaciones tras caídas del motor.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <a href={buildRecoveryExportUrl(filters)} className={buttonClasses({ size: 'sm', className: 'self-end' })}>Exportar CSV</a>
            <div className="rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
              <p className="text-xs font-medium text-adm-fg-subtle">Coincidencias</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-adm-fg">{page.total}</p>
            </div>
            <div className="rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
              <p className="text-xs font-medium text-adm-fg-subtle">Refunds en esta página</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-adm-fg">{completedRefunds} / {totalRefunds}</p>
            </div>
          </div>
        </div>
      </header>

      <form onSubmit={applyFilters} className="grid gap-2 rounded-xl border border-adm-line bg-adm-surface p-3 md:grid-cols-2 xl:grid-cols-6" aria-label="Filtros de recovery">
        <div className="xl:col-span-2">
          <label className="sr-only" htmlFor="recovery-query">Buscar sala o juego</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-adm-fg-subtle" aria-hidden="true" />
            <input id="recovery-query" type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder="Sala o game ID" className={`${controlClasses} h-10 pl-9 pr-3`} />
          </div>
        </div>
        <div>
          <label className="sr-only" htmlFor="recovery-status">Estado</label>
          <select id="recovery-status" value={status} onChange={(event) => setStatus(event.currentTarget.value)} className={`${controlClasses} h-10 px-3`}>
            <option value="">Todos los estados</option>
            <option value="cancelled_crash">Cancelado por caída</option>
            <option value="manual_review">Revisión manual</option>
            <option value="closed">Cerrado</option>
          </select>
        </div>
        <div>
          <label className="sr-only" htmlFor="recovery-cause">Causa</label>
          <input id="recovery-cause" list="recovery-causes" value={cause} onChange={(event) => setCause(event.currentTarget.value)} placeholder="Causa" className={`${controlClasses} h-10 px-3`} />
          <datalist id="recovery-causes">{causes.map((item) => <option key={item} value={item} />)}</datalist>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="sr-only" htmlFor="recovery-from">Desde</label>
          <input id="recovery-from" type="date" value={from} onChange={(event) => setFrom(event.currentTarget.value)} className={`${controlClasses} h-10 px-3`} />
          <label className="sr-only" htmlFor="recovery-to">Hasta</label>
          <input id="recovery-to" type="date" value={to} onChange={(event) => setTo(event.currentTarget.value)} className={`${controlClasses} h-10 px-3`} />
        </div>
        <div className="flex gap-2">
          <button type="submit" className={buttonClasses({ variant: 'primary', className: 'flex-1' })}>Aplicar filtros</button>
          {hasFilters && <Link href="/admin/recovery" className={buttonClasses({ variant: 'ghost' })}>Limpiar</Link>}
        </div>
      </form>
      {acknowledgementError && <p role="alert" className="rounded-xl border border-adm-danger/30 bg-adm-danger/10 px-4 py-3 text-sm text-adm-danger">{acknowledgementError}</p>}

      {page.incidents.length === 0 ? (
        <section className="rounded-xl border border-adm-line bg-adm-surface px-6 py-12 text-center">
          <CheckCircle2 className="mx-auto mb-3 size-10 text-adm-success" />
          <h2 className="text-sm font-semibold text-adm-fg">{hasFilters ? 'No hay coincidencias' : 'No hay incidentes terminales visibles'}</h2>
          <p className="mt-2 text-sm text-adm-fg-muted">{hasFilters ? 'Prueba a ajustar los filtros de búsqueda.' : 'Los incidentes activos no se muestran para preservar la integridad de las partidas en curso.'}</p>
        </section>
      ) : (
        <>
          <ul className="space-y-3" data-testid="recovery-list">
            {page.incidents.map((incident) => (
              <li key={incident.gameId} className="overflow-hidden rounded-xl border border-adm-line bg-adm-surface transition-colors hover:border-adm-line">
                <article className="grid grid-cols-1 gap-6 p-5 md:grid-cols-12 md:p-6">
                  <div className="min-w-0 space-y-2 md:col-span-4">
                    <div className="flex items-center gap-2"><span className="text-[12px] font-semibold text-adm-fg-subtle">Sala</span><span className="truncate font-mono text-sm font-bold text-adm-fg">{incident.roomReference ?? incident.roomId}</span></div>
                    <p className="truncate font-mono text-[12px] text-adm-fg-muted" title={incident.gameId}>{incident.display_reference && `${incident.display_reference} · `}Juego {incident.gameReference ?? incident.gameId}</p>
                    <span className="inline-flex items-center rounded-full border border-adm-line-strong bg-adm-surface-2 px-2 py-0.5 font-mono text-[12px] text-adm-fg-muted">{incident.cause}</span>
                  </div>
                  <div className="space-y-2 md:col-span-3"><span className="text-xs font-medium text-adm-fg-subtle">Estado</span><div><StatusBadge status={incident.status} /></div><p className="text-xs leading-5 text-adm-fg-muted">{incident.resolutionReason ?? 'Sin motivo registrado'}</p></div>
                  <div className="md:col-span-2"><RefundsBar completed={incident.completedRefunds} total={incident.totalRefunds} />{incident.completedRefunds < incident.totalRefunds && <Link href={`/admin/recovery/${incident.gameId}/refunds`} className="mt-3 inline-flex text-xs font-medium text-adm-accent hover:underline">Ver refunds afectados</Link>}</div>
                  <div className="space-y-2 md:col-span-3 md:border-l md:border-adm-line md:pl-6"><span className="text-[12px] font-semibold text-adm-fg-subtle">Resolución</span><div className="space-y-1.5 font-mono text-[12px] text-adm-fg-muted"><div className="flex items-center gap-1.5"><Clock3 className="size-3 shrink-0 text-adm-info" /><span><span className="text-adm-fg-subtle">Detectado: </span>{formatTimestamp(incident.detectedAt)}</span></div><div className="flex items-center gap-1.5"><Clock3 className="size-3 shrink-0 text-adm-success" /><span><span className="text-adm-fg-subtle">Resuelto: </span>{formatTimestamp(incident.resolvedAt)}</span></div></div><div className="flex flex-wrap gap-2 pt-2">{incident.replayAvailable ? <Link href={`/admin/replays/${incident.gameId}`} className={buttonClasses({ size: 'sm' })}>Ver auditoría y replay</Link> : <span className="text-[12px] font-bold text-adm-fg-subtle">Replay no disponible</span>}{incident.status === 'manual_review' && incident.incidentId && !incident.acknowledgedAt && <button type="button" onClick={() => acknowledge(incident.incidentId!)} disabled={acknowledgingId === incident.incidentId} className={buttonClasses({ size: 'sm', variant: 'ghost' })}>{acknowledgingId === incident.incidentId ? 'Guardando…' : 'Marcar como revisado'}</button>}{incident.acknowledgedAt && <span className="inline-flex items-center rounded-lg border border-adm-success/30 bg-adm-success/10 px-3 py-2 text-[12px] font-semibold text-adm-success">Revisado</span>}</div></div>
                </article>
                {incident.status === 'manual_review' && incident.incidentId && incident.acknowledgedAt && (
                  <RecoveryClosureNotice incident={incident} />
                )}
              </li>
            ))}
          </ul>
          {page.nextCursor && <div className="flex justify-center"><Link href={buildRecoveryUrl(filters, page.nextCursor)} className={buttonClasses()}>Siguiente página</Link></div>}
        </>
      )}
    </div>
  )
}
