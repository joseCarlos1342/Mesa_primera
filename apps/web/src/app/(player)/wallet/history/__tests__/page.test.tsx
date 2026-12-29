import { render, screen } from '@testing-library/react'
import WalletHistoryPage from '../page'
import { getWalletHistory } from '@/app/actions/wallet'

jest.mock('@/app/actions/wallet', () => ({
  getWalletHistory: jest.fn(),
}))

jest.mock('@/components/wallet/wallet-updates', () => ({
  WalletUpdates: ({ sync }: { sync: { movementId: string } }) => <span>{sync.movementId}</span>,
}))

jest.mock('../HistoryList', () => ({
  HistoryList: ({ transactions }: { transactions: unknown[] }) => (
    <div data-testid="history-list">Movimientos: {transactions.length}</div>
  ),
}))

const mockGetWalletHistory = getWalletHistory as jest.MockedFunction<typeof getWalletHistory>

describe('WalletHistoryPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('renderiza el historial y el enlace de retorno a la billetera', async () => {
    mockGetWalletHistory.mockResolvedValue({
      transactions: [{ id: 'tx-1' }, { id: 'tx-2' }],
      sync: { userId: 'user-1', movementId: 'tx-1' },
    } as never)

    render(await WalletHistoryPage())

    expect(screen.getByRole('heading', { name: 'Historial' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /billetera/i })).toHaveAttribute('href', '/wallet')
    expect(screen.getByTestId('history-list')).toHaveTextContent('Movimientos: 2')
    expect(screen.getByText('tx-1')).toBeInTheDocument()
  })

  it('usa una lista vacía cuando la acción no devuelve transacciones', async () => {
    mockGetWalletHistory.mockResolvedValue({
      transactions: undefined,
    } as never)

    render(await WalletHistoryPage())

    expect(screen.getByTestId('history-list')).toHaveTextContent('Movimientos: 0')
  })

  it('muestra una alerta de error sin renderizar el historial', async () => {
    mockGetWalletHistory.mockResolvedValue({ error: 'No se pudo cargar el historial' } as never)

    render(await WalletHistoryPage())

    expect(screen.getByText(/no pudimos cargar tu historial/i)).toBeInTheDocument()
    expect(screen.getByText('No se pudo cargar el historial')).toBeInTheDocument()
    expect(screen.queryByTestId('history-list')).not.toBeInTheDocument()
  })
})
