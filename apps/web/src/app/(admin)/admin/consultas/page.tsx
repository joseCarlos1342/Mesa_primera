import { globalSearch } from '@/app/actions/admin-search'
import {
  listAdminIssueTickets,
  countAdminArchivedIssueTickets,
} from '@/app/actions/admin-issues'
import { Archive, ChevronRight, Inbox, Scale, Search, SearchX } from 'lucide-react'
import Link from 'next/link'
import { Badge, type Tone } from '@/components/admin/ui/badge'
import { ButtonLink } from '@/components/admin/ui/button'
import { Card } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { controlClasses } from '@/components/admin/ui/field'
import { PageHeader, SectionHeading } from '@/components/admin/ui/page-header'

const searchDate = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
})

function formatDetail(detail: string | null) {
  if (!detail || !/^\d{4}-\d{2}-\d{2}T/.test(detail)) return detail
  const timestamp = Date.parse(detail)
  return Number.isFinite(timestamp) ? searchDate.format(timestamp) : detail
}

const ENTITY_TONES: Record<string, Tone> = {
  ledger: 'success',
  deposit: 'info',
  withdrawal: 'warning',
  replay: 'accent',
  user: 'info',
  ticket: 'warning',
  alert: 'danger',
  dispute: 'accent',
}

function BadgeEntity({ entity }: { entity: string }) {
  return <Badge tone={ENTITY_TONES[entity] ?? 'neutral'} className="font-mono">{entity}</Badge>
}

function entityLink(entity: string, id: string, targetId?: string): string {
  const query = encodeURIComponent(id)
  switch (entity) {
    case 'game': return `/admin/ledger?q=${query}`
    case 'incident': return `/admin/recovery?q=${encodeURIComponent(targetId || id)}`
    case 'issue': return `/admin/consultas/${query}`
    case 'help': return `/admin/alerts?request=${query}`
    case 'table':
    case 'room': return `/admin/tables#table-${encodeURIComponent(targetId || id)}`
    case 'audit': return `/admin/audit?id=${query}`
    case 'broadcast': return `/admin/broadcast/history?id=${query}`
    case 'sanction': return `/admin/users?q=${encodeURIComponent(targetId || id)}`
    case 'deposit':
    case 'withdrawal':
    case 'ledger': return `/admin/ledger?q=${query}`
    case 'replay': return `/admin/replays/${encodeURIComponent(targetId || id)}`
    case 'user': return `/admin/users?q=${query}`
    case 'ticket': return `/admin/support?ticket=${query}`
    case 'alert': return `/admin/server-log?id=${query}`
    case 'dispute': return `/admin/disputes/${query}`
    default: return '#'
  }
}

function GlobalSearchForm({ query }: { query: string }) {
  return (
    <form action="/admin/consultas" className="flex items-stretch gap-2">
      <label className="sr-only" htmlFor="global-query">Buscar en consultas globales</label>
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-adm-fg-subtle" aria-hidden />
        <input
          id="global-query"
          name="q"
          type="search"
          defaultValue={query}
          required
          minLength={2}
          maxLength={64}
          placeholder="TRF-1, MAN-2/3, CAS-4, UUID, seed o @usuario"
          enterKeyHint="search"
          className={`${controlClasses} h-10 pl-9 pr-3 font-mono`}
        />
      </div>
      <button
        type="submit"
        aria-label="Buscar"
        title="Buscar"
        className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[6px] bg-adm-inverse px-3 text-[13px] font-medium text-adm-inverse-fg transition-colors hover:bg-adm-inverse/85 sm:px-4"
      >
        <Search className="size-4" aria-hidden />
        <span className="hidden sm:inline">Buscar</span>
      </button>
    </form>
  )
}

function ArchiveLink({ total }: { total: number }) {
  return (
    <ButtonLink href="/admin/consultas/archive" size="sm" icon={<Archive aria-hidden />}>
      Archivo ({total})
    </ButtonLink>
  )
}

export default async function ConsultasPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; beta?: string }>
}) {
  const { q, beta } = await searchParams
  const query = q?.trim() || ''
  const onlyBeta = beta === '1'

  if (!query) {
    const [issues, archivedCount] = await Promise.all([
      listAdminIssueTickets(onlyBeta),
      countAdminArchivedIssueTickets(),
    ])
    const archivedTotal = archivedCount.data ?? 0
    // Defensivo: la página solo debe mostrar tickets abiertos aunque la query devuelva otros.
    const openIssues = (issues.data ?? []).filter((i) => i.status === 'open')
    return (
      <div className="space-y-8">
        <PageHeader title="Consultas e incidencias" description="Reclamos formales de los jugadores y búsqueda global por ID, seed o usuario.">
          <GlobalSearchForm query="" />
        </PageHeader>

        <section aria-labelledby="claims-title">
          <SectionHeading
            id="claims-title"
            title="Bandeja de reclamos"
            description={onlyBeta ? 'Problemas, dudas y sugerencias de la Beta 1.' : 'Tickets formales reportados desde el Centro de Ayuda.'}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <ButtonLink href={onlyBeta ? '/admin/consultas' : '/admin/consultas?beta=1'} size="sm">
                  {onlyBeta ? 'Todos los reclamos' : 'Solo reportes de beta'}
                </ButtonLink>
                {archivedTotal > 0 ? <ArchiveLink total={archivedTotal} /> : null}
              </div>
            }
          />
          {issues.error ? (
            <p role="alert" className="rounded-xl border border-adm-danger/30 bg-adm-danger/10 px-4 py-3 text-[13px] text-adm-fg">{issues.error}</p>
          ) : openIssues.length === 0 ? (
            <Card><EmptyState icon={<Inbox />} title="No hay reclamos formales pendientes." /></Card>
          ) : (
            <Card className="divide-y divide-adm-line">
              {openIssues.map((issue) => (
                <Link key={issue.id} href={`/admin/consultas/${issue.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-adm-hover/60">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-medium capitalize text-adm-fg">{issue.category === 'beta_bug' ? 'Reporte de Beta 1' : issue.category.replaceAll('_', ' ')}</span>
                      <Badge tone="warning">{issue.status}</Badge>
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-adm-fg-muted">{issue.description}</p>
                    <p className="mt-1 truncate font-mono text-[12px] text-adm-fg-subtle">{issue.display_reference || issue.transaction_reference || issue.table_reference || issue.id}</p>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
                </Link>
              ))}
            </Card>
          )}
        </section>

        <section aria-labelledby="search-help-title">
          <SectionHeading id="search-help-title" title="Qué puedes buscar" />
          <Card>
            <p className="border-b border-adm-line px-4 py-3 text-[13px] text-adm-fg-muted">
              Busca por referencia, UUID, seed o apodo. Para buscar un apodo que coincide con una referencia, usa @.
            </p>
            <dl className="divide-y divide-adm-line text-[13px]">
              {[
                ['ledger', 'UUID de transacción o referencia del libro mayor'],
                ['replay', 'Seed hexadecimal (32-64 chars) de un juego'],
                ['user', '@usuario o nombre parcial de jugador'],
              ].map(([entity, help]) => (
                <div key={entity} className="flex items-center gap-3 px-4 py-2.5">
                  <dt className="w-20 shrink-0"><BadgeEntity entity={entity} /></dt>
                  <dd className="text-adm-fg-muted">{help}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </section>
      </div>
    )
  }

  const result = await globalSearch(query)

  if (result.error) {
    return (
      <div>
        <PageHeader title="Consultas globales">
          <GlobalSearchForm query={query} />
        </PageHeader>
        <p role="alert" className="rounded-xl border border-adm-danger/30 bg-adm-danger/10 px-4 py-3 text-[13px] text-adm-fg">
          {result.error}
        </p>
      </div>
    )
  }

  const { detected, matches, searched_at } = result.data!

  return (
    <div className="space-y-6">
      <PageHeader
        title="Consultas globales"
        actions={<ButtonLink href="/admin/disputes" size="sm" icon={<Scale aria-hidden />}>Ver investigaciones</ButtonLink>}
      >
        <GlobalSearchForm query={query} />
      </PageHeader>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="text-adm-fg-muted">Consulta:</span>
        <code className="rounded-[4px] border border-adm-line bg-adm-surface-2 px-1.5 py-0.5 font-mono text-[12px] text-adm-fg">{query}</code>
        <span className="text-adm-fg-muted">Tipo:</span>
        <span className="font-medium text-adm-fg">{detected.type === 'reference' ? 'Referencia' : detected.type}</span>
        <span className="ml-auto text-[12px] text-adm-fg-subtle">{searchDate.format(new Date(searched_at))}</span>
      </div>

      {matches.length === 0 ? (
        <Card><EmptyState icon={<SearchX />} title="No se encontraron coincidencias para esta consulta." /></Card>
      ) : (
        <section aria-labelledby="matches-title" className="space-y-4">
          <p id="matches-title" className="text-[13px] text-adm-fg-muted">
            {matches.length} coincidencia{matches.length !== 1 ? 's' : ''} encontrada{matches.length !== 1 ? 's' : ''}
          </p>
          <Card className="divide-y divide-adm-line">
            {matches.map((match, i) => (
              <Link
                key={`${match.entity}-${match.id}-${i}`}
                href={entityLink(match.entity, match.id, match.target_id)}
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-adm-hover/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <BadgeEntity entity={match.entity} />
                    <span className="text-[14px] font-medium break-words text-adm-fg [overflow-wrap:anywhere]">{match.label}</span>
                    <span className="w-full text-[12px] text-adm-fg-subtle [overflow-wrap:anywhere] sm:ml-auto sm:w-auto">{formatDetail(match.detail)}</span>
                  </div>
                  <p className="mt-1 break-all font-mono text-[13px] text-adm-fg-muted">{match.display_reference ?? match.id}</p>
                </div>
                <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
              </Link>
            ))}
          </Card>

          {/* La disputa se abre desde la consulta para evitar serializar evidencia en la URL. */}
          {matches.every(m => ['ledger','deposit','withdrawal','replay','user','ticket','alert','dispute'].includes(m.entity)) &&
          <ButtonLink href={`/admin/disputes/new?q=${encodeURIComponent(query)}`} variant="primary" icon={<Scale aria-hidden />}>
            Abrir investigación con esta evidencia
          </ButtonLink>}
        </section>
      )}
    </div>
  )
}
