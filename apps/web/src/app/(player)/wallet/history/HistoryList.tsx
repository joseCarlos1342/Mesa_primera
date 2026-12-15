'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ReceiptText } from 'lucide-react'
import { TransactionModal } from '@/components/wallet/TransactionModal'
import { EmptyState, RowList, playerButton } from '@/components/player/PlayerUI'
import { TransactionRow, type PlayerTransaction } from '@/components/player/transactions'

const monthFormat = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'America/Bogota' })

function monthKey(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'Sin fecha' : monthFormat.format(date)
}

/** Abonos de la beta agrupados por mes. */
export function HistoryList({ transactions }: { transactions: readonly PlayerTransaction[] }) {
  const [selectedTx, setSelectedTx] = useState<PlayerTransaction | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)

  const groups = useMemo(() => {
    const map = new Map<string, PlayerTransaction[]>()
    for (const tx of transactions) {
      const key = monthKey(tx.created_at)
      map.set(key, [...(map.get(key) ?? []), tx])
    }
    return Array.from(map.entries())
  }, [transactions])

  const handleTxClick = (tx: PlayerTransaction) => {
    setSelectedTx(tx)
    setIsModalOpen(true)
  }

  if (transactions.length === 0) {
    return (
      <EmptyState
        icon={ReceiptText}
        title="Aún no tienes movimientos"
        text="Aquí aparecerán tus abonos de fichas demo."
        action={
          <Link href="/wallet" className={`${playerButton.secondary} w-full`}>
            Volver a la billetera
          </Link>
        }
      />
    )
  }

  return (
    <>
      <div className="space-y-8">
        {groups.map(([month, items]) => (
          <section key={month} aria-label={month}>
            <h2 className="border-b border-[#8b6b2e]/45 pb-2 font-display text-[1.375rem] font-bold text-text-premium first-letter:uppercase">
              {month}
            </h2>
            <RowList>
              {items.map((tx) => (
                <li key={tx.id}>
                  <TransactionRow tx={tx} onSelect={handleTxClick} />
                </li>
              ))}
            </RowList>
          </section>
        ))}
      </div>

      <TransactionModal transaction={selectedTx} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </>
  )
}
