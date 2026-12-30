import { getWalletData } from '@/app/actions/wallet'
import { betaEndPanel } from '@/components/player/beta-end'
import { WalletContent } from '@/components/wallet/WalletContent'
import { WalletUpdates } from '@/components/wallet/wallet-updates'
import { AuthAlert } from '@/components/auth/AuthForm'
import { PageHeader } from '@/components/player/PlayerUI'

export default async function WalletPage() {
  const { wallet, transactions, error, sync } = await getWalletData()

  if (error || !wallet) {
    const panel = await betaEndPanel()
    if (panel) return panel
    return (
      <div className="max-w-xl">
        <PageHeader title="Billetera" />
        <AuthAlert>
          <p className="font-semibold">No pudimos cargar tu billetera.</p>
          <p className="mt-1">{error}</p>
          <p className="mt-1">Revisa tu conexión y vuelve a abrir esta pantalla.</p>
        </AuthAlert>
      </div>
    )
  }

  return (
    <>
      {sync && <WalletUpdates sync={sync} />}
      <WalletContent wallet={wallet} transactions={transactions || []} />
    </>
  )
}
