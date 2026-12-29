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

const review = {
  checked: 2, accounts: 2, checked_entries: 6, ledger_entries: 6,
  invalid_accounts: 0, invalid_entries: 0, invalid_credits: 0, invalid_transfers: 0, invalid_games: 0,
}

const baseStats: AdminDashboardStats = {
  activeUsers: 12,
  totalLedgerBalance: 1_500_000,
  totalUsersBalance: 1_500_000,
  fraudAccountsCount: 2,
  activeGames: 4,
  occupiedSeats: null,
  activeGamesSource: 'estimacion',
  ledgerIntegrityStatus: 'OPERATIVO',
  ledgerIntegrityDiff: 0,
  ledgerReview: review,
  pendingSupport: 5,
  pendingAlerts: 6,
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

    expect(screen.queryByRole('link', { name: /depósitos|retiros/i })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /incidentes de recovery/i })).toHaveTextContent('Al día')
    expect(screen.getByRole('link', { name: /dispositivo compartido/i })).toHaveAttribute('href', '/admin/users?q=fraud')
    expect(screen.getByText('16 elementos pendientes')).toBeInTheDocument()

    expect(screen.queryByLabelText('Estado Bóveda')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveTextContent('Sin diferencias')
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveTextContent('2 de 2')
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveTextContent('6 de 6')
    expect(screen.getByLabelText('Estado Motor de juego')).toHaveAttribute('data-tone', 'warning')

    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('7')
    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('Estimación')
    expect(screen.getByRole('link', { name: /^rake/i })).toHaveTextContent('+100%')
    expect(screen.getByRole('link', { name: /partidas jugadas/i })).toHaveTextContent('Sin periodo previo')
    expect(screen.getByRole('img', { name: /rake diario: 2 puntos/i })).toBeInTheDocument()
  })

  it('no declara la bandeja al día si falta comprobar los dispositivos', async () => {
    mockStats.mockResolvedValueOnce({ ...baseStats, pendingAlerts: 0, pendingSupport: 0, fraudAccountsCount: null })
    mockMetrics.mockResolvedValueOnce({ ok: true, metrics: { ...metrics, openDisputes: 0, openIssues: 0, openRecoveryIncidents: 0 } })
    render(await AdminPage({}))
    expect(screen.getByText('Revisión de dispositivos pendiente')).toBeVisible()
    expect(screen.queryByText('Todo al día')).toBeNull()
    expect(screen.queryByRole('link', { name: /dispositivo compartido/i })).toBeNull()
  })

  it('señala fallos de integridad aunque los saldos globales coincidan', async () => {
    mockMetrics.mockResolvedValue({ ok: false, warning: 'Métricas no disponibles' })
    mockStats.mockResolvedValue({
      ...baseStats,
      fraudAccountsCount: 0, pendingSupport: 0, pendingAlerts: 0,
      ledgerIntegrityStatus: 'CRÍTICO',
      ledgerReview: { ...review, invalid_accounts: 2, invalid_credits: 1 },
    })
    render(await AdminPage({}))
    const ledger = screen.getByLabelText('Estado Libro mayor')
    expect(ledger).toHaveAttribute('data-tone', 'danger')
    expect(ledger).not.toHaveTextContent('Sin diferencias')
    expect(ledger).toHaveTextContent(/anomalías/i)
    expect(ledger).toHaveTextContent(/cuentas con errores\s*2/i)
    expect(ledger).toHaveTextContent(/abonos con errores\s*1/i)
    expect(screen.queryByText('Todo al día')).toBeNull()
  })

  it.each([null, { ...review, checked: 1 }])('distingue cobertura incompleta de una conciliación a cero (%#)', async ledgerReview => {
    mockStats.mockResolvedValue({
      ...baseStats, ledgerReview, ledgerIntegrityStatus: 'INCOMPLETO',
      totalUsersBalance: null, totalLedgerBalance: null, ledgerIntegrityDiff: null,
    })
    render(await AdminPage({}))
    const ledger = screen.getByLabelText('Estado Libro mayor')
    expect(ledger).toHaveAttribute('data-tone', 'warning')
    expect(ledger).toHaveTextContent('Incompleto')
    expect(ledger).not.toHaveTextContent('Sin diferencias')
    expect(ledger).not.toHaveTextContent('0 fichas')
    expect(ledger).toHaveTextContent(ledgerReview ? '1 de 2' : 'Sin datos')
    expect(screen.getByRole('link', { name: /fichas en plataforma/i })).toHaveTextContent('No disponible')
  })

  it('usa 30 días cuando lo pide la URL y degrada si la RPC falla', async () => {
    mockMetrics.mockResolvedValue({ ok: false, warning: 'get_admin_dashboard_metrics no disponible' })
    mockStats.mockResolvedValue({
      ...baseStats,
      ledgerIntegrityStatus: 'CRÍTICO',
      ledgerIntegrityDiff: 50,
      warnings: [],
      activeGamesSource: 'motor',
      fetchedAt: '',
    })

    render(await AdminPage({ searchParams: Promise.resolve({ period: '30' }) }))

    expect(mockMetrics).toHaveBeenCalledWith(30)
    expect(screen.getByRole('link', { name: /jugadores en mesa/i })).toHaveTextContent('—')
    expect(screen.getByLabelText('Advertencias dashboard')).toHaveTextContent('get_admin_dashboard_metrics')
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveAttribute('data-tone', 'danger')
    expect(screen.getByLabelText('Estado Libro mayor')).toHaveTextContent('Diferencia 0,5 fichas')
    expect(screen.getByLabelText('Estado Motor de juego')).toHaveAttribute('data-tone', 'success')
    expect(screen.queryByText(/Actualizado/)).not.toBeInTheDocument()
    expect(screen.getByText('Sin datos para el periodo')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^rake/i })).toHaveTextContent('—')
    expect(screen.getByText('Volumen apostado').parentElement?.parentElement).toHaveTextContent('—')
    expect(screen.getByText('Rake histórico').parentElement?.parentElement).toHaveTextContent('—')
    expect(screen.queryByText('últimas 24 h')).not.toBeInTheDocument()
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
