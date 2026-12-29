import { getPendingWithdrawals } from '@/app/actions/withdrawals'
import { AlertCircle, CheckCircle2, Landmark } from 'lucide-react'
import { RequestCard } from '@/components/admin/RequestCard'
import { Badge } from '@/components/admin/ui/badge'
import { Card } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { PageHeader } from '@/components/admin/ui/page-header'
import { WithdrawalActions } from './WithdrawalActions'

export default async function AdminWithdrawalsPage(props: { searchParams?: Promise<{ q?: string }> }) {
  const { searchParams } = props
  const { q } = (await searchParams) ?? {}
  const requestId = typeof q === 'string' ? q.trim() : ''
  const result = await getPendingWithdrawals(requestId || undefined)

  const title = requestId ? 'Retiros encontrados' : 'Retiros pendientes'
  const description = requestId ? 'Consulta el estado y la referencia de la solicitud.' : 'Haz la transferencia al destino indicado y luego márcala como procesada.'

  if (result.error) {
    return (
      <div>
        <PageHeader title={title} description={description} />
        <Card>
          <EmptyState tone="danger" icon={<AlertCircle />} title={`Error al cargar retiros: ${result.error}`} />
        </Card>
      </div>
    )
  }

  const withdrawals = result.withdrawals ?? []

  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        actions={!requestId && withdrawals.length > 0 ? <Badge tone="warning" dot>{withdrawals.length} en cola</Badge> : null}
      />

      {withdrawals.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CheckCircle2 />}
            title="Sin solicitudes pendientes"
            description="Todas las transacciones han sido procesadas exitosamente."
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {withdrawals.map((wit: any) => (
            <RequestCard
              key={wit.id}
              userName={wit.userName}
              createdAt={wit.created_at}
              requestId={wit.id}
              reference={wit.display_reference}
              balanceCents={wit.userBalance}
              amountCents={wit.amount}
              amountLabel="Retiro"
              direction="debit"
              status={wit.status}
              actions={<WithdrawalActions withdrawalId={wit.id} />}
            >
              {wit.bank_info ? (
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-adm-fg">
                    <Landmark className="size-3.5 text-adm-fg-muted" aria-hidden /> Destino de la transferencia
                  </p>
                  <p className="break-all rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-2 font-mono text-[13px] leading-relaxed text-adm-fg select-all">
                    {wit.bank_info}
                  </p>
                </div>
              ) : null}
            </RequestCard>
          ))}
        </div>
      )}
    </div>
  )
}
