/** @jest-environment node */
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/server'
import { betaCampaignClock, betaCampaignError, prepareBetaPlayer, reserveBetaSms } from '@/lib/security/beta-campaign'

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/supabase/env', () => ({
  getAdminSupabaseEnv: () => ({ url: 'http://localhost:54321', serviceRoleKey: 'test-only' }),
}))

const receipt = {
  success: true, ledger_id: 'd99853dc-de2a-461b-8275-f938af358d42', amount_cents: 1_600_000_000,
  reference_id: 'beta1:welcome:player', operation_id: null, balance_after: 1_600_000_000,
}
const check = jest.fn()
const serviceRpc = jest.fn(() => ({ abortSignal: check }))
const claim = jest.fn()
const session = {
  auth: { getUser: jest.fn() },
  rpc: jest.fn(() => ({ abortSignal: claim })),
}
const originalTarget = process.env.MESA_BETA_TARGET

beforeEach(() => {
  jest.clearAllMocks()
  process.env.MESA_BETA_TARGET = 'local'
  ;(createServiceClient as jest.Mock).mockReturnValue({ rpc: serviceRpc })
  ;(createClient as jest.Mock).mockResolvedValue(session)
  session.auth.getUser.mockResolvedValue({ data: { user: { id: 'player' } }, error: null })
  check.mockResolvedValue({ data: true, error: null })
  claim.mockResolvedValue({ data: receipt, error: null })
})
afterAll(() => {
  if (originalTarget === undefined) delete process.env.MESA_BETA_TARGET
  else process.env.MESA_BETA_TARGET = originalTarget
})

it.each(['open', 'paused', 'upcoming'])('obtiene el tiempo de la campaña %s sin enviar datos privados', async phase => {
  check.mockResolvedValueOnce({ data: { phase, next_ms: 2592000000, extra: true }, error: null })
  expect(await betaCampaignClock()).toEqual({ phase, nextMs: 2592000000 })
  expect(serviceRpc).toHaveBeenCalledWith('beta_campaign_clock', { p_target: 'local' })
  expect(createClient).not.toHaveBeenCalled()
  expect(claim).not.toHaveBeenCalled()
})

it('permite la vista previa sin servicio únicamente en local', async () => {
  const env = jest.replaceProperty(process, 'env', { NODE_ENV: 'test' })
  try {
    jest.mocked(createServiceClient).mockImplementation(() => { throw Error('sin configurar') })
    expect(await betaCampaignClock()).toEqual({ phase: 'preview' })
    process.env.VERCEL = '1'
    expect(await betaCampaignClock()).toEqual({ phase: 'unavailable' })
    delete process.env.VERCEL
    process.env.MESA_BETA_TARGET = 'beta1-demo'
    expect(await betaCampaignClock()).toEqual({ phase: 'unavailable' })
  } finally {
    env.restore()
  }
})

it('solo muestra el cierre si lo confirma la base del destino', async () => {
  process.env.MESA_BETA_TARGET = 'beta1-demo'
  check.mockResolvedValueOnce({ data: { phase: 'ended' }, error: null })
  expect(await betaCampaignClock()).toEqual({ phase: 'ended' })
  expect(serviceRpc).toHaveBeenCalledWith('beta_campaign_clock', { p_target: 'beta1-demo' })
  for (const data of [null, { phase: 'invalid' }, { phase: 'open', next_ms: 0 }, { phase: 'paused', next_ms: 0.2 }]) {
    check.mockResolvedValueOnce({ data, error: null })
    expect(await betaCampaignClock()).toEqual({ phase: 'unavailable' })
  }
  check.mockResolvedValueOnce({ data: { phase: 'ended' }, error: {} }).mockRejectedValueOnce(Error('sin conexión'))
  expect(await betaCampaignClock()).toEqual({ phase: 'unavailable' })
  expect(await betaCampaignClock()).toEqual({ phase: 'unavailable' })
})

it('consulta la campaña sin cookies y recupera la bienvenida con la sesión sin devolver saldo histórico', async () => {
  expect(await prepareBetaPlayer()).toEqual({ userId: 'player', supabase: session })
  expect(createServiceClient).toHaveBeenCalledWith('http://localhost:54321', 'test-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  expect(serviceRpc).toHaveBeenCalledWith('beta_campaign_active', { p_target: 'local' })
  expect(session.rpc).toHaveBeenCalledWith('claim_beta_credit', { p_kind: 'welcome' })
  expect(check).toHaveBeenCalledWith(expect.any(AbortSignal))
  expect(claim).toHaveBeenCalledWith(expect.any(AbortSignal))
})

it.each([[false, null, /activa/], ['true', null, /confirmar/], [true, {}, /confirmar/]])(
  'si la campaña no se confirma no pide fichas %j %j', async (data, error, message) => {
    check.mockResolvedValueOnce({ data, error })
    expect(await prepareBetaPlayer()).toEqual({ error: expect.stringMatching(message as RegExp) })
    expect(session.rpc).not.toHaveBeenCalled()
  },
)

it('omite la consulta privilegiada sin identidad verificada', async () => {
  session.auth.getUser.mockResolvedValueOnce({ data: { user: null } })
  expect(await prepareBetaPlayer()).toHaveProperty('error')
  expect(serviceRpc).not.toHaveBeenCalled()
})

it('no expone detalles de la configuración ni de la base cuando hay un fallo', async () => {
  check.mockRejectedValueOnce(new Error('interno'))
  expect(await betaCampaignError()).toMatch(/confirmar/)
  claim.mockRejectedValueOnce(new Error('interno'))
  expect(await prepareBetaPlayer()).toEqual({ error: expect.not.stringContaining('interno') })
})

it.each([
  null, { ...receipt, success: false }, { ...receipt, amount_cents: 1 },
  { ...receipt, ledger_id: '' }, { ...receipt, reference_id: 'beta1:welcome:other' },
  { ...receipt, operation_id: 'recharge' },
])('rechaza un recibo de bienvenida no válido %j', async data => {
  claim.mockResolvedValueOnce({ data, error: null })
  expect(await prepareBetaPlayer()).toHaveProperty('error')
})

it('solo acepta una reserva válida del servicio para un celular colombiano', async () => {
  const ticket = '10000000-0000-4000-8000-000000000001'
  const phone = '+573000000000'
  expect(await reserveBetaSms('+571000000000', 'register')).toBeNull()
  expect(serviceRpc).not.toHaveBeenCalled()
  check.mockResolvedValueOnce({ data: ticket, error: null })
  expect(await reserveBetaSms(phone, 'login')).toBe(ticket)
  expect(serviceRpc).toHaveBeenCalledWith('beta_reserve_sms', { p_target: 'local', p_phone: phone, p_purpose: 'login' })
  for (const result of [{ data: ticket, error: {} }, { data: 'ok' }, { data: null }]) {
    check.mockResolvedValueOnce(result)
    expect(await reserveBetaSms(phone, 'recovery')).toBeNull()
  }
  check.mockRejectedValueOnce(new Error('timeout'))
  expect(await reserveBetaSms(phone, 'resend')).toBeNull()
})

it('dirige consultas y reservas a local cuando no hay un destino explícito', async () => {
  delete process.env.MESA_BETA_TARGET
  expect(await betaCampaignError()).toBeNull()
  expect(serviceRpc).toHaveBeenCalledWith('beta_campaign_active', { p_target: 'local' })
  const ticket = '00000000-0000-4000-8000-000000000010'
  check.mockResolvedValueOnce({ data: ticket, error: null })
  expect(await reserveBetaSms('+573001234567', 'register')).toBe(ticket)
  expect(serviceRpc).toHaveBeenCalledWith('beta_reserve_sms', {
    p_target: 'local', p_phone: '+573001234567', p_purpose: 'register',
  })
})
