import { getDispute } from '@/app/actions/admin-disputes'
import { notFound } from 'next/navigation'
import { DisputeActions } from './dispute-actions'
import Link from 'next/link'
import { Badge, type Tone } from '@/components/admin/ui/badge'
import { Card, CardBody, CardHeader } from '@/components/admin/ui/card'
import { PageHeader } from '@/components/admin/ui/page-header'

const STATUS_TONE: Record<string, Tone> = { open: 'warning', investigating: 'info', resolved: 'success', dismissed: 'neutral' }
const PRIORITY_TONE: Record<string, Tone> = { critical: 'danger', high: 'warning', medium: 'neutral', low: 'neutral' }

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'} dot>{status}</Badge>
}

function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={PRIORITY_TONE[priority] ?? 'neutral'}>{priority}</Badge>
}

function entityLink(entity: string, id: string, targetId?: string): string {
  const query = encodeURIComponent(id)
  switch (entity) {
    case 'ledger': return `/admin/ledger?q=${query}`
    case 'deposit': return `/admin/deposits?q=${query}`
    case 'withdrawal': return `/admin/withdrawals?q=${query}`
    case 'replay': return `/admin/replays/${encodeURIComponent(targetId || id)}`
    case 'user': return `/admin/users?q=${query}`
    case 'ticket': return `/admin/support?ticket=${query}`
    case 'alert': return `/admin/server-log?q=${query}`
    default: return '#'
  }
}

export default async function DisputeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const result = await getDispute(id)

  if (result.error || !result.data) return notFound()

  const dispute = result.data

  const isClosed = dispute.status === 'resolved' || dispute.status === 'dismissed'

  const facts: Array<[string, React.ReactNode]> = [
    ...(dispute.investigation_type ? [['Tipo', <span key="t" className="font-mono">{dispute.investigation_type}</span>] as [string, React.ReactNode]] : []),
    ...(dispute.source ? [['Origen', dispute.source] as [string, React.ReactNode]] : []),
    ...(dispute.game_id ? [['Partida terminada', <span key="g" className="break-all font-mono text-[12px]">{dispute.game_id}</span>] as [string, React.ReactNode]] : []),
    ...(dispute.room_id ? [['Sala', <span key="r" className="break-all font-mono text-[12px]">{dispute.room_id}</span>] as [string, React.ReactNode]] : []),
    ['Creada', new Date(dispute.created_at).toLocaleString('es-CO')],
    ...(dispute.resolved_at ? [['Cerrada', new Date(dispute.resolved_at).toLocaleString('es-CO')] as [string, React.ReactNode]] : []),
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title={[dispute.display_reference, dispute.title].filter(Boolean).join(" · ")}
        actions={<div className="flex gap-1.5"><StatusBadge status={dispute.status} /><PriorityBadge priority={dispute.priority} /></div>}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card>
            <CardHeader title="Descripción" />
            <CardBody><p className="whitespace-pre-wrap text-[14px] leading-relaxed text-adm-fg">{dispute.description || '—'}</p></CardBody>
          </Card>

          {dispute.evidence_snapshot.length > 0 && (
            <Card>
              <CardHeader title={`Evidencia vinculada (${dispute.evidence_snapshot.length})`} className="pb-3" />
              <ul className="divide-y divide-adm-line border-t border-adm-line">
                {dispute.evidence_snapshot.map((ev, i) => (
                  <li key={i}>
                    <Link href={entityLink(ev.entity, ev.entity_id, ev.target_id)} className="flex items-center gap-3 px-4 py-2.5 text-[13px] transition-colors hover:bg-adm-hover/60">
                      <Badge className="w-20 justify-center font-mono">{ev.entity}</Badge>
                      <span className="truncate text-adm-fg">{ev.label}</span>
                      <span className="ml-auto truncate font-mono text-[12px] text-adm-fg-subtle">{ev.entity_id}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {dispute.resolution_notes && (
            <Card>
              <CardHeader title={dispute.status === 'dismissed' ? 'Razón de descarte' : 'Notas de resolución'} />
              <CardBody><p className="whitespace-pre-wrap text-[14px] text-adm-fg">{dispute.resolution_notes}</p></CardBody>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <dl className="divide-y divide-adm-line text-[13px]">
              {facts.map(([label, value]) => (
                <div key={label} className="flex items-start justify-between gap-3 px-4 py-2.5">
                  <dt className="shrink-0 text-adm-fg-muted">{label}</dt>
                  <dd className="min-w-0 text-right text-adm-fg">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>

          {dispute.support_ticket_id && (
            <Card>
              <CardHeader title="Ticket de soporte vinculado" />
              <CardBody className="pt-2">
                <Link href={`/admin/support?ticket=${encodeURIComponent(dispute.support_ticket_id)}`} className="break-all font-mono text-[13px] text-adm-accent hover:underline">
                  {dispute.support_ticket_id}
                </Link>
              </CardBody>
            </Card>
          )}

          {dispute.compensation_status && (
            <Card className="border-adm-warning/40">
              <CardHeader title={`Compensación ${dispute.compensation_status}`} />
              <CardBody className="space-y-2 text-[13px]">
                <dl className="space-y-1.5">
                  <div className="flex justify-between gap-3"><dt className="text-adm-fg-muted">Beneficiario</dt><dd className="truncate font-mono text-adm-fg">{dispute.compensation_user_id}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-adm-fg-muted">Monto</dt><dd className="font-mono text-adm-fg">{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format((dispute.compensation_amount_cents ?? 0) / 100)}</dd></div>
                </dl>
                {dispute.compensation_reason && <p className="text-adm-fg-muted">{dispute.compensation_reason}</p>}
                {dispute.compensation_ledger_id && <Link href={`/admin/ledger?q=${encodeURIComponent(dispute.compensation_ledger_id)}`} className="inline-block font-medium text-adm-accent hover:underline">{dispute.compensation_reference && `${dispute.compensation_reference} · `}Ver movimiento en ledger</Link>}
              </CardBody>
            </Card>
          )}
        </div>
      </div>

      {/* Actions */}
      {!isClosed && <DisputeActions
        disputeId={dispute.id}
        status={dispute.status}
        compensationStatus={dispute.compensation_status}
        subjectUserIds={dispute.subject_user_ids}
        compensationUserId={dispute.compensation_user_id}
        compensationAmountCents={dispute.compensation_amount_cents}
        compensationReason={dispute.compensation_reason}
      />}
    </div>
  )
}
