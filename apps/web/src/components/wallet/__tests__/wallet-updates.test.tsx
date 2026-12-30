import { act, render, renderHook } from '@testing-library/react'
import { WalletUpdates, useLobbyBalance } from '../wallet-updates'

const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }))
const unsubscribe = jest.fn()
const query = {
  select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), in: jest.fn().mockReturnThis(),
  order: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), abortSignal: jest.fn().mockReturnThis(),
  maybeSingle: jest.fn(),
}
const channel = { on: jest.fn().mockReturnThis(), subscribe: jest.fn().mockReturnThis() }
const db = {
  channel: jest.fn(() => channel),
  from: jest.fn(() => query),
  removeChannel: jest.fn(),
  auth: { onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe } } })) },
}
jest.mock('@/utils/supabase/client', () => ({ createClient: () => db }))

const sync = { userId: 'player', updatedAt: '2026-12-28T05:00:00Z' }
const wallet = { updated_at: sync.updatedAt, currency: 'DEMO', balance_cents: 5000000 }
const latest = { ...wallet, balance_cents: 0, updated_at: '2026-12-28T05:00:01Z' }
const subscribed = (status = 'SUBSCRIBED') => act(async () => { channel.subscribe.mock.calls.at(-1)![0](status) })
const notify = () => channel.on.mock.calls.at(-1)![2]({ new: { user_id: 'player', balance_cents: 99999999 } })

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  query.maybeSingle.mockReset().mockResolvedValue({ data: wallet, error: null })
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it('filtra por titular y pide el saldo y los movimientos juntos solo al cambiar la revisión', async () => {
  const view = render(<WalletUpdates sync={sync} />)
  expect(channel.on).toHaveBeenCalledWith('postgres_changes', {
    event: 'UPDATE', schema: 'public', table: 'wallets', filter: 'user_id=eq.player',
  }, expect.any(Function))
  await subscribed()
  expect(query.eq).toHaveBeenCalledWith('user_id', 'player')
  expect(mockRefresh).not.toHaveBeenCalled()
  // El saldo puede haber vuelto al anterior después de un envío y una recepción.
  query.maybeSingle.mockResolvedValue({ data: { ...latest, balance_cents: wallet.balance_cents } })
  await act(async () => { notify() })
  expect(mockRefresh).toHaveBeenCalledTimes(1)
  view.rerender(<WalletUpdates sync={{ ...sync, updatedAt: latest.updated_at }} />)
  await act(async () => { notify() })
  expect(mockRefresh).toHaveBeenCalledTimes(1)
  expect(db.channel).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(db.removeChannel).toHaveBeenCalledWith(channel)
})

it('compara el último recibo en Historial incluso cuando la campaña ya no permite altas', async () => {
  const view = render(<WalletUpdates sync={{ userId: 'player', movementId: null }} />)
  query.maybeSingle.mockResolvedValueOnce({ data: null })
  await subscribed()
  expect(db.from).toHaveBeenCalledWith('ledger')
  expect(query.in).toHaveBeenCalledWith('type', ['demo_welcome', 'demo_recharge', 'demo_transfer'])
  expect(query.order).toHaveBeenCalledWith('sequence', { ascending: false })
  expect(query.limit).toHaveBeenCalledWith(1)
  expect(mockRefresh).not.toHaveBeenCalled()
  query.maybeSingle.mockResolvedValueOnce({ data: { id: 123 } })
  await act(async () => { notify() })
  expect(mockRefresh).not.toHaveBeenCalled()
  query.maybeSingle.mockResolvedValue({ data: { id: 'movement' } })
  await act(async () => { notify() })
  expect(mockRefresh).toHaveBeenCalledTimes(1)
  view.rerender(<WalletUpdates sync={{ userId: 'player', movementId: 'movement' }} />)
  await act(async () => { notify() })
  expect(mockRefresh).toHaveBeenCalledTimes(1)
})

it('reintenta tras una caída, omite pestañas ocultas y detiene el sondeo al recuperar el canal', async () => {
  const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  render(<WalletUpdates sync={sync} />)
  await subscribed('CHANNEL_ERROR')
  await act(async () => { await jest.advanceTimersByTimeAsync(8000) })
  expect(query.maybeSingle).not.toHaveBeenCalled()
  hidden.mockReturnValue(false)
  query.maybeSingle.mockRejectedValueOnce(new Error('sin red'))
    .mockResolvedValueOnce({ data: latest, error: { message: 'error de lectura' } })
    .mockResolvedValueOnce({ data: latest })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(mockRefresh).not.toHaveBeenCalled()
  await act(async () => { await jest.advanceTimersByTimeAsync(8000) })
  expect(mockRefresh).toHaveBeenCalledTimes(1)
  await subscribed()
  await act(async () => { await jest.advanceTimersByTimeAsync(16000) })
  expect(query.maybeSingle).toHaveBeenCalledTimes(4)
})

it('una ráfaga durante la lectura descarta el dato viejo y agrupa las consultas pendientes', async () => {
  const pending = Promise.withResolvers<unknown>()
  query.maybeSingle.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ data: latest })
  const apply = jest.fn()
  renderHook(() => useLobbyBalance('player', apply))
  await subscribed()
  act(() => { notify(); notify(); notify() })
  expect(query.maybeSingle).toHaveBeenCalledTimes(1)
  await act(async () => { pending.resolve({ data: wallet }) })
  expect(query.maybeSingle).toHaveBeenCalledTimes(2)
  expect(apply.mock.calls).toEqual([[0]])
})

it.each(['salida', 'cambio', 'desmontaje'])('ignora la respuesta posterior a %s', async reason => {
  const pending = Promise.withResolvers<unknown>()
  query.maybeSingle.mockReturnValueOnce(pending.promise)
  const apply = jest.fn()
  const view = renderHook(() => useLobbyBalance('player', apply))
  await subscribed()
  const auth = jest.mocked(db.auth.onAuthStateChange as jest.Mock).mock.calls[0][0]
  act(() => {
    auth('TOKEN_REFRESHED', { user: { id: 'player' } })
    if (reason === 'desmontaje') view.unmount()
    else if (reason === 'salida') auth('SIGNED_OUT', null)
    else auth('SIGNED_IN', { user: { id: 'other' } })
  })
  await act(async () => {
    pending.resolve({ data: latest })
    notify()
    await jest.advanceTimersByTimeAsync(16000)
  })
  expect(apply).not.toHaveBeenCalled()
  expect(query.maybeSingle).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(db.removeChannel).toHaveBeenCalledTimes(1)
})

it('no usa el importe del aviso, de otra moneda ni de una lectura incompleta', async () => {
  const apply = jest.fn()
  const hook = renderHook(({ userId }) => useLobbyBalance(userId, apply), { initialProps: { userId: '' } })
  expect(db.channel).not.toHaveBeenCalled()
  hook.rerender({ userId: 'player' })
  for (const data of [null, {}, { ...latest, balance_cents: -1 }, { ...latest, balance_cents: 1.5 },
    { ...latest, currency: 'COP' }, { ...latest, updated_at: null }]) {
    query.maybeSingle.mockResolvedValueOnce({ data })
    await act(async () => { notify() })
  }
  expect(apply).not.toHaveBeenCalled()
  query.maybeSingle.mockResolvedValueOnce({ data: latest })
  await subscribed()
  expect(apply.mock.calls).toEqual([[0]])
})

it('reintenta aunque la lectura vencida no responda a la cancelación', async () => {
  const pending = Promise.withResolvers<unknown>()
  query.maybeSingle.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ data: latest })
  const apply = jest.fn()
  renderHook(() => useLobbyBalance('player', apply))
  await subscribed()
  await act(async () => { await jest.advanceTimersByTimeAsync(8000) })
  expect(apply.mock.calls).toEqual([[0]])
  await act(async () => { pending.resolve({ data: wallet }) })
  expect(apply.mock.calls).toEqual([[0]])
})

it('recarga la consulta local si el panel recuperó el saldo en el cliente', async () => {
  const reload = jest.fn()
  render(<WalletUpdates sync={sync} onBalanceChange={reload} />)
  await subscribed()
  expect(reload).not.toHaveBeenCalled()
  query.maybeSingle.mockResolvedValue({ data: latest })
  await act(async () => { notify() })
  expect(reload).toHaveBeenCalledTimes(1)
  expect(mockRefresh).not.toHaveBeenCalled()
})
