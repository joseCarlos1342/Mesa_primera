/** @jest-environment node */
import { lookupUserByPhone, transferToPlayer, lookupBetaRecipient, sendBetaTransfer, getBetaTransferStatus } from '@/app/actions/transfer'
import { createClient } from '@/utils/supabase/server'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/app/actions/anti-fraud', () => ({ enforceRateLimiting: jest.fn() }))
import { prepareBetaPlayer } from '@/lib/security/beta-campaign'
import { checkDistributedRateLimit } from '@/utils/redis'
import { revalidatePath } from 'next/cache'

jest.mock('@/lib/security/beta-campaign', () => ({ prepareBetaPlayer: jest.fn() }))
jest.mock('@/utils/redis', () => ({ getClientIp: async () => '127.0.0.1', checkDistributedRateLimit: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

it('no consulta teléfonos con el formulario heredado', async () => {
  await expect(lookupUserByPhone('3000000000')).resolves.toEqual({ error: expect.stringContaining('Beta 1') })
  expect(createClient).not.toHaveBeenCalled()
  expect(enforceRateLimiting).not.toHaveBeenCalled()
})

it('deniega incluso una transferencia real con identificadores y cantidad válidos', async () => {
  const op = '00000000-0000-4000-8000-000000000001'
  const recipient = '00000000-0000-4000-8000-000000000002'
  await expect(transferToPlayer(op, recipient, 5_000_000)).resolves.toEqual({ error: expect.stringContaining('Beta 1') })
  expect(createClient).not.toHaveBeenCalled()
  expect(enforceRateLimiting).not.toHaveBeenCalled()
})

describe('Envíos de Beta 1', () => {
  const op = '54000000-0000-4000-8000-000000000001'
  const sender = '54000000-0000-4000-8000-000000000002'
  const recipient = '54000000-0000-4000-8000-000000000003'
  const receipt = {
    success: true, idempotent: false, sender_id: sender, recipient_id: recipient,
    operation_id: op, amount_cents: 5_000_000, sender_balance_after: 3_195_000_000,
  }
  const abortSignal = jest.fn()
  const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), maybeSingle: jest.fn() }
  const session = { rpc: jest.fn(() => ({ abortSignal })), from: jest.fn(() => query) }
  const send = () => sendBetaTransfer(op, recipient, 5_000_000)
  const limit = checkDistributedRateLimit as jest.Mock
  beforeEach(() => {
    jest.clearAllMocks()
    ;(prepareBetaPlayer as jest.Mock).mockResolvedValue({ userId: sender, supabase: session })
    limit.mockResolvedValue({ success: true })
    abortSignal.mockResolvedValue({ data: receipt, error: null })
  })

  it('reconoce el recibo con UUID canónicos cuando se enviaron mayúsculas', async () => {
    const operationId = 'a342e298-589a-4fef-b8e4-b81e797cc59d'
    const recipientId = 'c342e298-589a-4fef-b8e4-b81e797cc59d'
    abortSignal.mockResolvedValueOnce({ data: { ...receipt, operation_id: operationId, recipient_id: recipientId }, error: null })
    expect(await sendBetaTransfer(operationId.toUpperCase(), recipientId.toUpperCase(), receipt.amount_cents))
      .toMatchObject({ success: true, operationId })
    expect(session.rpc).toHaveBeenCalledWith('transfer_beta_wallet', {
      p_operation_id: operationId, p_recipient_id: recipientId, p_amount_cents: receipt.amount_cents,
    })
  })

  it('solo entrega el alias exacto y el id y nunca datos privados', async () => {
    abortSignal.mockResolvedValueOnce({ data: [
      { id: sender, username: 'Manu2' }, { id: recipient, username: 'Manu', phone: 'oculto' },
    ] })
    expect(await lookupBetaRecipient(' Manu ')).toEqual({ user: { id: recipient, username: 'Manu' } })
    expect(session.rpc).toHaveBeenCalledWith('search_player_aliases', { p_query: 'Manu' })
    expect(limit).toHaveBeenCalledTimes(2)
  })

  it.each(['+573100000000','ab','a%b','x@x.co'])('no busca entradas inválidas %s', async alias => {
    expect(await lookupBetaRecipient(alias)).toHaveProperty('error')
    expect(session.rpc).not.toHaveBeenCalled()
  })

  it.each([null, [], [{ id: recipient, username: 'Manuel' }], [{ id: sender, username: 'Manu' }]])(
    'rechaza alias ajenos a la búsqueda o el propio jugador %j', async data => {
      abortSignal.mockResolvedValueOnce({ data })
      expect(await lookupBetaRecipient('Manu')).toHaveProperty('error')
    })
  it('no expone errores internos ni permite continuar sin control de frecuencia', async () => {
    abortSignal.mockRejectedValueOnce(Error('interno'))
    expect(await lookupBetaRecipient('Manu')).toEqual({ error: expect.not.stringContaining('interno') })
    limit.mockRejectedValueOnce(Error('Redis'))
    expect(await send()).toMatchObject({ success: false, error: expect.not.stringContaining('Redis') })
    limit.mockResolvedValueOnce({ success: false })
    expect(await lookupBetaRecipient('Manu')).toHaveProperty('error')
    expect(session.rpc).toHaveBeenCalledTimes(1)
  })
  it('comparte el cupo de débito de la sesión y nunca usa los créditos recibidos', async () => {
    query.maybeSingle.mockResolvedValueOnce({ data: { id: op } }).mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ error: { message: 'interno' } }).mockRejectedValueOnce(Error('interno'))
    expect(await getBetaTransferStatus()).toEqual({ used: true })
    expect(session.from).toHaveBeenCalledWith('ledger')
    expect(query.eq.mock.calls).toEqual([['user_id', sender], ['type', 'demo_transfer'], ['direction', 'debit']])
    expect(await getBetaTransferStatus()).toEqual({ used: false })
    expect(await getBetaTransferStatus()).toHaveProperty('error')
    expect(await getBetaTransferStatus()).toHaveProperty('error')
  })
  it('cierra las tres acciones ante sesión o campaña inválida', async () => {
    jest.mocked(prepareBetaPlayer).mockResolvedValue({ error: 'Sin acceso' })
    expect(await getBetaTransferStatus()).toEqual({ error: 'Sin acceso' })
    expect(await lookupBetaRecipient('Manu')).toEqual({ error: 'Sin acceso' })
    expect(await send()).toMatchObject({ success: false, error: 'Sin acceso' })
    expect(session.rpc).not.toHaveBeenCalled()
    expect(session.from).not.toHaveBeenCalled()
  })
  it.each([[op, recipient, 0], [op, recipient, 100001], [op, recipient, 5100000], [op, sender, 100000],
    [op, 'x', 100000], ['x', recipient, 100000]] as const)('rechaza %s %s %s', async (id, dest, cents) => {
    expect(await sendBetaTransfer(id, dest, cents)).toMatchObject({ success: false, retryable: false })
    expect(session.rpc).not.toHaveBeenCalled()
  })
  it('confirma solo el recibo propio, también ante respuesta perdida', async () => {
    const expected = { success: true, operationId: op, amountCents: 5000000, senderBalanceAfter: 3195000000 }
    expect(await send()).toEqual(expected)
    expect(session.rpc).toHaveBeenCalledWith('transfer_beta_wallet', {
      p_operation_id: op, p_recipient_id: recipient, p_amount_cents: 5000000,
    })
    expect(limit).toHaveBeenCalledTimes(2)
    for (const path of ['/wallet', '/wallet/history', '/dashboard']) expect(revalidatePath).toHaveBeenCalledWith(path)
    abortSignal.mockResolvedValueOnce({ data: { ...receipt, idempotent: true } })
    expect(await send()).toEqual(expected)
  })
  it.each([{ success: false }, { sender_id: recipient }, { operation_id: recipient }, { recipient_id: sender },
    { amount_cents: 100000 }, { sender_balance_after: 4999999 }, { sender_balance_after: '10000000' }])(
    'no confirma un recibo inconsistente %j', async mismatch => {
      abortSignal.mockResolvedValueOnce({ data: { ...receipt, ...mismatch } })
      expect(await send()).toMatchObject({ success: false, retryable: true })
      expect(revalidatePath).not.toHaveBeenCalled()
    })
  it.each(['Envío ya utilizado', 'Saldo insuficiente', 'Envío no disponible', 'Solicitud inválida', 'Operación en conflicto'])(
    'traduce el rechazo definitivo %s', async message => {
      abortSignal.mockResolvedValueOnce({ error: { message, details: 'interno' } })
      expect(await send()).toMatchObject({ success: false, retryable: false, error: expect.not.stringContaining('interno') })
    })
  it('distingue una respuesta incierta de un rechazo', async () => {
    abortSignal.mockRejectedValueOnce(Error('interno')).mockResolvedValueOnce({ error: { message: 'interno' } })
    for (let i = 0; i < 2; i++) expect(await send()).toMatchObject({
      success: false, retryable: true, error: expect.not.stringContaining('interno'),
    })
  })
})
