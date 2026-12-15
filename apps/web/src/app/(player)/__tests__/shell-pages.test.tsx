import { render, screen } from '@testing-library/react'
import DashboardPage from '../dashboard/page'
import LobbyPage, { dynamic, revalidate } from '../lobby/page'
import WalletPage from '../wallet/page'
import LeaderboardPage from '../leaderboard/page'
import { getWalletData } from '@/app/actions/wallet'
import { getMyStats } from '@/app/actions/stats'
import { getLobbyTables } from '@/app/actions/admin-tables'
import { getLeaderboard } from '@/app/actions/social-actions'

import { prepareBetaPlayer } from '@/lib/security/beta-campaign'

jest.mock('@/lib/security/beta-campaign', () => ({
  prepareBetaPlayer: jest.fn().mockResolvedValue({ userId: 'player' }),
}))

jest.mock('@/app/actions/wallet', () => ({
  getWalletData: jest.fn(),
}))

jest.mock('@/app/actions/stats', () => ({
  getMyStats: jest.fn(),
}))

jest.mock('@/app/actions/admin-tables', () => ({
  getLobbyTables: jest.fn(),
}))

jest.mock('@/app/actions/social-actions', () => ({
  getLeaderboard: jest.fn(),
}))

jest.mock('@/components/dashboard/PlayerDashboard', () => ({
  PlayerDashboard: ({ initialData, stats, initialAccessError }: { initialData: unknown; stats: unknown; initialAccessError?: string }) => (
    <div data-testid="player-dashboard">
      {initialAccessError} Dashboard: {initialData ? 'con datos' : 'sin datos'} Stats: {stats ? 'con stats' : 'sin stats'}
    </div>
  ),
}))

jest.mock('@/components/game/Lobby', () => ({
  Lobby: ({ lobbyTables }: { lobbyTables?: { common: unknown[]; custom: unknown[] } }) => (
    <div data-testid="lobby">{lobbyTables ? `Comunes: ${lobbyTables.common.length} Custom: ${lobbyTables.custom.length}` : 'Sin configuración'}</div>
  ),
}))

jest.mock('@/components/wallet/WalletContent', () => ({
  WalletContent: ({ wallet, transactions }: { wallet: { balance_cents: number }; transactions: unknown[] }) => (
    <div data-testid="wallet-content">Saldo: {wallet.balance_cents} Movimientos: {transactions.length}</div>
  ),
}))

jest.mock('../leaderboard/_components/leaderboard-table', () => ({
  LeaderboardTable: ({ data, category }: { data: unknown[]; category: string }) => (
    <div data-testid="leaderboard-table">{category}: {data.length}</div>
  ),
}))

const mockGetWalletData = getWalletData as jest.MockedFunction<typeof getWalletData>
const mockGetMyStats = getMyStats as jest.MockedFunction<typeof getMyStats>
const mockGetLobbyTables = getLobbyTables as jest.MockedFunction<typeof getLobbyTables>
const mockGetLeaderboard = getLeaderboard as jest.MockedFunction<typeof getLeaderboard>

describe('player shell pages', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetMyStats.mockResolvedValue(null)
  })

  it('dashboard pasa datos de wallet y estadísticas al panel del jugador', async () => {
    mockGetWalletData.mockResolvedValue({ wallet: { balance_cents: 125000 }, transactions: [] } as never)
    mockGetMyStats.mockResolvedValue({ games_played: 1, games_won: 1, current_streak: 1 } as never)

    render(await DashboardPage())

    expect(mockGetWalletData).toHaveBeenCalledTimes(1)
    expect(mockGetMyStats).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('player-dashboard')).toHaveTextContent('con datos')
    expect(screen.getByTestId('player-dashboard')).toHaveTextContent('con stats')
  })

  it('dashboard usa null si wallet responde error', async () => {
    mockGetWalletData.mockResolvedValue({ error: 'No autenticado' } as never)

    render(await DashboardPage())

    expect(screen.getByTestId('player-dashboard')).toHaveTextContent('sin datos')
  })

  it('el inicio indica al usuario cuándo la campaña está cerrada', async () => {
    mockGetWalletData.mockResolvedValue({ error: 'Beta 1 en pausa', betaAccessDenied: true })
    render(await DashboardPage())
    expect(screen.getByTestId('player-dashboard')).toHaveTextContent('Beta 1 en pausa')
  })

  it('dashboard tolera que getMyStats falle', async () => {
    mockGetWalletData.mockResolvedValue({ wallet: { balance_cents: 1 }, transactions: [] } as never)
    mockGetMyStats.mockRejectedValue(new Error('boom'))

    render(await DashboardPage())

    expect(screen.getByTestId('player-dashboard')).toHaveTextContent('sin stats')
  })

  it('sin confirmación de campaña el lobby ofrece reintentar sin cargar mesas ni sockets', async () => {
    jest.mocked(prepareBetaPlayer).mockResolvedValueOnce({ error: 'La Beta 1 está en pausa.' })
    render(await LobbyPage())
    expect(screen.getByText('La Beta 1 está en pausa.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a intentar' })).toHaveAttribute('href', '/lobby')
    expect(mockGetLobbyTables).not.toHaveBeenCalled()
    expect(screen.queryByTestId('lobby')).not.toBeInTheDocument()
  })

  it('lobby es dinámico y entrega mesas comunes/custom al componente realtime', async () => {
    mockGetLobbyTables.mockResolvedValue({
      common: [{ id: 'table-common' }],
      custom: [{ id: 'table-custom' }, { id: 'table-vip' }],
    } as never)

    render(await LobbyPage())

    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
    expect(screen.getByTestId('lobby')).toHaveTextContent('Comunes: 1 Custom: 2')
  })

  it('lobby distingue una carga fallida de listas vacías', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetLobbyTables.mockRejectedValue(new Error('redis offline'))

    render(await LobbyPage())

    expect(screen.getByTestId('lobby')).toHaveTextContent('Sin configuración')
    expect(consoleError).toHaveBeenCalledWith('[LobbyPage] Error fetching lobby tables:', expect.any(Error))
    consoleError.mockRestore()
  })

  it('wallet renderiza contenido cuando hay datos', async () => {
    mockGetWalletData.mockResolvedValue({ wallet: { balance_cents: 99000 }, transactions: [{ id: 'tx-1' }] } as never)

    render(await WalletPage())

    expect(screen.getByTestId('wallet-content')).toHaveTextContent('Saldo: 99000 Movimientos: 1')
  })

  it('wallet muestra alerta de error si falla la carga', async () => {
    mockGetWalletData.mockResolvedValue({ error: 'Sesion expirada' } as never)

    render(await WalletPage())

    expect(screen.getByText(/no pudimos cargar tu billetera/i)).toBeInTheDocument()
    expect(screen.getByText('Sesion expirada')).toBeInTheDocument()
  })

  it('leaderboard usa categoria por defecto y tabs con enlaces', async () => {
    mockGetLeaderboard.mockResolvedValue([{ user_id: 'user-1' }] as never)

    render(await LeaderboardPage({ searchParams: Promise.resolve({}) }))

    expect(mockGetLeaderboard).toHaveBeenCalledWith('all-time', 'top_ganadores')
    expect(screen.getByRole('heading', { name: 'Salón de la Fama' })).toBeInTheDocument()
    expect(screen.getByTestId('leaderboard-table')).toHaveTextContent('top_ganadores: 1')
    expect(screen.getByRole('link', { name: /mejor racha/i })).toHaveAttribute('href', '/leaderboard?category=mejor_racha')
  })

  it('leaderboard respeta categoria seleccionada', async () => {
    mockGetLeaderboard.mockResolvedValue([] as never)

    render(await LeaderboardPage({ searchParams: Promise.resolve({ category: 'maestro_primera' }) }))

    expect(mockGetLeaderboard).toHaveBeenCalledWith('all-time', 'maestro_primera')
    expect(screen.getByTestId('leaderboard-table')).toHaveTextContent('maestro_primera: 0')
  })
})
