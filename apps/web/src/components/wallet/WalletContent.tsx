'use client';

import Link from 'next/link'
import { useState } from 'react'
import { Gift, ReceiptText } from 'lucide-react'
import { TransferModal } from './TransferModal'
import { TransactionModal } from './TransactionModal'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { formatChips } from '@/utils/format'
import { BalancePanel } from '@/components/player/BalancePanel'
import { EmptyState, PageHeader, RowList, Section, playerButton, playerTextLink } from '@/components/player/PlayerUI'
import { TransactionRow, type PlayerTransaction } from '@/components/player/transactions'

interface WalletContentProps {
  wallet: { balance_cents?: number | null } | null;
  transactions: readonly PlayerTransaction[];
}

export function WalletContent({ wallet, transactions }: WalletContentProps) {
  const [selectedTx, setSelectedTx] = useState<PlayerTransaction | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const used = transactions.some(tx => tx.type === 'demo_recharge')
  const balance = wallet?.balance_cents
  if (typeof balance !== 'number' || !Number.isSafeInteger(balance) || balance < 0) {
    return <p role="alert">No pudimos confirmar tu saldo de fichas.</p>
  }

  const handleTxClick = (tx: PlayerTransaction) => {
    setSelectedTx(tx)
    setIsModalOpen(true)
  }

  return (
    <>
      <PageHeader title="Billetera" lead="Las fichas de Beta 1 solo sirven para jugar. No tienen valor en dinero ni se pueden cambiar por efectivo." />

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-14">
        <div className="min-w-0">
          <BalancePanel cents={balance} note={used ? 'Ya utilizaste tu única recarga de Beta 1.' : 'Tienes una recarga gratuita disponible.'}>
            <div className="grid gap-3">
              <Link href="/wallet/recharge" className={`${used ? playerButton.secondary : playerButton.primary} w-full text-center`}>
                {used ? <ReceiptText aria-hidden="true" /> : <Gift aria-hidden="true" className="hidden sm:block" />}
                {used ? 'Ver recibo de recarga' : 'Recargar fichas demo'}
              </Link>
              <TransferModal
                balance={balance} className={`${playerButton.secondary} w-full`}
                used={transactions.some(tx => tx.type === 'demo_transfer' && tx.direction === 'debit')}
              />
            </div>
          </BalancePanel>
          {!used && (
            <p className="mt-5 text-lg leading-relaxed text-text-premium">
              Puedes recibir {formatChips(BETA_CREDIT_CENTS)} fichas adicionales una sola vez durante toda la beta.
              Guarda la recarga para cuando la necesites.
            </p>
          )}
        </div>

        <Section
          id="billetera-movimientos"
          title="Movimientos"
          aside={
            <Link href="/wallet/history" className={playerTextLink}>
              Ver todo
            </Link>
          }
        >
          {transactions.length === 0 ? (
            <EmptyState
              icon={ReceiptText}
              title="Aún no tienes movimientos"
              text="Aquí verás la bienvenida, la recarga y los envíos de fichas."
            />
          ) : (
            <RowList label="Movimientos recientes">
              {transactions.map((tx) => (
                <li key={tx.id}>
                  <TransactionRow tx={tx} onSelect={handleTxClick} />
                </li>
              ))}
            </RowList>
          )}
        </Section>
      </div>

      <TransactionModal transaction={selectedTx} isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </>
  )
}
