import { getWalletHistory } from '@/app/actions/wallet'
import { AuthAlert } from '@/components/auth/AuthForm'
import { PageHeader } from '@/components/player/PlayerUI'
import { HistoryList } from './HistoryList'
import { WalletUpdates } from '@/components/wallet/wallet-updates'

export default async function WalletHistoryPage() {
  const { transactions, error, sync } = await getWalletHistory()

  return (
    <div className="max-w-3xl">
      {sync && <WalletUpdates sync={sync} />}
      <PageHeader back={{ href: '/wallet', label: 'Billetera' }} title="Historial" lead="Toca un movimiento para ver el recibo. Horarios de Colombia." />
      {error ? (
        <AuthAlert>
          <p className="font-semibold">No pudimos cargar tu historial.</p>
          <p className="mt-1">{error}</p>
        </AuthAlert>
      ) : (
        <HistoryList transactions={transactions || []} />
      )}
    </div>
  )
}
