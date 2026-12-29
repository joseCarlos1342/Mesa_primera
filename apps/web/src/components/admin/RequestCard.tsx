import type { ReactNode } from 'react'
import { Clock } from 'lucide-react'
import { formatAge } from '@/lib/admin-format'
import { formatCurrency } from '@/utils/format'
import { Badge } from './ui/badge'
import { Card } from './ui/card'

type RequestCardProps = {
  userName: string
  createdAt: string
  requestId: string
  reference?: string
  status: string | null
  balanceCents: number
  amountCents: number
  amountLabel: string
  /** `credit` suma al saldo (depósito); `debit` resta (retiro). */
  direction: 'credit' | 'debit'
  actions: ReactNode
  children?: ReactNode
}

function RequestStatus({ status }: { status: RequestCardProps['status'] }) {
  if (status === 'approved' || status === 'completed') return <Badge tone="success">Aprobada</Badge>
  if (status === 'rejected' || status === 'failed') return <Badge tone="danger">Rechazada</Badge>
  return <Badge tone="neutral">Estado sin confirmar</Badge>
}

/** Solo una solicitud pendiente permite proyectar el saldo y presentar acciones. */
export function RequestCard({ userName, createdAt, requestId, reference, status, balanceCents, amountCents, amountLabel, direction, actions, children }: RequestCardProps) {
  const pending = status === 'pending'
  const after = direction === 'credit' ? balanceCents + amountCents : balanceCents - amountCents
  const insufficient = pending && direction === 'debit' && after < 0

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 lg:px-5">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold text-adm-fg">@{userName}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-adm-fg-subtle">
            <span className="inline-flex items-center gap-1" title={new Date(createdAt).toLocaleString('es-CO')}>
              <Clock className="size-3" aria-hidden /> {formatAge(createdAt)}
            </span>
            <span className="font-mono">{reference ?? `ID ${requestId.slice(0, 8)}`}</span>
          </p>
        </div>
        {insufficient ? <Badge tone="danger" dot>Saldo insuficiente</Badge> : null}
      </div>

      <dl className={`mx-4 mt-4 grid divide-y divide-adm-line rounded-[6px] border border-adm-line sm:divide-x sm:divide-y-0 lg:mx-5 ${pending ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 sm:block sm:py-2.5">
          <dt className="truncate text-[12px] text-adm-fg-muted">Saldo actual</dt>
          <dd className="truncate font-mono sm:mt-0.5 text-[14px] tabular-nums text-adm-fg">{formatCurrency(balanceCents)}</dd>
        </div>
        <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 sm:block sm:py-2.5">
          <dt className="truncate text-[12px] text-adm-fg-muted">{amountLabel}</dt>
          <dd className={`truncate font-mono sm:mt-0.5 text-[14px] font-medium tabular-nums ${direction === 'credit' ? 'text-adm-success' : 'text-adm-danger'}`}>
            {direction === 'credit' ? '+' : '−'}
            {formatCurrency(amountCents)}
          </dd>
        </div>
        {pending && (
          <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 sm:block sm:py-2.5">
            <dt className="truncate text-[12px] text-adm-fg-muted">Quedaría</dt>
            <dd className={`truncate font-mono sm:mt-0.5 text-[14px] tabular-nums ${insufficient ? 'text-adm-danger' : 'text-adm-fg'}`}>{formatCurrency(after)}</dd>
          </div>
        )}
      </dl>

      {children ? <div className="px-4 pt-4 lg:px-5">{children}</div> : null}

      <div className="mt-4 flex items-center justify-end border-t border-adm-line bg-adm-surface-2 px-4 py-3 lg:px-5">
        {pending ? actions : <RequestStatus status={status} />}
      </div>
    </Card>
  )
}
