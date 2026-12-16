import Link from 'next/link'
import { ArrowLeft, ExternalLink, Landmark } from 'lucide-react'
import { getAdminRecoveryRefunds } from '@/app/actions/admin-recovery'
import { formatAdminChips } from '@/lib/admin-format'
import { RefundReconciliation } from './RefundReconciliation'

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  completed: 'Completado',
  failed: 'Fallido',
}

export default async function RecoveryRefundsPage({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = await params
  const refunds = await getAdminRecoveryRefunds(gameId)

  return (
    <div className="space-y-6">
      <header className="border-b border-adm-line pb-6">
        <Link href="/admin/recovery" className="inline-flex items-center gap-2 text-xs font-medium text-adm-fg-muted hover:text-adm-fg"><ArrowLeft className="size-3" /> Volver a recovery</Link>
        <div className="mt-4 flex items-center gap-4">
          <div className="flex size-12 items-center justify-center rounded-xl border border-adm-line bg-adm-surface-2"><Landmark className="size-5 text-adm-fg-muted" /></div>
          <div><h1 className="text-2xl font-semibold tracking-tight text-adm-fg">Refunds del incidente</h1><p className="mt-1 font-mono text-xs text-adm-fg-muted">Juego {gameId}</p></div>
        </div>
      </header>
      <section className="overflow-x-auto rounded-xl border border-adm-line bg-adm-surface">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-adm-line text-[12px] font-semibold text-adm-fg-subtle"><tr><th className="px-5 py-4">Jugador</th><th className="px-5 py-4">Monto</th><th className="px-5 py-4">Estado</th><th className="px-5 py-4">Auditoría</th></tr></thead>
          <tbody>{refunds.map((refund) => <tr key={refund.refundId} className="border-b border-adm-line last:border-0"><td className="px-5 py-4"><Link href={`/admin/ledger/${refund.userId}`} className="inline-flex items-center gap-2 text-[13px] font-medium text-adm-accent hover:underline">Historial del jugador <ExternalLink className="size-3" /></Link></td><td className="px-5 py-4 font-mono tabular-nums text-adm-fg">{formatAdminChips(refund.amountCents)}</td><td className="px-5 py-4"><span className={refund.status === 'completed' ? 'text-adm-success' : 'text-warning text-adm-warning'}>{STATUS_LABEL[refund.status]}</span></td><td className="px-5 py-4">{refund.ledgerId ? <Link href={`/admin/ledger?q=${encodeURIComponent(refund.ledgerId)}`} className="inline-flex items-center gap-2 text-[13px] font-medium text-adm-accent hover:underline">{refund.display_reference ?? 'Movimiento ledger'} <ExternalLink className="size-3" /></Link> : <><span className="text-adm-fg-subtle">Sin movimiento registrado</span><div className="mt-3"><RefundReconciliation refundId={refund.refundId} /></div></>}</td></tr>)}</tbody>
        </table>
      </section>
    </div>
  )
}
