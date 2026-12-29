import { listDisputes } from '@/app/actions/admin-disputes'
import { ChevronRight, Plus, Scale } from 'lucide-react'
import Link from 'next/link'
import { Badge, type Tone } from '@/components/admin/ui/badge'
import { ButtonLink } from '@/components/admin/ui/button'
import { Card } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { Select } from '@/components/admin/ui/field'
import { PageHeader } from '@/components/admin/ui/page-header'

const STATUS_TONE: Record<string, Tone> = { open: 'warning', investigating: 'info', resolved: 'success', dismissed: 'neutral' }
const PRIORITY_TONE: Record<string, Tone> = { critical: 'danger', high: 'warning', medium: 'neutral', low: 'neutral' }

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'} dot>{status}</Badge>
}

function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={PRIORITY_TONE[priority] ?? 'neutral'}>{priority}</Badge>
}

export default async function DisputesListPage(props: {
  searchParams?: Promise<{ status?: string; priority?: string; type?: string }>
}) {
  const { searchParams } = props
  const params = (await searchParams) ?? {}
  const status = ['open', 'investigating', 'resolved', 'dismissed'].includes(params.status || '')
    ? params.status as 'open' | 'investigating' | 'resolved' | 'dismissed'
    : undefined
  const priority = ['low', 'medium', 'high', 'critical'].includes(params.priority || '')
    ? params.priority as 'low' | 'medium' | 'high' | 'critical'
    : undefined
  const investigationType = ['game_integrity', 'collusion', 'fraud', 'bonus_abuse', 'conduct'].includes(params.type || '')
    ? params.type as 'game_integrity' | 'collusion' | 'fraud' | 'bonus_abuse' | 'conduct'
    : undefined
  const filters = { status, priority, investigationType }
  const result = await listDisputes(Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)))

  const header = (
    <PageHeader
      title="Investigaciones internas"
      description="Casos de integridad, colusión, fraude o conducta con su evidencia y compensación."
      actions={<ButtonLink href="/admin/disputes/new" variant="primary" icon={<Plus aria-hidden />}>Nueva investigación</ButtonLink>}
    />
  )

  if (result.error) {
    return (
      <div>
        {header}
        <p role="alert" className="rounded-xl border border-adm-danger/30 bg-adm-danger/10 px-4 py-3 text-[13px] text-adm-fg">
          {result.error}
        </p>
      </div>
    )
  }

  const disputes = result.data!

  return (
    <div className="space-y-4">
      {header}

      <form className="grid gap-2 rounded-xl border border-adm-line bg-adm-surface p-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto] sm:items-end">
        <div className="space-y-1">
          <label htmlFor="investigation-status" className="block text-[12px] font-medium text-adm-fg-muted">Estado</label>
          <Select id="investigation-status" name="status" defaultValue={status || ''}>
            <option value="">Todos</option><option value="open">Abierta</option><option value="investigating">Investigando</option><option value="resolved">Resuelta</option><option value="dismissed">Descartada</option>
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor="investigation-priority" className="block text-[12px] font-medium text-adm-fg-muted">Prioridad</label>
          <Select id="investigation-priority" name="priority" defaultValue={priority || ''}>
            <option value="">Todas</option><option value="low">Baja</option><option value="medium">Media</option><option value="high">Alta</option><option value="critical">Crítica</option>
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor="investigation-type" className="block text-[12px] font-medium text-adm-fg-muted">Tipo</label>
          <Select id="investigation-type" name="type" defaultValue={investigationType || ''}>
            <option value="">Todos</option><option value="game_integrity">Integridad</option><option value="collusion">Colusión</option><option value="fraud">Fraude</option><option value="bonus_abuse">Abuso de bonos</option><option value="conduct">Conducta</option>
          </Select>
        </div>
        <button type="submit" className="h-10 rounded-[6px] border border-adm-line-strong bg-adm-surface px-4 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover">Filtrar</button>
      </form>

      {disputes.length === 0 ? (
        <Card><EmptyState icon={<Scale />} title="No hay investigaciones registradas." /></Card>
      ) : (
        <Card className="divide-y divide-adm-line">
          {disputes.map((d) => (
            <Link key={d.id} href={`/admin/disputes/${d.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-adm-hover/60">
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={d.status} />
                  <PriorityBadge priority={d.priority} />
                  {d.investigation_type && <Badge className="font-mono">{d.investigation_type}</Badge>}
                  {d.support_ticket_id && <span className="text-[12px] text-adm-fg-subtle">Ticket vinculado</span>}
                </div>
                <h3 className="truncate text-[14px] font-medium text-adm-fg">{d.display_reference && `${d.display_reference} · `}{d.title}</h3>
                <p className="truncate text-[13px] text-adm-fg-muted">{d.description}</p>
              </div>
              <div className="shrink-0 text-right text-[12px] text-adm-fg-subtle">
                <div>{new Date(d.created_at).toLocaleDateString('es-CO')}</div>
                {d.assigned_to && <div className="mt-1">Asignado</div>}
              </div>
              <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
            </Link>
          ))}
        </Card>
      )}
    </div>
  )
}
