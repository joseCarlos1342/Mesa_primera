import { render, screen, within } from '@testing-library/react'
import AdminPage, { dynamic, revalidate } from '../page'
import { getAdminDashboardStats, type AdminDashboardStats } from '@/app/actions/admin-dashboard'
import { getAdminDashboardMetrics } from '@/app/actions/admin-dashboard-metrics'
import type { AdminDashboardMetrics } from '@/lib/admin-metrics'

jest.mock('@/app/actions/admin-dashboard', () => ({ getAdminDashboardStats: jest.fn() }))
jest.mock('@/app/actions/admin-dashboard-metrics', () => ({ getAdminDashboardMetrics: jest.fn() }))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...props}>{children}</a>,
}))

jest.mock('@/components/admin/DashboardWarnings', () => ({
  DashboardWarnings: ({ warnings }: { warnings: string[] }) => <aside aria-label="Advertencias dashboard">{warnings.join(' | ')}</aside>,
}))

jest.mock('@/components/admin/DashboardAutoRefresh', () => ({
  DashboardAutoRefresh: ({ fetchedAt }: { fetchedAt: string }) => <span>Actualizado {fetchedAt}</span>,
}))

jest.mock('@/components/admin/AdminStatusCard', () => ({
  AdminStatusCard: ({ label, tone, title, detail, tooltip }: { label: string; tone: string; title: string; detail: string; tooltip: React.ReactNode }) => (
    <section aria-label={`Estado ${label}`} data-tone={tone}>
      <strong>{title}</strong>
      <p>{detail}</p>
      <div>{tooltip}</div>
    </section>
  ),
}))

const mockStats = getAdminDashboardStats as jest.MockedFunction<typeof getAdminDashboardStats>
const mockMetrics = getAdminDashboardMetrics as jest.MockedFunction<typeof getAdminDashboardMetrics>

const baseStats: AdminDashboardStats = {
  activeUsers: 12,
  totalLedgerBalance: 1_500_000,
  totalUsersBalance: 1_500_000,
  totalRake: 245_000,
  fraudAccountsCount: 2,
  pendingDeposits: 3,
  pendingWithdrawals: 1,
  activeGames: 4,
  occupiedSeats: null,
  activeGamesSource: 'estimacion',
  ledgerIntegrityStatus: 'OPERATIVO',
  ledgerIntegrityDiff: 0,
  volume24h: 0,
  pendingSupport: 5,
  pendingAlerts: 6,
  vaultStatus: 'OPERATIVO',
  vaultCoverage: 98,
  vaultBalance: 2_000_000,
  vaultTotalDeposits: 2_500_000,
  vaultTotalWithdrawals: 500_000,
  warnings: ['El recuento de mesas es una estimación.'],
  fetchedAt: '2026-05-25T12:00:00.000Z',
}

const metrics: AdminDashboardMetrics = {
  days: 7,
  series: [
    { day: '2026-05-24', rake: 10_000, volume: 100_000, games: 2, signups: 1 },
    { day: '2026-05-25', rake: 20_000, volume: 200_000, games: 3, signups: 0 },
  ],
  current: { rake: 30_000, volume: 300_000, games: 5, signups: 1 },
  previous: { rake: 15_000, volume: 300_000, games: 0, signups: 2 },
  rake24h: 20_000,
  volume24h: 200_000,
  totalRake: 900_000,
  oldestPendingDepositAt: new Date(Date.now() - 30 * 3_600_000).toISOString(),
  oldestPendingWithdrawalAt: null,
  avgDepositResolutionMinutes: 95,
  avgWithdrawalResolutionMinutes: null,
  playersAtTables: 7,
  openDisputes: 1,
  openIssues: 2,
  openRecoveryIncidents: 0,
}

describe('AdminPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockStats.mockResolvedValue(baseStats)
    mockMetrics.mockResolvedValue({ ok: true, metrics })
  })

  it('toma el primer periodo y solo señala una bandeja al día sin pendientes', async () => {
    const clear = {
      ...baseStats, warnings: undefined, pendingAlerts: 0, pendingSupport: 0, fraudAccountsCount: 0,
      pendingDeposits: 0, pendingWithdrawals: 0,
    }
    mockStats.mockResolvedValueOnce(clear as unknown as AdminDashboardStats)
    mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, openDisputes: 0, openIssues: 0, openRecoveryIncidents: 0 } })
    render(await AdminPage({ searchParams: Promise.resolve({ period: ['30', '7'] }) }))
    expect(mockMetrics).toHaveBeenCalledWith(30)
    expect(screen.getByText('Todo al día')).toBeVisible()
    expect(screen.queryByLabelText('Advertencias dashboard')).not.toBeInTheDocument()
  })

  it('ofrece reintentar cuando la consulta rechaza sin un error legible', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mockStats.mockRejectedValueOnce(null)
      render(await AdminPage({}))
      expect(screen.getByText('Error desconocido')).toBeVisible()
      expect(screen.getByRole('link', { name: 'Reintentar' })).toHaveAttribute('href', '/admin')
    } finally {
      error.mockRestore()
    }
  })

  it.each([['ALERTA', 'warning'], ['CRÍTICO', 'danger']] as const)(
    'distingue bóveda en %s, descuadre crítico del libro y retiro vencido', async (vaultStatus, tone) => {
      mockStats.mockResolvedValueOnce({ ...baseStats, vaultStatus, ledgerIntegrityStatus: 'CRÍTICO', ledgerIntegrityDiff: 500000 })
      mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, oldestPendingWithdrawalAt: new Date(Date.now() - 48 * 3_600_000).toISOString() } })
      render(await AdminPage({}))
      expect(screen.getByLabelText('Estado Bóveda')).toHaveAttribute('data-tone', tone)
      expect(screen.getByLabelText('Estado Libro mayor')).toHaveAttribute('data-tone', 'danger')
      expect(screen.getByRole('link', { name: /retiros por pagar/i })).toHaveTextContent('El más antiguo')
    }
  )

  it('distingue la conciliación ausente de una diferencia cero y no oculta un déficit por redondeo', async () => {
    mockStats.mockResolvedValueOnce({
      ...baseStats, vaultStatus: 'CRÍTICO', vaultCoverage: 100,
      ledgerIntegrityStatus: 'DESCONOCIDO', ledgerIntegrityDiff: null, totalUsersBalance: null, totalLedgerBalance: null,
      totalRake: null, volume24h: null,
      pendingAlerts: 0, pendingSupport: 0, fraudAccountsCount: 0, pendingDeposits: 0, pendingWithdrawals: 0,
    })
    mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, openDisputes: 0, openIssues: 0 } })
    render(await AdminPage({}))
    const ledger = screen.getByLabelText('Estado Libro mayor')
    expect(ledger).toHaveTextContent('Conciliación no disponible')
    expect(ledger).not.toHaveTextContent('Sin diferencias')
    expect(screen.queryByText('Todo al día')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /fichas en plataforma/i })).toHaveTextContent('—')
    expect(screen.getByText('Rake histórico').parentElement?.parentElement).not.toHaveTextContent('—')
    expect(screen.getByLabelText('Estado Bóveda')).toHaveTextContent('Cobertura inferior al 100 %')
  })

  it('no da por conciliadas dos diferencias opuestas con saldo neto cero', async () => {
    mockStats.mockResolvedValueOnce({
      ...baseStats, ledgerIntegrityStatus: 'CRÍTICO', ledgerIntegrityDiff: 0,
      pendingAlerts: 0, pendingSupport: 0, fraudAccountsCount: 0, pendingDeposits: 0, pendingWithdrawals: 0,
    })
    mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, openDisputes: 0, openIssues: 0 } })
    render(await AdminPage({}))
    const ledger = screen.getByLabelText('Estado Libro mayor')
    expect(ledger).toHaveTextContent('Movimientos por revisar')
    expect(ledger).not.toHaveTextContent('Sin diferencias')
    expect(screen.queryByText('Todo al día')).not.toBeInTheDocument()
  })

  it('evita mostrar comisiones y volumen en cero si fallan ambas lecturas', async () => {
    mockStats.mockResolvedValueOnce({
      ...baseStats, totalRake: null, volume24h: null, ledgerIntegrityStatus: 'DESCONOCIDO', ledgerIntegrityDiff: null,
    })
    mockMetrics.mockResolvedValueOnce({ ok: false, warning: 'Sin lectura' })
    render(await AdminPage({}))
    expect(screen.getByText('Rake histórico').parentElement?.parentElement).toHaveTextContent('—')
    expect(screen.getByText('Volumen apostado').parentElement?.parentElement).toHaveTextContent('—')
    expect(screen.getByRole('link', { name: /^rake/i })).toHaveTextContent('—')
  })

  it('no presenta la señal de dispositivo como revisada si falló el recuento', async () => {
    mockStats.mockResolvedValueOnce({
      ...baseStats, fraudAccountsCount: null, pendingAlerts: 0, pendingSupport: 0, pendingDeposits: 0, pendingWithdrawals: 0,
    })
    mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, openDisputes: 0, openIssues: 0 } })
    render(await AdminPage({}))
    expect(screen.getByRole('link', { name: /dispositivo compartido/i })).toHaveTextContent('Sin datos')
    expect(screen.queryByText('Todo al día')).not.toBeInTheDocument()
  })

  it('fuerza render dinamico sin cache', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
  })

  it.each([
    [null, 'No disponible'],
    [0, '0'],
  ] as const)('distingue el contador de activos %s en su tarjeta', async (activeUsers, expected) => {
    mockStats.mockResolvedValue({ ...baseStats, activeUsers })

    render(await AdminPage({}))

    const tile = within(screen.getByRole('link', { name: /activos 24 h/i }))
    expect(tile.getByText(expected)).toBeInTheDocument()
    if (activeUsers === null) expect(tile.queryByText('0')).not.toBeInTheDocument()
  })

  it.each([
    [0, '0 mesas con jugadores'],
    [1, '1 mesa con jugadores'],
    [2, '2 mesas con jugadores'],
  ] as const)('muestra el recuento en vivo de %i mesas', async (activeGames, text) => {
    mockStats.mockResolvedValue({ ...baseStats, activeGames, activeGamesSource: 'motor', warnings: [] })
    render(await AdminPage({}))
    expect(within(screen.getByLabelText('Estado Motor de juego')).getByText(text)).toBeInTheDocument()
  })

  it.each([0, 1, 3])('prioriza los %i asientos del motor sobre las partidas registradas', async (occupiedSeats) => {
    mockStats.mockResolvedValue({ ...baseStats, activeGames: occupiedSeats ? 1 : 0, occupiedSeats, activeGamesSource: 'motor' })
    render(await AdminPage({}))
    const tile = within(screen.getByRole('link', { name: /jugadores en mesa/i }))
    expect(tile.getByText(String(occupiedSeats))).toBeInTheDocument()
    expect(tile.queryByText('Estimación')).not.toBeInTheDocument()
  })

  it('distingue la ausencia de datos de un recuento de cero mesas', async () => {
    mockStats.mockResolvedValue({ ...baseStats, activeGames: null, activeGamesSource: 'sin_datos', warnings: [] })
    render(await AdminPage({}))
    expect(screen.getByRole('link', { name: /mesas en curso/i })).toHaveTextContent('—')
    expect(screen.getByLabelText('Estado Motor de juego')).toHaveTextContent('Sin datos')
  })

  it('muestra colas pendientes, salud del sistema, KPIs y tendencias', async () => {
    render(await AdminPage({ searchParams: Promise.resolve({}) }))

    expect(mockMetrics).toHaveBeenCalledWith(7)
    expect(screen.getByRole('heading', { level: 1, name: 'Resumen' })).toBeInTheDocument()
    expect(screen.getByText('Actualizado 2026-05-25T12:00:00.000Z')).toBeInTheDocument()
    expect(screen.getByLabelText('Advertencias dashboard')).toHaveTextContent('estimación')

    const deposits = screen.getByRole('link', { name: /depósitos por aprobar/i })
    expect(deposits).toHaveAttribute('href', '/admin/deposits')
    expect(deposits).toHaveTextContent('hace 30 h')
    expect(deposits).toHaveTextContent('3')
    expect(screen.getByRole('link', { name: /incidentes de recovery/i })).toHaveTextContent('Al día')
    expect(screen.getByRole('link', { name: /dispositivo compartido/i })).toHaveAttribute('href', '/admin/users?device=shared')
    expect(screen.getByText('20 elementos pendientes')).toBeInTheDocument()

    const vault = screen.getByLabelText('Estado Bóveda')
    expect(vault).toHaveAttribute('data-tone', 'success')
    expect(within(vault).getByText('Operativo')).toBeInTheDocument()
    expect(within(vault).getByText('Cobertura 98%')).toBeInTheDocument()
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveTextContent('Sin diferencias')
    expect(screen.getByLabelText('Estado Motor de juego')).toHaveAttribute('data-tone', 'warning')

    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('7')
    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('Estimación')
    expect(screen.getByRole('link', { name: /^rake/i })).toHaveTextContent('+100%')
    expect(screen.getByRole('link', { name: /partidas jugadas/i })).toHaveTextContent('Sin periodo previo')
    expect(screen.getByText('1 h 35 min')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /rake diario: 2 puntos/i })).toBeInTheDocument()
  })

  it('usa 30 días cuando lo pide la URL y degrada si la RPC falla', async () => {
    mockMetrics.mockResolvedValue({ ok: false, warning: 'get_admin_dashboard_metrics no disponible' })
    mockStats.mockResolvedValue({
      ...baseStats,
      ledgerIntegrityStatus: 'ALERTA',
      ledgerIntegrityDiff: 50,
      vaultStatus: 'DESCONOCIDO',
      warnings: [],
      activeGamesSource: 'motor',
      fetchedAt: '',
    })

    render(await AdminPage({ searchParams: Promise.resolve({ period: '30' }) }))

    expect(mockMetrics).toHaveBeenCalledWith(30)
    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('—')
    expect(screen.getByLabelText('Advertencias dashboard')).toHaveTextContent('get_admin_dashboard_metrics')
    expect(screen.getByLabelText('Estado Bóveda')).toHaveAttribute('data-tone', 'neutral')
    expect(screen.getByLabelText('Estado Bóveda')).toHaveTextContent('Sin lectura disponible')
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveAttribute('data-tone', 'warning')
    expect(screen.getByLabelText('Estado Motor de juego')).toHaveAttribute('data-tone', 'success')
    expect(screen.queryByText(/Actualizado/)).not.toBeInTheDocument()
    expect(screen.getByText('Sin datos para el periodo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '30 días' })).toHaveAttribute('aria-current', 'true')
  })

  it('muestra un estado de error si falla la carga', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockStats.mockRejectedValue(new Error('stats offline'))

    render(await AdminPage({}))

    expect(screen.getByText('No se pudo cargar el resumen')).toBeInTheDocument()
    expect(screen.getByText('stats offline')).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith('[AdminPage] Error cargando estadísticas:', expect.any(Error))
    consoleError.mockRestore()
  })

  it('propaga las redirecciones de Next', async () => {
    mockStats.mockRejectedValue(new Error('NEXT_REDIRECT'))
    await expect(AdminPage({})).rejects.toThrow('NEXT_REDIRECT')
  })
})
