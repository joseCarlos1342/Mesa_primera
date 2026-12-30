import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { PlayerDashboard } from '../PlayerDashboard'
import { getWalletData } from '@/app/actions/wallet'

jest.mock('@/app/actions/support', () => ({ createSupportIssue: jest.fn() }))

jest.mock('@/app/actions/wallet', () => ({
  getWalletData: jest.fn(),
}))

jest.mock('../../wallet/wallet-updates', () => ({
  WalletUpdates: ({ sync, onBalanceChange }: { sync: { updatedAt: string }; onBalanceChange?: () => void }) => (
    <button type="button" onClick={onBalanceChange}>{sync.updatedAt}</button>
  ),
}))

jest.mock('../../wallet/TransactionModal', () => ({
  TransactionModal: ({ isOpen, transaction, onClose }: { isOpen: boolean; transaction: { id?: string } | null; onClose: () => void }) => (
    <div data-testid="transaction-modal">
      <span>open:{String(isOpen)}</span>
      <span>tx:{transaction?.id ?? 'none'}</span>
      <button type="button" onClick={onClose}>cerrar modal</button>
    </div>
  ),
}))

const mockGetWalletData = getWalletData as jest.MockedFunction<typeof getWalletData>

const initialData = {
  sync: { userId: 'user-1', updatedAt: 'revisión del inicio' },
  wallet: { balance_cents: 125000 },
  transactions: [
    { id: 'tx-1', type: 'demo_welcome', status: 'completed', amount_cents: 50000, created_at: '2025-01-01T10:00:00.000Z' },
    { id: 'tx-2', type: 'win', status: 'pending', amount_cents: 80000, created_at: '2025-01-02T10:00:00.000Z' },
    { id: 'tx-3', type: 'bet', status: 'failed', amount_cents: 20000, created_at: '2025-01-03T10:00:00.000Z' },
    { id: 'tx-4', type: 'refund', status: 'completed', amount_cents: 10000, created_at: '2025-01-04T10:00:00.000Z' },
  ],
}

describe('PlayerDashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('mantiene el saldo confirmado si la lista de movimientos está ausente', async () => {
    mockGetWalletData.mockResolvedValueOnce({ wallet: { balance_cents: 125000 } } as never)
    render(<PlayerDashboard />)
    expect(await screen.findByText('1.250')).toBeInTheDocument()
    expect(screen.getByText(/aún no tienes movimientos/i)).toBeInTheDocument()
  })

  it('prioriza datos nuevos del servidor frente a una consulta pendiente', async () => {
    let finish = () => {}
    mockGetWalletData.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ error: 'consulta antigua' })
    }))
    const { rerender } = render(<PlayerDashboard />)
    expect(screen.getByTestId('dashboard-loading')).toBeInTheDocument()
    rerender(<PlayerDashboard initialData={initialData} />)
    await act(async () => { finish() })
    expect(screen.getByText('1.250')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-loading')).not.toBeInTheDocument()
    rerender(<PlayerDashboard initialData={{ ...initialData, wallet: { balance_cents: 250000 } }} />)
    expect(screen.getByText('2.500')).toBeInTheDocument()
  })

  it('renderiza saldo, accesos rápidos y últimos movimientos con datos iniciales', () => {
    render(<PlayerDashboard initialData={initialData} />)

    expect(screen.getByText('Tus fichas demo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ver límites de la beta' })).toHaveAttribute('href', '/rules#tiempo-y-dinero')
    fireEvent.click(screen.getByRole('button', { name: 'Contar un problema' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Inicio')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.getByText('1.250')).toBeInTheDocument()
    // Datos iniciales válidos: no se repite la petición.
    expect(mockGetWalletData).not.toHaveBeenCalled()
    expect(screen.getByText('revisión del inicio')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /jugar ahora/i })).toHaveAttribute('href', '/lobby')
    expect(screen.getByRole('link', { name: /recargar fichas demo/i })).toHaveAttribute('href', '/wallet/recharge')
    expect(screen.queryByRole('link', { name: /retirar/i })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /estadísticas/i })).toHaveAttribute('href', '/stats')
    expect(screen.getByRole('link', { name: /ver todo/i })).toHaveAttribute('href', '/wallet/history')
    // Solo los 3 movimientos más recientes.
    expect(screen.getByText('Bienvenida a Beta 1')).toBeInTheDocument()
    expect(screen.getByText('Ganancia en mesa')).toBeInTheDocument()
    expect(screen.getByText('Apuesta')).toBeInTheDocument()
    expect(screen.queryByText('Reembolso')).not.toBeInTheDocument()
    expect(screen.queryByText(/aún no tienes movimientos/i)).not.toBeInTheDocument()
  })

  it('muestra las estadísticas del jugador cuando se entregan', () => {
    render(
      <PlayerDashboard
        initialData={initialData}
        stats={{ games_played: 12, games_won: 7, current_streak: 3 }}
      />,
    )
    expect(screen.getByText('Partidas')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('muestra invitación a jugar cuando no hay estadísticas', () => {
    render(<PlayerDashboard initialData={initialData} stats={null} />)
    expect(screen.getByText(/juega tu primera partida/i)).toBeInTheDocument()
  })

  it('abre el modal de transacción al hacer click en un movimiento', () => {
    render(<PlayerDashboard initialData={initialData} />)

    fireEvent.click(screen.getByText('Bienvenida a Beta 1'))

    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('open:true')
    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('tx:tx-1')

    fireEvent.click(screen.getByRole('button', { name: /cerrar modal/i }))
    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('open:false')
  })

  it('muestra estado vacío cuando no hay transacciones', () => {
    render(<PlayerDashboard initialData={{ wallet: { balance_cents: 0 }, transactions: [] }} />)

    expect(screen.getByText(/aún no tienes movimientos/i)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /recargar fichas demo/i }).length).toBeGreaterThanOrEqual(1)
  })

  it('carga datos con getWalletData cuando no recibe initialData y sale del loading', async () => {
    mockGetWalletData.mockResolvedValue(initialData as never)
    render(<PlayerDashboard />)

    expect(screen.getByTestId('dashboard-loading')).toBeInTheDocument()
    // Durante la carga no se muestra ningún importe (el antiguo "$ 0" ficticio).
    expect(screen.queryByText('$')).not.toBeInTheDocument()
    expect(screen.queryByText(/aún no tienes movimientos/i)).not.toBeInTheDocument()

    await waitFor(() => {
      expect(mockGetWalletData).toHaveBeenCalledTimes(1)
      expect(screen.getByText('Bienvenida a Beta 1')).toBeInTheDocument()
    })
  })

  it('vuelve a consultar saldo y recibos tras recuperarse de un fallo inicial', async () => {
    mockGetWalletData.mockRejectedValueOnce(new Error('sin red')).mockResolvedValueOnce(initialData as never)
      .mockResolvedValueOnce({
        wallet: { balance_cents: 150000 },
        transactions: [
          { id: 'tx-5', type: 'refund', status: 'completed', amount_cents: 25000, created_at: '2025-01-05T10:00:00.000Z' },
          ...initialData.transactions,
        ],
        sync: { ...initialData.sync, updatedAt: 'revisión posterior' },
      } as never)
    render(<PlayerDashboard />)
    fireEvent.click(await screen.findByRole('button', { name: /reintentar/i }))
    const refresh = await screen.findByText(initialData.sync.updatedAt)
    expect(screen.getByText('1.250')).toBeVisible()
    expect(screen.queryByText('Reembolso')).toBeNull()
    fireEvent.click(refresh)
    expect(await screen.findByText('revisión posterior')).toBeInTheDocument()
    expect(screen.getByText('1.500')).toBeVisible()
    fireEvent.click(screen.getByText('Reembolso'))
    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('tx:tx-5')
    expect(mockGetWalletData).toHaveBeenCalledTimes(3)
  })

  it('trata el cero real con lista vacía como éxito', () => {
    render(<PlayerDashboard initialData={{ wallet: { balance_cents: 0 }, transactions: [] }} />)

    expect(screen.getByText('Tus fichas demo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ver límites de la beta' })).toHaveAttribute('href', '/rules#tiempo-y-dinero')
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getByText(/aún no tienes movimientos/i)).toBeInTheDocument()
  })

  it('descarta el reintento en vuelo si el servidor ya confirmó una pausa', async () => {
    let finish = () => {}
    mockGetWalletData.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(initialData as never)
    }))
    const { rerender } = render(<PlayerDashboard initialAccessError="Consulta fallida" />)
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    rerender(<PlayerDashboard initialAccessError="Beta 1 en pausa" />)
    await act(async () => { finish() })
    expect(screen.getByRole('alert')).toHaveTextContent('Beta 1 en pausa')
    expect(screen.queryByRole('link', { name: /jugar ahora/i })).not.toBeInTheDocument()
  })

  it('explica la pausa sin repetir la consulta y permite volver a comprobar el acceso', async () => {
    mockGetWalletData
      .mockResolvedValueOnce({ betaAccessDenied: true, error: 'La campaña sigue en pausa.' })
      .mockResolvedValueOnce(initialData as never)
    render(<PlayerDashboard initialAccessError="La Beta 1 no está activa." />)
    expect(screen.getByRole('alert')).toHaveTextContent('La Beta 1 no está activa.')
    expect(screen.queryByRole('link', { name: /jugar ahora/i })).not.toBeInTheDocument()
    expect(mockGetWalletData).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('La campaña sigue en pausa.')
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    expect(await screen.findByRole('link', { name: /jugar ahora/i })).toBeInTheDocument()
    expect(mockGetWalletData).toHaveBeenCalledTimes(2)
  })

  it('muestra error y Reintentar si getWalletData devuelve error', async () => {
    mockGetWalletData.mockResolvedValue({ error: 'fallo' } as never)
    render(<PlayerDashboard />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(screen.queryByText('$')).not.toBeInTheDocument()
    expect(screen.queryByText(/aún no tienes movimientos/i)).not.toBeInTheDocument()
  })

  it('muestra error y Reintentar si la consulta lanza una excepción', async () => {
    mockGetWalletData.mockRejectedValue(new Error('sin red'))
    render(<PlayerDashboard />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(screen.queryByText('$')).not.toBeInTheDocument()
  })

  it('no muestra importe si el saldo falta o no es un número válido', async () => {
    mockGetWalletData.mockResolvedValue({ wallet: {}, transactions: [] } as never)
    render(<PlayerDashboard initialData={{ wallet: { balance_cents: null }, transactions: [] }} />)

    expect(screen.queryByText('$')).not.toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
  })

  it('reintenta manualmente y muestra los datos cuando la segunda respuesta es válida', async () => {
    mockGetWalletData.mockRejectedValueOnce(new Error('sin red')).mockResolvedValueOnce(initialData as never)
    render(<PlayerDashboard />)

    fireEvent.click(await screen.findByRole('button', { name: /reintentar/i }))

    expect(await screen.findByText('1.250')).toBeInTheDocument()
    expect(mockGetWalletData).toHaveBeenCalledTimes(2)
  })

  it('no lanza dos peticiones al pulsar Reintentar dos veces', async () => {
    mockGetWalletData.mockRejectedValueOnce(new Error('sin red'))
    render(<PlayerDashboard />)

    const retry = await screen.findByRole('button', { name: /reintentar/i })
    let resolveRetry: (value: Awaited<ReturnType<typeof getWalletData>>) => void = () => {}
    mockGetWalletData.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))

    await act(async () => {
      fireEvent.click(retry)
      fireEvent.click(retry)
    })

    expect(mockGetWalletData).toHaveBeenCalledTimes(2)
    await act(async () => { resolveRetry(initialData as never) })
    expect(await screen.findByText('1.250')).toBeInTheDocument()
  })

  it('ignora una respuesta tardía después de desmontar', async () => {
    let resolveRequest!: (value: Awaited<ReturnType<typeof getWalletData>>) => void
    mockGetWalletData.mockImplementationOnce(() => new Promise((resolve) => { resolveRequest = resolve }))
    const readWallet = jest.fn(() => initialData.wallet)
    const response = { ...initialData, get wallet() { return readWallet() } }

    const { unmount } = render(<PlayerDashboard />)
    expect(mockGetWalletData).toHaveBeenCalledTimes(1)
    unmount()
    await act(async () => { resolveRequest(response as never) })

    expect(readWallet).not.toHaveBeenCalled()
  })
})

it('recuerda la recarga aunque haya tres envíos más recientes', () => {
  const transactions = initialData.transactions.map((tx, i) => ({
    ...tx, type: i === 3 ? 'demo_recharge' : 'demo_transfer', direction: 'credit',
  }))
  render(<PlayerDashboard initialData={{ ...initialData, transactions }} />)
  expect(screen.getByRole('link', { name: /ver recibo de recarga/i })).toBeInTheDocument()
  expect(screen.getAllByText('Fichas recibidas')).toHaveLength(3)
})
