import { act, fireEvent, render, screen } from '@testing-library/react'

import { WalletContent } from '../WalletContent'

const routerRefresh = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: routerRefresh }),
}))

jest.mock('../TransactionModal', () => ({
  TransactionModal: ({ isOpen, transaction, onClose }: { isOpen: boolean; transaction: { id?: string } | null; onClose: () => void }) => (
    <div data-testid="transaction-modal">
      <span>open:{String(isOpen)}</span>
      <span>tx:{transaction?.id ?? 'none'}</span>
      <button type="button" onClick={onClose}>cerrar tx modal</button>
    </div>
  ),
}))

jest.mock('../TransferModal', () => ({
  TransferModal: ({ isOpen, currentBalance, onClose, senderId }: { senderId: string; isOpen: boolean; currentBalance: number; onClose: () => void }) => (
    <div data-testid="transfer-modal">
      <span>open:{String(isOpen)}</span>
      <span>balance:{currentBalance}</span>
      <span>sender:{senderId}</span>
      <button type="button" onClick={onClose}>cerrar transfer modal</button>
    </div>
  ),
}))

const mockChannel = {
  on: jest.fn().mockReturnThis(),
  subscribe: jest.fn().mockReturnThis(),
}
const mockTable = {
  select: jest.fn().mockReturnThis(),
  eq: jest.fn().mockReturnThis(),
  abortSignal: jest.fn().mockReturnThis(),
  maybeSingle: jest.fn(),
}
const mockDb = {
  channel: jest.fn(() => mockChannel),
  removeChannel: jest.fn(),
  from: jest.fn(() => mockTable),
}
jest.mock('@/utils/supabase/client', () => ({ createClient: () => mockDb }))

const wallet = { user_id: 'user-1', balance_cents: 275000 }
const transactions = [
  { id: 'w1', type: 'deposit', direction: 'credit', status: 'completed', amount_cents: 50000, created_at: '2025-01-01T10:00:00.000Z' },
  { id: 'w2', type: 'withdrawal', direction: 'debit', status: 'pending', amount_cents: 20000, created_at: '2025-01-02T10:00:00.000Z' },
  { id: 'w3', type: 'transfer', direction: 'credit', status: 'failed', amount_cents: 10000, created_at: '2025-01-03T10:00:00.000Z' },
]

describe('WalletContent', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('actualiza solo la billetera abierta, recupera el foco y descarta avisos de una sesión anterior', () => {
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { unmount } = render(<WalletContent wallet={wallet} transactions={[]} />)
    expect(mockChannel.on).toHaveBeenCalledWith('postgres_changes', {
      schema: 'public', table: 'wallets', event: 'UPDATE', filter: 'user_id=eq.user-1',
    }, expect.any(Function))
    const notify = mockChannel.on.mock.calls[0][2]
    notify()
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(true)
    notify()
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(routerRefresh).toHaveBeenCalledTimes(2)
    fireEvent(window, new Event('online'))
    expect(routerRefresh).toHaveBeenCalledTimes(3)
    unmount()
    notify()
    fireEvent(document, new Event('visibilitychange'))
    fireEvent(window, new Event('online'))
    expect(routerRefresh).toHaveBeenCalledTimes(3)
    expect(mockDb.removeChannel).toHaveBeenCalledWith(mockChannel)
  })

  it('recupera el historial tras una lectura fallida aunque el saldo vuelva al anterior', async () => {
    jest.useFakeTimers()
    mockTable.maybeSingle.mockRejectedValueOnce(new Error('red'))
      .mockResolvedValueOnce({ data: { ...wallet, updated_at: '2026-12-29T10:01:00Z' } })
    render(<WalletContent wallet={{ ...wallet, updated_at: '2026-12-29T10:00:00Z' }} transactions={[]} />)
    await act(async () => { mockChannel.subscribe.mock.calls[0][0]('SUBSCRIBED') })
    await act(async () => { await jest.advanceTimersByTimeAsync(16000) })
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    expect(mockTable.maybeSingle).toHaveBeenCalledTimes(2)
  })

  it('consulta el saldo y la revisión al perder el canal y evita sondeos simultáneos o en segundo plano', async () => {
    jest.useFakeTimers()
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const pending = Promise.withResolvers<{ data: { balance_cents: number } }>()
    mockTable.maybeSingle.mockResolvedValueOnce({ data: { balance_cents: 275000 } })
      .mockRejectedValueOnce(new Error('red')).mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: { balance_cents: 375000 } }).mockReturnValueOnce(pending.promise)
    const { unmount } = render(<WalletContent wallet={wallet} transactions={[]} />)
    const status = mockChannel.subscribe.mock.calls[0][0]
    const tick = () => act(async () => { await jest.advanceTimersByTimeAsync(8000) })
    await act(async () => { status('SUBSCRIBED') })
    await tick()
    expect(mockDb.from).toHaveBeenCalledTimes(1)
    expect(mockDb.from).toHaveBeenCalledWith('wallets')
    expect(mockTable.select).toHaveBeenCalledWith('balance_cents,updated_at')
    expect(mockTable.eq).toHaveBeenCalledWith('user_id', 'user-1')
    status('CHANNEL_ERROR')
    hidden.mockReturnValue(true)
    await tick()
    expect(mockDb.from).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue(false)
    await tick()
    await tick()
    expect(routerRefresh).not.toHaveBeenCalled()
    await tick()
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    await tick()
    await tick()
    expect(mockDb.from).toHaveBeenCalledTimes(5)
    unmount()
    await act(async () => { pending.resolve({ data: { balance_cents: 0 } }) })
    await tick()
    expect(mockDb.from).toHaveBeenCalledTimes(5)
    expect(routerRefresh).toHaveBeenCalledTimes(1)
  })

  it('renderiza encabezado, saldo, carga rápida y acciones principales', () => {
    render(<WalletContent wallet={wallet} transactions={transactions} />)

    expect(screen.getByRole('heading', { name: 'Billetera' })).toBeInTheDocument()
    expect(screen.getByText('Tu saldo')).toBeInTheDocument()
    expect(screen.getByText('2.750')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /cargar saldo/i })).toHaveAttribute('href', '/wallet/deposit')
    expect(screen.getByRole('link', { name: /retirar/i })).toHaveAttribute('href', '/wallet/withdraw')
    expect(screen.getByRole('button', { name: /transferir/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /ver todo/i })).toHaveAttribute('href', '/wallet/history')
    expect(screen.getByText('Carga rápida')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /otro monto/i })).toHaveAttribute('href', '/wallet/deposit')
    expect(screen.getByRole('link', { name: 'Cargar $50.000' })).toHaveAttribute('href', '/wallet/deposit?amount=50000')
  })

  it('renderiza estado vacío cuando no hay movimientos', () => {
    render(<WalletContent wallet={null} transactions={[]} />)

    expect(screen.getByRole('button', { name: /transferir/i })).toBeDisabled()
    expect(screen.getByText(/aún no tienes movimientos/i)).toBeInTheDocument()
  })

  it('abre el modal de transacción al hacer click en un movimiento', () => {
    render(<WalletContent wallet={wallet} transactions={transactions} />)

    fireEvent.click(screen.getByText('Carga de saldo'))

    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('open:true')
    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('tx:w1')

    fireEvent.click(screen.getByRole('button', { name: /cerrar tx modal/i }))
    expect(screen.getByTestId('transaction-modal')).toHaveTextContent('open:false')
  })

  it('abre y cierra el modal de transferencias refrescando la ruta', () => {
    render(<WalletContent wallet={wallet} transactions={transactions} />)

    fireEvent.click(screen.getByRole('button', { name: /transferir/i }))

    expect(screen.getByTestId('transfer-modal')).toHaveTextContent('open:true')
    expect(screen.getByTestId('transfer-modal')).toHaveTextContent('balance:275000')
    expect(screen.getByTestId('transfer-modal')).toHaveTextContent('sender:user-1')

    fireEvent.click(screen.getByRole('button', { name: /cerrar transfer modal/i }))
    expect(screen.getByTestId('transfer-modal')).toHaveTextContent('open:false')
    expect(routerRefresh).toHaveBeenCalledTimes(1)
  })

  it('renderiza etiquetas de tipos y estados (solo no completados muestran tag)', () => {
    render(<WalletContent wallet={wallet} transactions={transactions} />)

    expect(screen.getByText('Carga de saldo')).toBeInTheDocument()
    expect(screen.getByText('Retiro')).toBeInTheDocument()
    expect(screen.getByText('Transferencia recibida')).toBeInTheDocument()
    expect(screen.getByText('En revisión')).toBeInTheDocument()
    expect(screen.getByText('Rechazado')).toBeInTheDocument()
    // El depósito completado no muestra etiqueta de estado.
    expect(screen.queryByText('Completado')).not.toBeInTheDocument()
  })

  it('distingue variantes de movimiento y usa cero para monto ausente', () => {
    render(
      <WalletContent
        wallet={wallet}
        transactions={[
          { id: 'refund', type: 'refund', direction: 'credit', status: 'completed', amount_cents: 2500, created_at: '2025-01-04T10:00:00.000Z' },
          { id: 'sent-transfer', type: 'transfer', direction: 'debit', status: 'pending', amount_cents: 1000, created_at: '2025-01-05T10:00:00.000Z' },
          { id: 'adjustment', type: 'admin_adjustment', direction: 'credit', status: 'completed', amount_cents: 0, created_at: '2025-01-06T10:00:00.000Z' },
          { id: 'unknown', type: 'bonus', direction: 'debit', status: 'failed', amount_cents: null, created_at: '2025-01-07T10:00:00.000Z' },
        ]}
      />,
    )

    expect(screen.getByText('Reembolso')).toBeInTheDocument()
    expect(screen.getByText('Transferencia enviada')).toBeInTheDocument()
    expect(screen.getByText('Ajuste de saldo')).toBeInTheDocument()
    expect(screen.getByText('Bono')).toBeInTheDocument()
    // bonus débito con monto nulo → −$0
    const monies = screen.getAllByTestId('money')
    expect(monies.some((m) => m.textContent === '\u2212$0')).toBe(true)
  })
  it('revalida en el siguiente intervalo si recupera el canal con una consulta pendiente', async () => {
    jest.useFakeTimers()
    const pending = Promise.withResolvers<{ data: { balance_cents: number } }>()
    mockTable.maybeSingle.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: { balance_cents: wallet.balance_cents } })
    const { unmount } = render(<WalletContent wallet={wallet} transactions={[]} />)
    const status = mockChannel.subscribe.mock.calls[0][0]
    await act(async () => {
      status('SUBSCRIBED')
      status('CHANNEL_ERROR')
      status('SUBSCRIBED')
    })
    expect(mockTable.maybeSingle).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve({ data: { balance_cents: wallet.balance_cents } }))
    await act(async () => { await jest.advanceTimersByTimeAsync(8000) })
    expect(mockTable.maybeSingle).toHaveBeenCalledTimes(2)
    unmount()
  })
})
