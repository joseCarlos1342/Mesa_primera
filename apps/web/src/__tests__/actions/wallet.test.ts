/** @jest-environment node */
import { getWalletData, getWalletHistory, claimBetaRecharge } from '@/app/actions/wallet'
import * as actions from '@/app/actions/wallet'
import { prepareBetaPlayer } from '@/lib/security/beta-campaign'
import { createClient } from '@/utils/supabase/server'
import { checkDistributedRateLimit } from '@/utils/redis'
import { revalidatePath } from 'next/cache'

jest.mock('@/lib/security/beta-campaign', () => ({ prepareBetaPlayer: jest.fn() }))
jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/redis', () => ({ getClientIp: async () => '127.0.0.1', checkDistributedRateLimit: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

const operation = '470fca90-3efa-4f32-9e01-fc56b7beb5b9'
const ledgerId = '978641f8-a63d-4a5e-9668-30d28cc14cf9'
const credit = {
  success: true, amount_cents: 1_600_000_000, balance_after: 3_200_000_000, operation_id: operation,
  reference_id: 'beta1:recharge:player', ledger_id: ledgerId,
}
const entry = {
  id: ledgerId, type: 'demo_recharge', amount_cents: credit.amount_cents, direction: 'credit',
  balance_after_cents: credit.balance_after, created_at: '2026-12-14T12:00:00Z',
}
const wallet = { currency: 'DEMO', balance_cents: 0 }
const revision = { ...wallet, updated_at: '2026-12-14T12:00:00Z' }
const query = {
  select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), in: jest.fn().mockReturnThis(),
  order: jest.fn().mockReturnThis(), limit: jest.fn(), lt: jest.fn().mockReturnThis(), maybeSingle: jest.fn(),
}
const abortSignal = jest.fn()
const session = {
  auth: { getUser: jest.fn() }, from: jest.fn(() => query), rpc: jest.fn(() => ({ abortSignal })),
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(createClient as jest.Mock).mockResolvedValue(session)
  ;(prepareBetaPlayer as jest.Mock).mockResolvedValue({ supabase: session, userId: 'player' })
  ;(checkDistributedRateLimit as jest.Mock).mockResolvedValue({ success: true })
  session.auth.getUser.mockResolvedValue({ data: { user: { id: 'player' } }, error: null })
  query.maybeSingle.mockResolvedValue({ data: revision, error: null })
  query.limit.mockResolvedValue({ data: [entry], error: null })
  abortSignal.mockResolvedValue({ data: credit, error: null })
})

describe('Billetera de prueba', () => {
  it('retira la acción de depósitos y carga solo el saldo y los abonos demo del jugador', async () => {
    expect(actions).not.toHaveProperty('createDepositRequest')
    const result = await getWalletData()
    expect(result).toEqual({
      wallet, transactions: [{ ...entry, status: 'completed' }],
      sync: { userId: 'player', updatedAt: revision.updated_at },
    })
    expect(session.from.mock.calls).toEqual([['wallets'], ['ledger'], ['wallets']])
    expect(query.eq).toHaveBeenCalledWith('user_id', 'player')
    expect(query.in).toHaveBeenCalledWith('type', ['demo_welcome', 'demo_recharge', 'demo_transfer'])
    expect(query.order).toHaveBeenCalledWith('sequence', { ascending: false })
  })

  it('omite saldo y recarga si no pudo confirmar identidad, campaña o bienvenida', async () => {
    jest.mocked(prepareBetaPlayer).mockResolvedValue({ error: 'Beta 1 en pausa' })
    expect(await getWalletData()).toEqual({ error: 'Beta 1 en pausa', betaAccessDenied: true })
    expect(await claimBetaRecharge(operation)).toEqual({ error: 'Beta 1 en pausa' })
    expect(session.from).not.toHaveBeenCalled()
    expect(session.rpc).not.toHaveBeenCalled()
  })

  it.each([
    [wallet, { message: 'DB down' }], [null, null], [{ ...wallet, currency: 'COP' }, null],
    [{ ...wallet, balance_cents: -1 }, null], [{ ...wallet, balance_cents: '1' }, null],
  ])('rechaza un saldo no confirmado sin fabricar una billetera %j', async (data, error) => {
    query.maybeSingle.mockResolvedValueOnce({ data, error })
    expect(await getWalletData()).toEqual({ error: 'No pudimos confirmar tu saldo de fichas.' })
    expect(session.from).toHaveBeenCalledTimes(1)
  })

  it('no confunde un error del ledger con una recarga disponible', async () => {
    query.limit.mockResolvedValue({ data: null, error: { message: 'detalle reservado' } })
    for (const result of [await getWalletData(), await getWalletHistory()]) {
      expect(result).toEqual({ error: 'No pudimos confirmar tus movimientos de fichas.' })
    }
  })

  it('muestra el historial propio sin activar una bienvenida ni requerir campaña abierta', async () => {
    expect(await getWalletHistory()).toEqual({
      transactions: [{ ...entry, status: 'completed' }], sync: { userId: 'player', movementId: ledgerId },
    })
    query.limit.mockResolvedValueOnce({ data: [], error: null })
    expect(await getWalletHistory()).toEqual({ transactions: [], sync: { userId: 'player', movementId: null } })
    expect(prepareBetaPlayer).not.toHaveBeenCalled()
    expect(session.from.mock.calls).toEqual([['ledger'], ['ledger']])
    expect(query.eq).toHaveBeenCalledWith('user_id', 'player')
    session.auth.getUser.mockResolvedValueOnce({ data: { user: null } })
    expect(await getWalletHistory()).toHaveProperty('error')
    expect(session.from).toHaveBeenCalledTimes(2)
  })
})

describe('Recarga gratuita de Beta 1', () => {
  it('solo recibe el UUID, usa la sesión del jugador y valida el recibo completo incluso con más de 2³¹ centavos', async () => {
    expect(await claimBetaRecharge(operation)).toEqual({ receipt: { id: ledgerId, balanceAfter: credit.balance_after } })
    expect(session.rpc).toHaveBeenCalledWith('claim_beta_credit', { p_kind: 'recharge', p_operation_id: operation })
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(session.from).not.toHaveBeenCalled()
    expect(checkDistributedRateLimit).toHaveBeenCalledTimes(2)
    for (const path of ['/wallet', '/wallet/history', '/dashboard']) expect(revalidatePath).toHaveBeenCalledWith(path)
  })

  it.each([null, '', '123', { operation, amount: 9 }])('rechaza entradas ajenas al contrato %j', async input => {
    expect(await claimBetaRecharge(input)).toHaveProperty('error')
    expect(prepareBetaPlayer).not.toHaveBeenCalled()
    expect(session.rpc).not.toHaveBeenCalled()
  })

  it('cierra la operación si se excede el límite o se pierde el control distribuido', async () => {
    const limit = checkDistributedRateLimit as jest.Mock
    limit.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true })
    expect(await claimBetaRecharge(operation)).toHaveProperty('error')
    limit.mockRejectedValueOnce(new Error('redis interno'))
    expect(await claimBetaRecharge(operation)).toEqual({ error: expect.not.stringContaining('interno') })
    expect(session.rpc).not.toHaveBeenCalled()
  })

  it.each([
    null, { ...credit, success: false }, { ...credit, amount_cents: 1 }, { ...credit, ledger_id: 'x' },
    { ...credit, balance_after: 10 }, { ...credit, balance_after: '3200000000' },
    { ...credit, operation_id: ledgerId }, { ...credit, reference_id: 'beta1:recharge:other' },
  ])('sin recibo válido no presenta un abono %j', async data => {
    abortSignal.mockResolvedValueOnce({ data, error: null })
    expect(await claimBetaRecharge(operation)).toHaveProperty('error')
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    ['Abono no disponible', /mesa/], ['Ya utilizaste tu recarga de Beta 1', /utilizaste/],
    ['Saldo no conciliado', /soporte/i],
  ])('traduce el rechazo %s sin exponer datos del servidor', async (message, expected) => {
    abortSignal.mockResolvedValueOnce({ data: credit, error: { code: '42501', message, details: 'interno' } })
    expect(await claimBetaRecharge(operation)).toEqual({ error: expect.stringMatching(expected) })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('tras perder el acuse permite repetir la misma operación', async () => {
    abortSignal.mockRejectedValueOnce(new Error('timeout interno'))
    expect(await claimBetaRecharge(operation)).toEqual({ error: expect.not.stringContaining('interno') })
    expect(await claimBetaRecharge(operation)).toHaveProperty('receipt')
    expect(session.rpc.mock.calls[0]).toEqual(session.rpc.mock.calls[1])
  })
})

it('no pierde un envío ni la recarga entre más de cien ingresos y oculta secuencias internas', async () => {
  const incoming = { ...entry, type: 'demo_transfer', amount_cents: 100000, balance_after_cents: 100000 }
  const outgoing = { ...incoming, direction: 'debit', balance_after_cents: 5000000 }
  query.limit.mockResolvedValueOnce({ data: Array.from({ length: 100 }, (_, i) => ({ ...incoming, sequence: 103-i })) })
    .mockResolvedValueOnce({ data: [{ ...outgoing, sequence: 3 }, { ...entry, sequence: 2 }] })
  const { transactions } = await getWalletData()
  expect(query.lt).toHaveBeenCalledWith('sequence', 4)
  expect(transactions).toHaveLength(102)
  expect(transactions?.[100]).toEqual({ ...outgoing, status: 'completed' })
  expect(transactions?.[101]).toEqual({ ...entry, status: 'completed' })
})

it('rechaza un movimiento de transferencia inválido', async () => {
  query.limit.mockResolvedValueOnce({ data: [{ ...entry, type: 'demo_transfer', amount_cents: 100001 }] })
  expect(await getWalletHistory()).toHaveProperty('error')
})

it('no mezcla el saldo anterior con el recibo de una recarga concurrente', async () => {
  const changed = { ...wallet, balance_cents: credit.balance_after, updated_at: '2026-12-14T12:00:01Z' }
  query.maybeSingle.mockResolvedValueOnce({ data: revision, error: null }).mockResolvedValue({ data: changed, error: null })
  expect(await getWalletData()).toEqual({
    wallet: { currency: changed.currency, balance_cents: changed.balance_cents },
    transactions: [{ ...entry, status: 'completed' }],
    sync: { userId: 'player', updatedAt: changed.updated_at },
  })
  expect(query.limit).toHaveBeenCalledTimes(2)
})

it('no expone un saldo si sigue cambiando durante el segundo intento', async () => {
  let revision = 0
  query.maybeSingle.mockImplementation(async () => ({ data: { ...wallet, updated_at: new Date(++revision).toISOString() }, error: null }))
  expect(await getWalletData()).toHaveProperty('error')
  expect(query.limit).toHaveBeenCalledTimes(2)
})

it('reconoce el UUID normalizado de una recarga ingresada en mayúsculas', async () => {
  expect(await claimBetaRecharge(operation.toUpperCase())).toHaveProperty('receipt')
  expect(session.rpc).toHaveBeenCalledWith('claim_beta_credit', { p_kind: 'recharge', p_operation_id: operation })
})

it('interrumpe la paginación si el cursor del ledger deja de avanzar', async () => {
  const page = Array.from({ length: 100 }, (_, i) => ({ ...entry, sequence: 200 - i }))
  query.limit.mockResolvedValueOnce({ data: page }).mockResolvedValueOnce({ data: page })
  await expect(getWalletHistory()).resolves.toEqual({ error: 'No pudimos confirmar tus movimientos de fichas.' })
  expect(query.lt).toHaveBeenCalledWith('sequence', 101)
  expect(query.limit).toHaveBeenCalledTimes(2)
})

it.each(['42501', '55000', 'offline'])('distingue indisponibilidad de un recibo incierto (%s)', async code => {
  abortSignal.mockResolvedValueOnce({ data: credit, error: { message: 'interno', code } })
  await expect(claimBetaRecharge(operation)).resolves.toEqual({
    error: expect.stringContaining(code === 'offline' ? 'misma solicitud' : 'contacta a soporte'),
  })
  expect(revalidatePath).not.toHaveBeenCalled()
})

it('incluye la referencia pública de una recarga confirmada', async () => {
  abortSignal.mockResolvedValueOnce({ data: { ...credit, display_reference: 'REC-2' }, error: null })
  await expect(claimBetaRecharge(operation)).resolves.toEqual({
    receipt: { id: ledgerId, balanceAfter: credit.balance_after, display_reference: 'REC-2' },
  })
})
