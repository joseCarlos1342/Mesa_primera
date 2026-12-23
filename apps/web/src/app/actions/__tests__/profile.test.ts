/**
 * @jest-environment node
 */
import { limitAttempts } from '@/app/(auth)/player-challenges'
import { reserveBetaSms } from '@/lib/security/beta-campaign'
import { requestPhoneChange, updateMyProfile } from '../profile'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}))

const user = { id: 'user-123' }

function buildSupabase(overrides: Record<string, unknown> = {}) {
  const update = jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) })
  return {
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user } }),
    },
    from: jest.fn((table: string) => {
      if (table === 'profiles') return { update }
      throw new Error(`Unexpected table: ${table}`)
    }),
    ...overrides,
  }
}

it.each([null, {}, 42])('rechaza apodos y nombres no textuales sin escribir el perfil (%j)', async value => {
  const client = buildSupabase()
  ;(createClient as jest.Mock).mockResolvedValue(client)
  await expect(updateMyProfile({ username: value as string, full_name: 'Ana' })).resolves.toEqual({ error: expect.stringContaining('Alias inválido') })
  await expect(updateMyProfile({ username: 'Ana', full_name: value as string })).resolves.toEqual({ error: expect.stringContaining('Nombre inválido') })
  expect(client.from).not.toHaveBeenCalled()
})

it('no modifica un perfil si Auth devuelve una sesión con error', async () => {
  const client = buildSupabase()
  client.auth.getUser.mockResolvedValue({ data: { user }, error: new Error('sesión vencida') })
  ;(createClient as jest.Mock).mockResolvedValue(client)
  await expect(updateMyProfile({ username: 'Ana', full_name: 'Ana' })).resolves.toEqual({ error: 'No autenticado' })
  expect(client.from).not.toHaveBeenCalled()
})

describe('updateMyProfile', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('rechaza si no hay sesión autenticada', async () => {
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) },
    })

    await expect(updateMyProfile({ username: 'Ana', full_name: 'Ana Mesa' })).resolves.toEqual({
      error: 'No autenticado',
    })
  })

  it('rechaza username con caracteres inválidos antes de tocar la DB', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(updateMyProfile({ username: '<script>', full_name: 'Ana' })).resolves.toEqual({
      error: 'Alias inválido. Solo letras, números y guión bajo. 3-20 caracteres.',
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechacha full_name con HTML antes de tocar la DB', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(updateMyProfile({ username: 'Ana', full_name: '<b>Ana</b>' })).resolves.toEqual({
      error: 'Nombre inválido. Solo letras, espacios y guiones. 2-80 caracteres.',
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('actualiza username y full_name validados', async () => {
    const updateEq = jest.fn().mockResolvedValue({ error: null })
    const update = jest.fn().mockReturnValue({ eq: updateEq })
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user } }) },
      from: jest.fn((table: string) => (table === 'profiles' ? { update } : null)),
    })

    const result = await updateMyProfile({ username: 'AnaMesa', full_name: 'Ana Mesa' })

    expect(result).toEqual({ success: true })
    expect(update).toHaveBeenCalledWith(
      {
        username: 'AnaMesa',
        full_name: 'Ana Mesa',
      }
    )
  })

  it('propaga errores de la DB como mensaje seguro', async () => {
    const updateEq = jest.fn().mockResolvedValue({ error: { message: 'duplicate key' } })
    const update = jest.fn().mockReturnValue({ eq: updateEq })
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user } }) },
      from: jest.fn((table: string) => (table === 'profiles' ? { update } : null)),
    })

    const result = await updateMyProfile({ username: 'AnaMesa', full_name: 'Ana Mesa' })

    expect(result.success).toBeUndefined()
    expect(result.error).toBeDefined()
    expect(result.error).not.toBe('duplicate key')
  })
})

jest.mock('@/lib/security/beta-campaign', () => ({ reserveBetaSms: jest.fn() }))
jest.mock('@/app/(auth)/player-challenges', () => ({ limitAttempts: jest.fn().mockResolvedValue(null) }))

it('el cambio de teléfono exige una sesión y cupo antes de enviar un SMS', async () => {
  const phone = '+573000000001'
  const updateUser = jest.fn().mockResolvedValue({ error: null })
  const getUser = jest.fn().mockResolvedValueOnce({ data: { user: null } }).mockResolvedValue({ data: { user } })
  ;(createClient as jest.Mock).mockResolvedValue({ auth: { getUser, updateUser } })
  expect(await requestPhoneChange(phone)).toBe(false)
  expect(await requestPhoneChange('123')).toBe(false)
  expect(reserveBetaSms).not.toHaveBeenCalled()
  jest.mocked(reserveBetaSms).mockResolvedValueOnce(null).mockResolvedValueOnce('ticket')
  expect(await requestPhoneChange(phone)).toBe(false)
  expect(updateUser).not.toHaveBeenCalled()
  expect(await requestPhoneChange(phone)).toBe(true)
  expect(reserveBetaSms).toHaveBeenCalledWith(phone, 'phone_change')
  expect(updateUser).toHaveBeenCalledWith({ phone })
})

it.each(['phone_change', 'sms'])('respeta el límite %s antes de reservar un cambio de teléfono', async blocked => {
  jest.clearAllMocks()
  const phone = '+573000000001'
  const updateUser = jest.fn()
  const getUser = jest.fn().mockResolvedValue({ data: { user } })
  ;(createClient as jest.Mock).mockResolvedValue({ auth: { getUser, updateUser } })
  if (blocked === 'sms') jest.mocked(limitAttempts).mockResolvedValueOnce(null)
  jest.mocked(limitAttempts).mockResolvedValueOnce('Espera')

  expect(await requestPhoneChange(phone)).toBe(false)
  expect(limitAttempts).toHaveBeenCalledWith('phone_change', 3, 300, user.id)
  if (blocked === 'sms') expect(limitAttempts).toHaveBeenCalledWith('sms', 1, 60, phone)
  expect(reserveBetaSms).not.toHaveBeenCalled()
  expect(updateUser).not.toHaveBeenCalled()
})

it('no reserva SMS si no se puede iniciar el cliente', async () => {
  jest.clearAllMocks()
  ;(createClient as jest.Mock).mockRejectedValueOnce(new Error('sin sesión'))
  await expect(requestPhoneChange('+573001234567')).resolves.toBe(false)
  expect(reserveBetaSms).not.toHaveBeenCalled()
})
