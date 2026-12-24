import { fireEvent, render, screen, within } from '@testing-library/react'
import PlayerReplaysPage from '../page'
import MesaDetailPage from '../mesa/[roomId]/page'
import ReplayViewer from '../[gameId]/page'
import { getPlayerMesaReplays, getPlayerReplayDetail, getPlayerReplaysForRoom } from '@/app/actions/replays'

const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  useRouter: () => ({ refresh: mockRefresh }),
}))

jest.mock('@/app/actions/replays', () => ({
  getPlayerMesaReplays: jest.fn(),
  getPlayerReplayDetail: jest.fn(),
  getPlayerReplaysForRoom: jest.fn(),
}))

jest.mock('@/components/replay/ReplayController', () => ({
  ReplayController: ({ frames }: { frames: unknown[] }) => <div data-testid="replay-controller">Frames: {frames.length}</div>,
}))

jest.mock('@/components/replay/LandscapeLockOverlay', () => ({
  LandscapeLockOverlay: () => <div data-testid="landscape-lock" />,
}))

// PlayingCard usa next/image; lo reducimos a un <img> simple para las aserciones.
jest.mock('@/components/landing/PlayingCard', () => ({
  PlayingCard: ({ card }: { card: { rank: number; suit: string } }) => (
    <img data-testid="playing-card" alt={`${card.rank}-${card.suit}`} />
  ),
}))

const mockGetPlayerMesaReplays = getPlayerMesaReplays as jest.MockedFunction<typeof getPlayerMesaReplays>
const mockGetPlayerReplayDetail = getPlayerReplayDetail as jest.MockedFunction<typeof getPlayerReplayDetail>
const mockGetPlayerReplaysForRoom = getPlayerReplaysForRoom as jest.MockedFunction<typeof getPlayerReplaysForRoom>

const mesaReplay = {
  room_id: 'room-alpha-123456',
  table_name: 'Mesa Dorada',
  first_played_at: '2026-05-28T10:00:00.000Z',
  last_played_at: '2026-05-28T10:45:00.000Z',
  players: [{ nickname: 'Ana' }, { nickname: 'Luis' }, { nickname: 'Ana' }],
  game_count: 3,
  total_net_result: 150000,
}

const roomGameReplay = {
  game_id: 'game-alpha',
  played_at: '2026-05-28T10:30:00.000Z',
  is_winner: true,
  players: [{ nickname: 'Luis' }, { nickname: 'Marta' }],
  total_pot: 450000,
  net_result: 120000,
}

const fullReplay = {
  game_id: 'game-alpha-123456',
  created_at: '2026-05-28T10:30:00.000Z',
  version: 2,
  players: [{ userId: 'user-1', nickname: 'Ana' }],
  frames: [{ players: [{ id: 'session-1', nickname: 'Ana' }] }],
  pot_breakdown: { totalPot: 500000, piquePot: 100000 },
  final_hands: {
    'user-1': { nickname: 'Ana', handType: 'PRIMERA', cards: '1-O,7-E' },
  },
  timeline: [{ event: 'action', action: 'apostar', player: 'session-1', amount: 50000, time: '2026-05-28T10:35:00.000Z' }],
}

describe('player replay pages', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'error').mockImplementation(() => {})
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as never
    mockGetPlayerReplayDetail.mockResolvedValue(null)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('muestra el estado vacío cuando el jugador no tiene mesas grabadas', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [] } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({}) }))

    expect(mockGetPlayerMesaReplays).toHaveBeenCalledWith({ period: '7d', from: undefined, to: undefined })
    expect(screen.getByRole('heading', { name: 'Repeticiones' })).toBeInTheDocument()
    expect(screen.getByText('No hay partidas en este periodo')).toBeInTheDocument()
    // Periodo 7d (distinto de "all") → enlace "Ver todas".
    expect(screen.getByRole('link', { name: /ver todas/i })).toHaveAttribute('href', '/replays?period=all')
  })

  it('ofrece "Ir a las mesas" en el estado vacío con el periodo total y sin rango', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [] } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({ period: 'all' }) }))

    expect(screen.getByRole('link', { name: /ir a las mesas/i })).toHaveAttribute('href', '/lobby')
  })

  it('ofrece "Ver todas" en el estado vacío cuando el periodo no es el total', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [] } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({ period: '30d' }) }))

    expect(screen.getByRole('link', { name: /ver todas/i })).toHaveAttribute('href', '/replays?period=all')
  })

  it('lista mesas jugadas con jugadores únicos, resultado y enlace al detalle', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [mesaReplay] } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText('Mesa Dorada')).toBeInTheDocument()
    // Jugadores únicos unidos por coma.
    expect(screen.getByText('Ana, Luis')).toBeInTheDocument()
    // Resultado neto positivo → "+1.500" (150000 centavos / 100).
    expect(screen.getByText('+1.500')).toBeInTheDocument()
    expect(screen.getByText('3 partidas')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /mesa dorada/i })).toHaveAttribute(
      'href',
      '/replays/mesa/room-alpha-123456',
    )
  })

  it('usa el nombre de mesa por defecto y resultado negativo o neutro', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({
      ok: true,
      rows: [
        { ...mesaReplay, room_id: 'room-loss-123456', table_name: null, players: [], total_net_result: -75000, game_count: 1 },
        { ...mesaReplay, room_id: 'room-even-123456', table_name: '', players: null, total_net_result: 0, game_count: 1 },
      ],
    } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText(/2 mesas jugadas/)).toBeInTheDocument()
    expect(screen.getAllByText('Mesa')).toHaveLength(2)
    expect(screen.getByText('−750')).toBeInTheDocument()
    expect(screen.getByText('0')).toBeInTheDocument()
  })

  it('lista una sola mesa en singular y aplica un periodo válido del query', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [{ ...mesaReplay, game_count: 1 }] } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({ period: '90d' }) }))

    expect(mockGetPlayerMesaReplays).toHaveBeenCalledWith({ period: '90d', from: undefined, to: undefined })
    expect(screen.getByText(/1 mesa jugada/)).toBeInTheDocument()
    expect(screen.getByText('1 partida')).toBeInTheDocument()
    // El enlace conserva el periodo no-7d en el query.
    expect(screen.getByRole('link', { name: /mesa dorada/i })).toHaveAttribute(
      'href',
      '/replays/mesa/room-alpha-123456?period=90d',
    )
  })

  it('aplica fechas personalizadas del query al listar mesas', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: true, rows: [] } as never)

    render(
      await PlayerReplaysPage({
        searchParams: Promise.resolve({ from: '2026-01-01', to: '2026-02-01' }),
      }),
    )

    expect(mockGetPlayerMesaReplays).toHaveBeenCalledWith({ period: '7d', from: '2026-01-01', to: '2026-02-01' })
  })

  it('no muestra "0 mesas jugadas" y ofrece reintento con los filtros si falla la RPC', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: false, code: 'unavailable' } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({ period: '30d' }) }))

    expect(screen.queryByText(/0 mesas jugadas/)).not.toBeInTheDocument()
    expect(screen.queryByText('No hay partidas en este periodo')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos cargar tus mesas jugadas/i)
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('trata una respuesta nula de la RPC como fallo, no como lista vacía', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: false, code: 'unavailable' } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({}) }))

    expect(screen.queryByText('No hay partidas en este periodo')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('ofrece iniciar sesión cuando no hay sesión', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: false, code: 'unauthenticated' } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByRole('alert')).toHaveTextContent(/sesión/i)
    expect(screen.getByRole('link', { name: /iniciar sesión/i })).toHaveAttribute('href', '/login/player')
  })

  it('ofrece una salida segura con filtros inválidos sin conservarlos', async () => {
    mockGetPlayerMesaReplays.mockResolvedValue({ ok: false, code: 'invalid_filters' } as never)

    render(await PlayerReplaysPage({ searchParams: Promise.resolve({ from: 'fecha-mala' }) }))

    expect(screen.getByRole('alert')).toHaveTextContent(/filtros|fechas/i)
    expect(screen.getByRole('link', { name: /elegir otras fechas/i })).toHaveAttribute('href', '/replays')
  })

  it('al reintentar pide refrescar la ruta y muestra las mesas tras la nueva consulta', async () => {
    mockGetPlayerMesaReplays.mockResolvedValueOnce({ ok: false, code: 'unavailable' } as never)

    const props = { searchParams: Promise.resolve({ period: 'all' }) }
    const { rerender } = render(await PlayerReplaysPage(props))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    mockGetPlayerMesaReplays.mockResolvedValueOnce({ ok: true, rows: [mesaReplay] } as never)
    mockRefresh.mockImplementationOnce(async () => rerender(await PlayerReplaysPage(props)))
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    await screen.findByText('Mesa Dorada')
    expect(mockGetPlayerMesaReplays).toHaveBeenCalledTimes(2)
    expect(mockGetPlayerMesaReplays).toHaveBeenLastCalledWith(expect.objectContaining({ period: 'all' }))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Mesa Dorada')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /mesa dorada/i })).toHaveAttribute(
      'href',
      '/replays/mesa/room-alpha-123456?period=all',
    )
  })

  it('muestra el estado vacío del detalle de mesa sin partidas', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: true, rows: [] } as never)

    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-empty' }) }))

    expect(mockGetPlayerReplaysForRoom).toHaveBeenCalledWith('room-empty', { period: '7d', from: undefined, to: undefined })
    expect(screen.getByText('No hay partidas grabadas')).toBeInTheDocument()
  })

  it('aplica el periodo y rango del query al detalle de mesa y muestra rivales', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: true, rows: [roomGameReplay] } as never)

    render(
      await MesaDetailPage({
        params: Promise.resolve({ roomId: 'room-alpha-123456' }),
        searchParams: Promise.resolve({ period: '30d', from: '2026-01-01', to: '2026-02-01' }),
      }),
    )

    expect(mockGetPlayerReplaysForRoom).toHaveBeenCalledWith('room-alpha-123456', {
      period: '30d',
      from: '2026-01-01',
      to: '2026-02-01',
    })
    expect(screen.getByText(/1 partida ·/)).toBeInTheDocument()
    // Rivales presentes se listan unidos.
    expect(screen.getByText(/Luis · Marta/)).toBeInTheDocument()
  })

  it('vincula la referencia pública de una partida con el replay correcto', async () => {
    const row = { ...roomGameReplay, display_reference: 'M-024' }
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: true, rows: [row] } as never)
    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-alpha-123456' }) }))
    expect(screen.getByRole('link', { name: /M-024 · Ganaste/ })).toHaveAttribute('href', '/replays/game-alpha')
  })

  it('lista partidas de una mesa con victoria, bote y enlace al replay', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: true, rows: [roomGameReplay] } as never)

    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-alpha-123456' }) }))

    expect(screen.getByRole('heading', { name: 'Partidas de la mesa' })).toBeInTheDocument()
    expect(screen.getByText('Ganaste')).toBeInTheDocument()
    // Bote 450000 centavos → 4.500; neto 120000 → +1.200
    expect(screen.getByText('4.500')).toBeInTheDocument()
    expect(screen.getByText('+1.200')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /ganaste/i })).toHaveAttribute('href', '/replays/game-alpha')
  })

  it('tolera jugadores nulos y resultado neutro en el detalle de mesa', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({
      ok: true,
      rows: [{
        ...roomGameReplay,
        game_id: 'game-neutro',
        is_winner: false,
        players: null,
        net_result: 0,
      }],
    } as never)

    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-x' }) }))

    expect(screen.getByText('Perdiste')).toBeInTheDocument()
    // net_result 0 → Money sin dirección (neutro).
    expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(1)
  })

  it('lista derrota de mesa sin rivales visibles', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({
      ok: true,
      rows: [{
        ...roomGameReplay,
        game_id: 'game-loss',
        is_winner: false,
        players: [],
        net_result: -30000,
      }],
    } as never)

    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-loss-123456' }) }))

    expect(screen.getByText('Perdiste')).toBeInTheDocument()
    expect(screen.getByText('−300')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /perdiste/i })).toHaveAttribute('href', '/replays/game-loss')
  })

  it('no muestra "0 partidas" y ofrece reintento con filtros y sala codificada si falla la RPC', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: false, code: 'unavailable' } as never)

    render(
      await MesaDetailPage({
        params: Promise.resolve({ roomId: 'sala/uno 1' }),
        searchParams: Promise.resolve({ period: '90d', from: '2026-01-01' }),
      }),
    )

    expect(mockGetPlayerReplaysForRoom).toHaveBeenCalledWith('sala/uno 1', {
      period: '90d',
      from: '2026-01-01',
      to: undefined,
    })
    expect(screen.queryByText(/0 partidas/)).not.toBeInTheDocument()
    expect(screen.queryByText('No hay partidas grabadas')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    // La vuelta al listado conserva los filtros y no la sala.
    expect(screen.getByRole('link', { name: /repeticiones/i })).toHaveAttribute(
      'href',
      '/replays?period=90d&from=2026-01-01',
    )
  })

  it('ofrece iniciar sesión en el detalle de mesa cuando no hay sesión', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: false, code: 'unauthenticated' } as never)

    render(await MesaDetailPage({ params: Promise.resolve({ roomId: 'room-1' }) }))

    expect(screen.getByRole('alert')).toHaveTextContent(/sesión/i)
    expect(screen.getByRole('link', { name: /iniciar sesión/i })).toHaveAttribute('href', '/login/player')
  })

  it('sale a la mesa sin filtros si el periodo o las fechas no son válidos', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValue({ ok: false, code: 'invalid_filters' } as never)

    render(
      await MesaDetailPage({
        params: Promise.resolve({ roomId: 'sala/uno 1' }),
        searchParams: Promise.resolve({ from: 'fecha-mala' }),
      }),
    )

    expect(screen.getByRole('alert')).toHaveTextContent(/filtros|fechas/i)
    expect(screen.getByRole('link', { name: /elegir otras fechas/i })).toHaveAttribute(
      'href',
      '/replays/mesa/sala%2Funo%201',
    )
  })

  it('reintenta el detalle de la misma mesa tras un fallo', async () => {
    mockGetPlayerReplaysForRoom.mockResolvedValueOnce({ ok: false, code: 'unavailable' } as never)

    const props = { params: Promise.resolve({ roomId: 'room-1' }) }
    const { rerender } = render(await MesaDetailPage(props))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    mockGetPlayerReplaysForRoom.mockResolvedValueOnce({ ok: true, rows: [roomGameReplay] } as never)
    mockRefresh.mockImplementationOnce(async () => rerender(await MesaDetailPage(props)))
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    await screen.findByText('Ganaste')
    expect(mockGetPlayerReplaysForRoom).toHaveBeenCalledTimes(2)
    expect(mockGetPlayerReplaysForRoom).toHaveBeenLastCalledWith('room-1', expect.any(Object))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Ganaste')).toBeInTheDocument()
  })

  it('el visor muestra el estado vacío cuando no encuentra el replay', async () => {
    mockGetPlayerReplayDetail.mockResolvedValue(null)

    render(<ReplayViewer params={Promise.resolve({ gameId: 'missing-game' })} />)

    expect(await screen.findByText('Repetición no encontrada')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /volver a repeticiones/i })).toHaveAttribute('href', '/replays')
  })

  it('el visor de jugador renderiza la reconstrucción visual, resumen y manos finales', async () => {
    mockGetPlayerReplayDetail.mockResolvedValue(fullReplay as never)

    render(<ReplayViewer params={Promise.resolve({ gameId: 'game-alpha-123456' })} />)

    expect(await screen.findByRole('heading', { name: 'Repetición de la partida' })).toBeInTheDocument()
    expect(screen.getByTestId('replay-controller')).toHaveTextContent('Frames: 1')
    // Secciones del detalle.
    expect(screen.getByRole('heading', { name: 'Resumen' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Manos finales' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Línea de tiempo' })).toBeInTheDocument()
    // handTypeLabel traduce PRIMERA → Primera.
    expect(screen.getByText('Primera')).toBeInTheDocument()
    // La línea de tiempo traduce la acción "apostar" → "Apuesta".
    expect(screen.getByText('Apuesta')).toBeInTheDocument()
    // No se expone seed ni modo admin en la vista de jugador.
    expect(screen.queryByText(/seed/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/modo admin/i)).not.toBeInTheDocument()
  })

  it('el visor oculta la sección de manos finales cuando no hay manos', async () => {
    mockGetPlayerReplayDetail.mockResolvedValue({
      ...fullReplay,
      final_hands: {},
      timeline: [],
    } as never)

    render(<ReplayViewer params={Promise.resolve({ gameId: 'game-sin-manos' })} />)

    expect(await screen.findByRole('heading', { name: 'Resumen' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Manos finales' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Línea de tiempo' })).toBeInTheDocument()
    expect(screen.getByText('No hay jugadas registradas para esta partida.')).toBeInTheDocument()
  })

  it('el visor traduce el descarte del timeline sin exponer cartas ajenas', async () => {
    mockGetPlayerReplayDetail.mockResolvedValue({
      ...fullReplay,
      timeline: [{ event: 'action', action: 'descartar', player: 'session-1', droppedCards: ['1-O', '7-E'] }],
    } as never)

    render(<ReplayViewer params={Promise.resolve({ gameId: 'game-alpha-123456' })} />)

    // En la línea de tiempo, el detalle muestra las cartas descartadas que llegan saneadas.
    const timeline = (await screen.findByRole('heading', { name: 'Línea de tiempo' })).closest('section')!
    expect(within(timeline).getByText(/Descarta 1-O, 7-E/)).toBeInTheDocument()
  })
})
