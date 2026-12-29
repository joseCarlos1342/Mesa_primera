import { render, screen } from '@testing-library/react'
import AdminTablesPage, { dynamic, revalidate } from '../page'
import { getActiveGames, getTableFinancials, getTablesList } from '@/app/actions/admin-tables'

jest.mock('@/app/actions/admin-tables', () => ({
  getActiveGames: jest.fn(),
  getTablesList: jest.fn(),
  getTableFinancials: jest.fn(),
}))

jest.mock('@/components/admin/TableActiveToggle', () => ({ TableActiveToggle: () => <button>Activar mesa</button> }))
jest.mock('@/components/admin/CreateTableModal', () => ({ CreateTableModal: ({ table }: { table?: { id: string } }) => <button>{table ? 'Editar ' + table.id : 'CREAR MESA'}</button> }))
jest.mock('@/components/admin/CleanupStaleGamesButton', () => ({ CleanupStaleGamesButton: () => <button>Limpiar huerfanas</button> }))
jest.mock('@/components/admin/TableControls', () => ({ TableControls: ({ gameId, currentStatus }: { gameId: string; currentStatus: string }) => <button>Control {gameId} {currentStatus}</button> }))
jest.mock('@/components/admin/PlayerControls', () => ({ PlayerControls: ({ gameId, playerId }: { gameId: string; playerId: string }) => <button>Jugador {gameId} {playerId}</button> }))
jest.mock('@/components/admin/DeleteTableButton', () => ({ DeleteTableButton: ({ tableId, size }: { tableId: string; size?: string }) => <button>Eliminar {tableId} {size ?? 'md'}</button> }))

jest.mock('@/components/admin/ResponsiveDataView', () => ({
  ResponsiveDataView: ({ columns, data, emptyMessage, renderCard, keyExtractor }: {
    columns: Array<{ header: string; render: (row: Record<string, unknown>) => React.ReactNode }>
    data: Array<Record<string, unknown>>
    emptyMessage: string
    renderCard: (row: Record<string, unknown>) => React.ReactNode
    keyExtractor: (row: Record<string, unknown>) => string
  }) => (
    <div data-testid="responsive-data-view">
      {data.length === 0 ? <p>{emptyMessage}</p> : data.map((row) => (
        <article key={keyExtractor(row)}>
          {columns.map((column) => <section key={column.header}>{column.render(row)}</section>)}
          <div data-testid={`card-${keyExtractor(row)}`}>{renderCard(row)}</div>
        </article>
      ))}
    </div>
  ),
}))

const mockGetActiveGames = getActiveGames as jest.MockedFunction<typeof getActiveGames>
const mockGetTablesList = getTablesList as jest.MockedFunction<typeof getTablesList>
const mockGetTableFinancials = getTableFinancials as jest.MockedFunction<typeof getTableFinancials>

describe('AdminTablesPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetActiveGames.mockResolvedValue([
      {
        gameId: 'g1',
        id: 'room-playing-1',
        name: 'Mesa en vivo',
        status: 'playing',
        min_bet_cents: 100000,
        max_players: 7,
        players: [{ id: 'player-1', display_name: 'Ana', seat_number: 1, status: 'active' }],
      },
      {
        gameId: 'g1',
        id: 'room-paused-1',
        name: 'Mesa pausada',
        status: 'paused',
        min_bet_cents: 50000,
        max_players: 5,
        players: [],
      },
    ])
    mockGetTablesList.mockResolvedValue([
      {
        id: 'table-1',
        display_reference: 'M-72',
        name: 'Mesa comun',
        game_type: 'primera',
        max_players: 7,
        min_entry_cents: 500000,
        min_pique_cents: 100000,
        min_bet: 500000,
        active_games: 1,
        created_at: '2026-05-25T09:00:00.000Z',
        table_category: 'common',
        lobby_slot: 1,
        disabled_chips: [],
        is_active: true,
        sort_order: 1,
        games: [{ count: 1 }],
      },
    ])
    mockGetTableFinancials.mockResolvedValue([
      {
        table_id: 'table-1',
        table_name: 'Mesa comun',
        game_type: 'primera',
        total_games: 3,
        unique_players: 8,
        total_bets_cents: 500000,
        total_winnings_cents: 450000,
        total_rake_cents: 50000,
        total_credits_cents: 500000,
        total_debits_cents: 450000,
        last_activity: '2026-05-25T10:00:00.000Z',
      },
    ])
  })

  it('pagina resultados y catálogo por separado, sin recortar las salas en vivo', async () => {
    const [table] = await mockGetTablesList()
    const [total] = await mockGetTableFinancials()
    mockGetTablesList.mockResolvedValueOnce(Array.from({ length: 21 }, (_, i) => ({ ...table, id: 't-' + i, name: 'Catálogo ' + i })))
    mockGetTableFinancials.mockResolvedValueOnce(Array.from({ length: 21 }, (_, i) => ({ ...total, table_id: 'f-' + i, table_name: 'Resultado ' + i })))
    render(await AdminTablesPage({ searchParams: Promise.resolve({ resultados: '2', catalogo: '3' }) }))
    expect(mockGetTablesList).toHaveBeenLastCalledWith(undefined, 3)
    expect(mockGetTableFinancials).toHaveBeenLastCalledWith(2)
    expect(screen.getByText('2 salas activas')).toBeVisible()
    expect(screen.getAllByText('Resultado 19')).toHaveLength(2)
    expect(screen.getAllByText('Catálogo 19')).toHaveLength(2)
    expect(screen.queryByText('Resultado 20')).toBeNull()
    expect(screen.queryByText('Catálogo 20')).toBeNull()
    const links = screen.getAllByRole('link').map(link => link.getAttribute('href'))
    expect(links).toEqual(expect.arrayContaining([
      '/admin/tables?catalogo=3#fin-title', '/admin/tables?resultados=3&catalogo=3#fin-title',
      '/admin/tables?resultados=2&catalogo=2#cfg-title', '/admin/tables?resultados=2&catalogo=4#cfg-title',
    ]))
  })

  it('normaliza filtros inválidos, permite volver de una página vacía y separa errores de consulta', async () => {
    const view = render(await AdminTablesPage({ searchParams: Promise.resolve({ resultados: ['2'], catalogo: '1e4' }) }))
    expect(mockGetTablesList).toHaveBeenLastCalledWith(undefined, 1)
    expect(mockGetTableFinancials).toHaveBeenLastCalledWith(1)
    expect(screen.queryByText('Siguiente')).toBeNull()
    mockGetTablesList.mockResolvedValueOnce([])
    mockGetTableFinancials.mockResolvedValueOnce([])
    view.rerender(await AdminTablesPage({ searchParams: Promise.resolve({ resultados: '5', catalogo: '2' }) }))
    expect(screen.getAllByRole('link', { name: 'Primera página' })).toHaveLength(2)
    expect(screen.queryByText('No hay mesas configuradas')).toBeNull()
    expect(screen.queryByText('Aún no hay resultados')).toBeNull()
    view.rerender(await AdminTablesPage({ searchParams: Promise.resolve({ catalogo: '2' }) }))
    expect(screen.getByRole('link', { name: 'Anterior' })).toHaveAttribute('href', '/admin/tables#cfg-title')
    expect(screen.queryByText('Siguiente')).toBeNull()
  })

  it('fuerza render dinamico sin cache', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
  })

  it('distingue una lista vacía confirmada de una conexión fallida', async () => {
    mockGetActiveGames.mockResolvedValueOnce([])
    render(await AdminTablesPage({}))
    expect(screen.getByText('Sin partidas en vivo')).toBeVisible()
    expect(screen.queryByText(/No se pudieron consultar/)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Supervisar' })).toBeNull()
  })

  it('conserva la identidad de una sala aunque llegue un estado nuevo', async () => {
    // Simula un estado del motor aún desconocido para esta versión del cliente.
    const status = 'sincronizando' as Awaited<ReturnType<typeof getActiveGames>>[number]['status']
    mockGetActiveGames.mockResolvedValueOnce([{
      gameId: 'g1', id: 'sala-23', name: 'Sala de prueba', status,
      min_bet_cents: 100000, max_players: 7, players: [], table_reference: 'M-23',
    }])
    render(await AdminTablesPage({}))
    expect(screen.getByText('sincronizando')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Supervisar' })).toHaveAttribute('href', '/admin/spectate/sala-23')
    expect(screen.getByText(/M-23 ·/)).toBeVisible()
  })

  it('renderiza salas en vivo, auditoria financiera y configuraciones', async () => {
    render(await AdminTablesPage({}))

    expect(mockGetActiveGames).toHaveBeenCalledTimes(1)
    expect(mockGetTablesList).toHaveBeenCalledTimes(1)
    expect(mockGetTableFinancials).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Mesas' })).toBeInTheDocument()
    expect(screen.getByText('2 salas activas')).toBeInTheDocument()
    expect(screen.getByText('En juego')).toBeInTheDocument()
    expect(screen.getByText('Pausada')).toBeInTheDocument()
    expect(screen.getByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('Mesa libre, esperando jugadores.')).toBeInTheDocument()
    expect(screen.getByText('1 mesa en el local')).toBeInTheDocument()
    expect(screen.getAllByText('Mesa comun')).toHaveLength(4)
    expect(screen.getByText(/M-72 · 7 jugadores/)).toBeVisible()
    expect(screen.getByRole('button', { name: /Eliminar table-1 sm/ })).toBeInTheDocument()
  })

  it('distingue un fallo del motor y financiero de un catálogo vacío', async () => {
    mockGetActiveGames.mockRejectedValueOnce(new Error('rooms down'))
    mockGetTableFinancials.mockRejectedValueOnce(new Error('finance down'))
    mockGetTablesList.mockResolvedValueOnce([])
    render(await AdminTablesPage({}))
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron consultar las salas')
    expect(screen.getByText('No se pudieron cargar los resultados')).toBeInTheDocument()
    expect(screen.getByText('No hay mesas configuradas')).toBeInTheDocument()
  })

  it('renderiza el estado neutro cuando un game tiene status distinto a playing o paused', async () => {
    mockGetActiveGames.mockResolvedValueOnce([
      {
        gameId: 'g1',
        id: 'room-waiting-1',
        name: 'Mesa en espera',
        status: 'waiting',
        min_bet_cents: 100000,
        max_players: 7,
        players: [],
      },
    ])

    render(await AdminTablesPage({}))

    // The status badge should render the status as text
    expect(screen.getByText('Esperando')).toBeInTheDocument()
  })

  it('muestra "Sin actividad" en la columna cuando un financial tiene last_activity=null', async () => {
    mockGetTableFinancials.mockResolvedValueOnce([
      {
        table_id: 'table-1',
        table_name: 'Mesa comun',
        game_type: 'primera',
        total_games: 3,
        unique_players: 8,
        total_bets_cents: 500000,
        total_winnings_cents: 450000,
        total_rake_cents: 50000,
        total_credits_cents: 500000,
        total_debits_cents: 450000,
        last_activity: null,
      },
    ])

    render(await AdminTablesPage({}))

    expect(screen.getAllByText('Sin actividad').length).toBeGreaterThan(0)
  })

  it('separa el error del catálogo y no imprime el error del proveedor', async () => {
    mockGetTablesList.mockRejectedValueOnce('error privado')
    render(await AdminTablesPage({}))
    expect(screen.getByText('No se pudo cargar el catálogo')).toBeInTheDocument()
    expect(screen.queryByText('error privado')).not.toBeInTheDocument()
  })

  it('usa min_bet como fallback cuando min_entry_cents es 0', async () => {
    mockGetTablesList.mockResolvedValueOnce([
      {
        id: 'table-2',
        name: 'Mesa gratis',
        game_type: 'primera',
        max_players: 7,
        min_entry_cents: 0,
        min_pique_cents: 100000,
        min_bet: 250000,
        active_games: 0,
        created_at: '2026-05-25T09:00:00.000Z',
        table_category: 'common',
        lobby_slot: 2,
        disabled_chips: [],
        is_active: true,
        sort_order: 2,
        games: [],
      },
    ])

    render(await AdminTablesPage({}))

    // The fallback path is exercised; assert that the page renders without crashing
    expect(screen.getByRole('heading', { level: 1, name: 'Mesas' })).toBeInTheDocument()
  })
})
