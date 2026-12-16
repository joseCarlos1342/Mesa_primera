'use client'

import { Reference } from '@/components/player/Reference'

import { PlayerSheet } from '@/components/player/PlayerSheet'
import { Money, StatusTag } from '@/components/player/PlayerUI'
import { formatTxDate, isCredit, transactionLabel, type PlayerTransaction } from '@/components/player/transactions'

interface TransactionModalProps {
  transaction: PlayerTransaction | null
  isOpen: boolean
  onClose: () => void
}

/** Detalle de un movimiento en hoja inferior (diálogo en escritorio). */
export function TransactionModal({ transaction, isOpen, onClose }: TransactionModalProps) {
  if (!transaction) return null

  const credit = isCredit(transaction)
  const label = transactionLabel(transaction)

  return (
    <PlayerSheet open={isOpen} onClose={onClose} title={label} description={formatTxDate(transaction.created_at)} closeLabel="Cerrar detalle">
      <div className="flex flex-wrap items-center gap-3 pb-6">
        <Money
          cents={transaction.amount_cents}
          direction={credit ? 'credit' : 'debit'}
          className="text-2xl sm:text-3xl font-medium leading-none"
        />
        <StatusTag status={transaction.status} />
      </div>

      <dl className="divide-y divide-[#8b6b2e]/30 border-y border-[#8b6b2e]/30">
        <DetailRow label="Fecha en Colombia">
          {new Date(transaction.created_at).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Bogota' })}
        </DetailRow>
        <DetailRow label="Origen">Beta 1 · Fichas demo</DetailRow>
        {typeof transaction.balance_after_cents === 'number' && (
          <DetailRow label="Saldo al confirmar">
            <Money cents={transaction.balance_after_cents} />
          </DetailRow>
        )}
        <DetailRow label="Referencia">
          <span className="break-all font-mono text-[0.95rem] text-[#d9d3bf]"><Reference code={transaction.display_reference ?? transaction.id} /></span>
        </DetailRow>
      </dl>

    </PlayerSheet>
  )
}

function DetailRow({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3.5">
      <dt className="shrink-0 text-base text-[#bdb7a6]">{label}</dt>
      <dd className="min-w-0 text-right text-lg text-text-premium">{children}</dd>
    </div>
  )
}
