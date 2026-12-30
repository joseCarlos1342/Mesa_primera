import { getWalletData } from '@/app/actions/wallet'
import { betaEndPanel } from '@/components/player/beta-end'
import { PageHeader } from '@/components/player/PlayerUI'
import { RechargePanel } from '@/components/wallet/RechargePanel'
import { WalletUpdates } from '@/components/wallet/wallet-updates'

export default async function RechargePage() {
  const { wallet, transactions, error, sync } = await getWalletData()
  const previous = transactions?.find(tx => tx.type === 'demo_recharge')
  if (error || !wallet) {
    const panel = await betaEndPanel()
    if (panel) return panel
  }
  return (
    <div className="max-w-xl">
      {sync && !previous && <WalletUpdates sync={sync} />}
      <PageHeader
        title="Recarga gratuita"
        back={{ href: '/wallet', label: 'Billetera' }}
        lead="Las fichas de Beta 1 solo sirven para jugar durante la prueba. No tienen valor en dinero."
      />
      {error || !wallet || !transactions ? (
        <p role="alert" className="text-lg text-text-premium">{error || 'No pudimos confirmar tus movimientos.'}</p>
      ) : (
        <RechargePanel
          currentBalance={wallet.balance_cents}
          previous={previous && { id: previous.id, display_reference: previous.display_reference, balanceAfter: previous.balance_after_cents }}
        />
      )}
    </div>
  )
}
