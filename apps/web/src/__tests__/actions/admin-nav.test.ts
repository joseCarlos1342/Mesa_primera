/**
 * @jest-environment node
 */
import { getAdminNavCounts } from '@/app/actions/admin-nav'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

const COUNTS: Record<string, number> = { deposit_requests: 2, withdrawal_requests: 1, support_tickets: 3, table_help_requests: 4 }

function mockClient({ role = 'admin', user = { id: 'a' } as { id: string } | null, counts = COUNTS } = {}) {
  const from = jest.fn((table: string) => {
    if (table === 'profiles') {
      return { select: () => ({ eq: () => ({ single: jest.fn().mockResolvedValue({ data: { role } }) }) }) }
    }
    const result = Promise.resolve({ count: counts[table] })
    return { select: () => ({ eq: () => result, in: () => result }) }
  })
  ;(createClient as jest.Mock).mockResolvedValue({ auth: { mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user } }) }, from })
  return from
}

describe('getAdminNavCounts', () => {
  it('devuelve los pendientes para un admin', async () => {
    const from = mockClient()
    await expect(getAdminNavCounts()).resolves.toEqual({ support: 3, alerts: 4 })
    expect(from).not.toHaveBeenCalledWith('deposit_requests')
    expect(from).not.toHaveBeenCalledWith('withdrawal_requests')
  })

  it('devuelve {} para un jugador sin consultar colas', async () => {
    const from = mockClient({ role: 'player' })
    await expect(getAdminNavCounts()).resolves.toEqual({})
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('devuelve {} sin sesión', async () => {
    mockClient({ user: null })
    await expect(getAdminNavCounts()).resolves.toEqual({})
  })
})

it('presenta cero para cada cola sin recuento', async () => {
  mockClient({ counts: {} })
  await expect(getAdminNavCounts()).resolves.toEqual({ support: 0, alerts: 0 })
})
