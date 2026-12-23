/**
 * @jest-environment node
 */
import { getAuditLog } from '@/app/actions/admin-audit'
import { getAdminRakeData } from '@/app/actions/admin-rake'
import { getLedgerEntries } from '@/app/actions/admin-ledger'
import { getAdminNavCounts } from '@/app/actions/admin-nav'
import { getAdminRecoveryIncidents } from '@/app/actions/admin-recovery'

import { getAdminDashboardMetrics } from '@/app/actions/admin-dashboard-metrics'
import { normalizeMetrics, parseMetricsPeriod } from '@/lib/admin-metrics'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

function mockClient({ role = 'admin', user = { id: 'admin-1' } as { id: string } | null, rpc = jest.fn() } = {}) {
  const client = {
    auth: { mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user }, error: user ? null : { message: 'no' } }) },
    from: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({ single: jest.fn().mockResolvedValue({ data: { role } }) }),
      }),
    }),
    rpc,
  }
  ;(createClient as jest.Mock).mockResolvedValue(client)
  return client
}

describe('parseMetricsPeriod', () => {
  it.each([['30', 30], [30, 30], ['7', 7], [undefined, 7], ['90', 7], ['abc', 7]])('%p → %p', (input, expected) => {
    expect(parseMetricsPeriod(input)).toBe(expected)
  })
})

describe('normalizeMetrics', () => {
  it('convierte bigint en texto a número y rellena vacíos', () => {
    const metrics = normalizeMetrics(
      {
        series: [{ day: '2026-11-10', rake: '1500', volume: 20, games: '3', signups: null }],
        current: { rake: '1500', volume: '20', games: 3 },
        avgDepositResolutionMinutes: '12.5',
        avgWithdrawalResolutionMinutes: null,
        playersAtTables: '4',
      },
      7,
    )
    expect(metrics.series[0]).toEqual({ day: '2026-11-10', rake: 1500, volume: 20, games: 3, signups: 0 })
    expect(metrics.current).toEqual({ rake: 1500, volume: 20, games: 3, signups: 0 })
    expect(metrics.previous).toEqual({ rake: 0, volume: 0, games: 0, signups: 0 })
    expect(metrics.avgDepositResolutionMinutes).toBe(12.5)
    expect(metrics.avgWithdrawalResolutionMinutes).toBeNull()
    expect(metrics.playersAtTables).toBe(4)
    expect(metrics.oldestPendingDepositAt).toBeNull()
  })

  it('tolera una serie ausente', () => {
    expect(normalizeMetrics({}, 30).series).toEqual([])
  })
})

describe('getAdminDashboardMetrics', () => {
  beforeEach(() => jest.clearAllMocks())

  it('llama a la RPC con el periodo validado y normaliza', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: { series: [], totalRake: '900' }, error: null })
    mockClient({ rpc })

    const result = await getAdminDashboardMetrics('30')

    expect(rpc).toHaveBeenCalledWith('get_admin_dashboard_metrics', { p_days: 30 })
    expect(result).toEqual(expect.objectContaining({ ok: true }))
    if (result.ok) expect(result.metrics.totalRake).toBe(900)
  })

  it('usa 7 días ante un periodo no válido', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: {}, error: null })
    mockClient({ rpc })
    await getAdminDashboardMetrics('365')
    expect(rpc).toHaveBeenCalledWith('get_admin_dashboard_metrics', { p_days: 7 })
  })

  it('devuelve un aviso si la RPC falla', async () => {
    mockClient({ rpc: jest.fn().mockResolvedValue({ data: null, error: { message: 'function does not exist' } }) })
    await expect(getAdminDashboardMetrics()).resolves.toEqual({ ok: false, warning: expect.stringContaining('get_admin_dashboard_metrics') })
  })

  it('redirige si el usuario no es admin', async () => {
    const rpc = jest.fn()
    mockClient({ role: 'player', rpc })
    await expect(getAdminDashboardMetrics()).rejects.toThrow('NEXT_REDIRECT')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('redirige sin sesión', async () => {
    mockClient({ user: null })
    await expect(getAdminDashboardMetrics()).rejects.toThrow('NEXT_REDIRECT')
  })
})

jest.mock('@/utils/redis', () => ({ checkRateLimit: jest.fn() }))

describe.each([
  { name: 'auditoría', read: getAuditLog, denial: 'error' },
  { name: 'ledger', read: getLedgerEntries, denial: 'error' },
  { name: 'recuperación', read: getAdminRecoveryIncidents, denial: 'error' },
  { name: 'navegación', read: getAdminNavCounts, denial: 'empty' },
  { name: 'métricas', read: getAdminDashboardMetrics, denial: 'redirect' },
  { name: 'ganancias', read: getAdminRakeData, denial: 'redirect' },
])('acceso a $name', ({ read, denial }) => {
  it.each([
    ['sesión', 'No autenticado', '/login'],
    ['perfil', 'Acceso denegado', '/dashboard'],
    ['MFA', 'Se requiere autenticación multifactor', '/login/admin/mfa'],
  ])('rechaza un error de %s incluso con datos aparentemente válidos', async (stage, message, destination) => {
    const client = mockClient()
    const error = new Error('sin confirmar')
    const single = jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: stage === 'perfil' ? error : null })
    client.from.mockReturnValue({ select: () => ({ eq: () => ({ single }) }) })
    if (stage === 'sesión') client.auth.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error })
    if (stage === 'MFA') client.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2' }, error })
    if (denial === 'empty') await expect(read()).resolves.toEqual({})
    else if (denial === 'redirect') await expect(read()).rejects.toMatchObject({ digest: expect.stringContaining(';' + destination + ';') })
    else await expect(read()).rejects.toThrow(message)
    expect(client.from.mock.calls).toEqual(stage === 'sesión' ? [] : [['profiles']])
    expect(client.rpc).not.toHaveBeenCalled()
  })
})
