import { act, StrictMode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import GameRoomPage from '../page'
import { useParams } from 'next/navigation'
import { client } from '@/lib/colyseus'
import { createClient } from '@/utils/supabase/client'
import { resolveRecoveredRoom } from '@/app/actions/recovery'

jest.mock('@/app/actions/transfer', () => ({ getBetaTransferStatus: async () => ({ used: false }) }))

const push = jest.fn()
const routerMock = { push }

jest.mock('next/navigation', () => ({
  useParams: jest.fn(() => ({ id: 'room-123' })),
  useRouter: jest.fn(() => routerMock),
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function DynamicMock(props: Record<string, unknown>) {
    if ('phase' in props) {
      return (
        <div data-testid="board">
           Board {String(props.phase)} cards={String(props.myCards)} disabled={JSON.stringify(props.disabledChips)} juego={JSON.stringify(props.validJuegoOption)} validation={JSON.stringify(props.juegoValidation)} reopen={String(props.piqueReopenActive)} paso={JSON.stringify(props.pasoJuegoChoice)}
          <button onClick={() => (props.onPasoJuegoResolved as () => void)()}>Resolver paso</button>
          <button onClick={() => (props.onJuegoValidationResolved as () => void)()}>Resolver validación</button>
        </div>
      )
    }
    return <div data-testid="voice-chat">Voice {String(props.roomName)} {String(props.username)}</div>
  },
}))

jest.mock('@/hooks/useWakeLock', () => ({
  useWakeLock: jest.fn(),
}))

jest.mock('@/components/game/game-header', () => ({
  GameHeader: ({ onMenuClick }: { onMenuClick: () => void }) => <button onClick={onMenuClick}>Abrir menu</button>,
}))

jest.mock('@/components/game/RulesModal', () => ({
  RulesModal: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => isOpen ? <button onClick={onClose}>Reglas abiertas</button> : null,
}))

jest.mock('@/app/actions/support', () => ({ createSupportIssue: jest.fn() }))

jest.mock('@/components/game/TableHelpModal', () => ({
  TableHelpModal: ({ isOpen, roomId, userId, onClose }: { isOpen: boolean; roomId: string; userId: string; onClose: () => void }) => isOpen ? <button onClick={onClose}>Ayuda {roomId} {userId}</button> : null,
}))

let mockGateBlocked = false
jest.mock('@/components/game/RequirementsGate', () => ({
  RequirementsGate: ({ children, onExit }: { children: React.ReactNode; onExit?: () => void }) =>
    mockGateBlocked ? (
      <div role="dialog" data-testid="requirements-gate-blocked">
        {onExit && <button type="button" onClick={onExit}>Volver a las mesas</button>}
      </div>
    ) : (
      <div data-testid="requirements-gate">{children}</div>
    ),
}))

jest.mock('@colyseus/sdk', () => ({
  ErrorCode: { MATCHMAKE_INVALID_ROOM_ID: 522, MATCHMAKE_EXPIRED: 524 },
}))

jest.mock('@/lib/colyseus', () => ({
  client: {
    joinById: jest.fn(),
    reconnect: jest.fn(),
  },
}))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/app/actions/recovery', () => ({
  resolveRecoveredRoom: jest.fn(),
}))

const mockJoinById = client.joinById as jest.MockedFunction<typeof client.joinById>
const mockReconnect = client.reconnect as jest.MockedFunction<typeof client.reconnect>
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>
const mockResolveRecoveredRoom = resolveRecoveredRoom as jest.MockedFunction<typeof resolveRecoveredRoom>

const send = jest.fn()
const leave = jest.fn()
let stateHandler: ((state: any) => void) | undefined
let _leaveHandler: ((code: number) => void) | undefined
let errorHandler: ((code: number, message?: string) => void) | undefined
const messageHandlers = new Map<string, (data: any) => void>()

function makeRoom(overrides: Partial<{ sessionId: string; roomId: string; state: Record<string, unknown>; reconnectionToken: string }> = {}) {
  return {
    sessionId: overrides.sessionId ?? 'player-1',
    roomId: overrides.roomId ?? 'room-123',
    reconnectionToken: overrides.reconnectionToken ?? 'fresh-token',
    state: { isFirstGame: true, minPlayers: 3, ...(overrides.state ?? {}) },
    send,
    leave,
    reconnection: { enabled: true },
    onLeave: jest.fn((handler) => { _leaveHandler = handler }),
    onError: jest.fn((handler) => { errorHandler = handler }),
    onStateChange: jest.fn((handler) => { stateHandler = handler }),
    onMessage: jest.fn((type, handler) => { messageHandlers.set(type, handler) }),
  }
}

type AuthListener = (event: string, session: { user: { id: string } } | null) => void
const unsubscribe = jest.fn()
const onAuthStateChange = jest.fn((_callback: AuthListener) => ({ data: { subscription: { unsubscribe } } }))

function saveSeat(token: string) {
  sessionStorage.setItem('seatOwner_room-123', 'user-1')
  sessionStorage.setItem('reconnectionToken_room-123', token)
}

function makeSupabase(balance = 6_000_000, currency = 'DEMO') {
  return {
    auth: {
      onAuthStateChange,
      getUser: jest.fn(() => Promise.resolve({ data: { user: { id: 'user-1', user_metadata: { username: 'Ana' } } } })),
      getSession: jest.fn(() => Promise.resolve({ data: { session: { access_token: 'access-token', user: { id: 'user-1' } } } })),
    },
    from: jest.fn((table: string) => ({
      select: jest.fn(() => ({
        eq: jest.fn(() => ({
          single: jest.fn(() => Promise.resolve({
            data: table === 'wallets' ? { balance_cents: balance, currency } : { last_device_id: 'device-db' },
          })),
        })),
      })),
    })),
  }
}

function makeAnonymousSupabase() {
  return {
    auth: {
      onAuthStateChange,
      getUser: jest.fn(() => Promise.resolve({ data: { user: null } })),
      getSession: jest.fn(() => Promise.resolve({ data: { session: null } })),
    },
    from: jest.fn(),
  }
}

async function flushJoinDelay() {
  await act(async () => {
    jest.advanceTimersByTime(300)
    await Promise.resolve()
  })
}

function emitState(overrides: Record<string, unknown> = {}) {
  act(() => {
    stateHandler?.({
      phase: 'LOBBY',
      pot: 0,
      piquePot: 0,
      dealerId: 'player-1',
      countdown: -1,
      minPique: 500_000,
      proposedPique: 0,
      proposedPiqueBy: '',
      piqueVotesFor: 0,
      piqueVotesAgainst: 0,
      piqueVotersTotal: 0,
      currentMaxBet: 0,
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: false, cardCount: 0 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
        ['ghost', { id: 'ghost', nickname: 'Ghost', connected: false, chips: 0, isReady: false, cardCount: 0 }],
      ]),
      ...overrides,
    })
  })
}

// La conexión puede completarse después de navegar a otra mesa.
function deferredRead(stage: 'wallets' | 'profiles') {
  const client = makeSupabase()
  const read = Promise.withResolvers<{ data: { balance_cents: number; currency: string; last_device_id: string } | null; error?: Error }>()
  const query = client.from.getMockImplementation()!
  const single = jest.fn(() => read.promise)
  client.from.mockImplementation(table => table !== stage ? query(table) : {
    select: jest.fn(() => ({ eq: jest.fn(() => ({ single })) })),
  } as unknown as ReturnType<typeof query>)
  mockCreateClient.mockReturnValue(client as unknown as ReturnType<typeof createClient>)
  return { client, read, single }
}

describe('GameRoomPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    stateHandler = undefined
    _leaveHandler = undefined
    errorHandler = undefined
    messageHandlers.clear()
    sessionStorage.clear()
    localStorage.clear()
    localStorage.setItem('avatarUrl', 'as-oros')
    window.matchMedia = jest.fn(() => ({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
    Object.defineProperty(window.screen, 'orientation', { configurable: true, value: { unlock: jest.fn() } })
    window.alert = jest.fn()
    mockCreateClient.mockReturnValue(makeSupabase() as unknown as ReturnType<typeof createClient>)
    mockJoinById.mockResolvedValue(makeRoom() as never)
    mockResolveRecoveredRoom.mockResolvedValue(null)
  })

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers()
    })
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('respeta la entrada personalizada al revisar el envío de fichas', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => { messageHandlers.get('room-config')?.({ minEntry: 5_500_000 }) })
    emitState()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar fichas' }))
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'player-2' } })
    fireEvent.change(screen.getByLabelText('Cantidad de fichas'), { target: { value: '6000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/55.000 fichas/)
    expect(send).not.toHaveBeenCalledWith('beta-transfer', expect.anything())
  })

  it('permite silenciar el micrófono mientras la moderación bloquea el tablero', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS', adminPaused: true })
    expect(screen.getByTestId('board').closest('[inert]')).not.toBeNull()
    expect(screen.getByText(/Mesa en pausa por moderación/)).toHaveClass('pointer-events-none')
    const voice = screen.getByTestId('voice-chat')
    expect(voice.closest('[inert]')).toBeNull()
    emitState({ phase: 'APUESTA_4_CARTAS', adminPaused: false })
    expect(screen.getByTestId('voice-chat')).toBe(voice)
    expect(screen.getByTestId('board').closest('[inert]')).toBeNull()
  })

  it.each(['wallets', 'profiles'] as const)('no termina la entrada después de salir durante la lectura de %s', async stage => {
    const { client, read, single } = deferredRead(stage)
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(single).toHaveBeenCalledTimes(1)
    page.unmount()
    await act(async () => read.resolve({ data: { balance_cents: 6_000_000, currency: 'DEMO', last_device_id: 'device' } }))
    expect(client.auth.getSession).not.toHaveBeenCalled()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['getUser', 'getSession'] as const)('no reserva asientos si se sale durante %s', async method => {
    const supabase = makeSupabase()
    const pending = Promise.withResolvers<unknown>()
    ;(supabase.auth[method] as jest.Mock).mockReturnValueOnce(pending.promise)
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(supabase.auth[method]).toHaveBeenCalledTimes(1)
    page.unmount()
    await act(async () => pending.resolve({ data: { user: { id: 'user-1' }, session: { access_token: 'local' } } }))
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    if (method === 'getUser') expect(supabase.from).not.toHaveBeenCalled()
  })

  it.each(['pendiente', 'rechazada'])('una entrada %s al desmontar no altera el nuevo asiento ni solicita recuperación', async outcome => {
    const pending = Promise.withResolvers<ReturnType<typeof makeRoom>>()
    mockJoinById.mockReturnValueOnce(pending.promise as unknown as ReturnType<typeof client.joinById>)
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    page.unmount()
    saveSeat('asiento-posterior')
    await act(async () => {
      if (outcome === 'pendiente') pending.resolve(makeRoom())
      else pending.reject(Error('Sin acceso'))
    })
    if (outcome === 'pendiente') expect(leave).toHaveBeenCalledWith(false)
    expect(leave).toHaveBeenCalledTimes(outcome === 'pendiente' ? 1 : 0)
    expect(send).not.toHaveBeenCalled()
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('asiento-posterior')
  })

  it('la conexión anterior no puede cerrar la sesión ni desactivar la voz de la siguiente', async () => {
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    const late = new Map(messageHandlers)
    page.unmount()
    const mute = jest.fn()
    window.addEventListener('admin-voice-muted', mute)
    saveSeat('otro-token')
    try {
      act(() => {
        _leaveHandler!(4403)
        late.get('admin:muted')!({ muted: true })
        late.get('private-cards')!(['1O'])
        stateHandler!({ phase: 'JUEGO', players: new Map() })
        errorHandler!(4000, 'Mesa anterior')
        late.get('ForceLogout')!({})
        late.get('broke-timeout')!({})
      })
      expect(mute).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('otro-token')
      expect(leave).toHaveBeenCalledTimes(1)
      expect(leave).toHaveBeenCalledWith(false)
      expect(push).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('admin-voice-muted', mute)
    }
  })

  it('un estado inicial parcial usa las reglas de la primera partida y limpia la configuración anterior', async () => {
    localStorage.removeItem('avatarUrl')
    localStorage.setItem('deviceId', 'equipo-local')
    const supabase = makeSupabase()
    const query = supabase.from.getMockImplementation()!
    supabase.from.mockImplementation(table => {
      const source = query(table)
      if (table === 'profiles') return { select: jest.fn(() => ({
        eq: jest.fn(() => ({ single: jest.fn(async () => ({ data: { last_device_id: '' } })) })),
      })) } as ReturnType<typeof query>
      return source
    })
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    mockJoinById.mockResolvedValueOnce(makeRoom({ state: { minPlayers: 0, isFirstGame: undefined } }) as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      avatarUrl: 'as-oros', deviceId: 'equipo-local',
    }))
    emitState({ minPique: undefined, proposedPique: undefined, proposedPiqueBy: undefined,
      piqueVotesFor: undefined, piqueVotesAgainst: undefined, piqueVotersTotal: undefined, currentMaxBet: undefined })
    expect(screen.getByText('Sala de espera')).toBeVisible()
    expect(screen.getByRole('button', { name: /estoy listo/i })).toBeEnabled()
    act(() => messageHandlers.get('room-config')!({ disabledChips: [1000] }))
    emitState({ phase: 'APUESTA_4_CARTAS' })
    expect(screen.getByTestId('board')).toHaveTextContent('disabled=[1000]')
    act(() => messageHandlers.get('room-config')!({}))
    expect(screen.getByTestId('board')).toHaveTextContent('disabled=[]')
  })

  it('libera orientación y sala aunque el navegador rechace el desbloqueo', async () => {
    const unlock = jest.fn(() => { throw new DOMException('Sin bloqueo') })
    Object.defineProperty(window.screen, 'orientation', { configurable: true, value: { unlock } })
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    page.unmount()
    expect(unlock).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledWith(false)
  })

  it('salir dos veces antes de navegar libera el asiento una sola vez', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()
    const exit = screen.getByRole('button', { name: 'Abrir menu' })
    send.mockClear()
    fireEvent.click(exit)
    fireEvent.click(exit)
    expect(send.mock.calls).toEqual([['abandon']])
    expect(leave.mock.calls).toEqual([[true]])
    expect(push.mock.calls).toEqual([['/lobby']])
  })

  it('un mapeo recibido después de salir no abre una sala recuperada', async () => {
    const lookup = Promise.withResolvers<Awaited<ReturnType<typeof resolveRecoveredRoom>>>()
    saveSeat('caducado')
    mockReconnect.mockRejectedValueOnce({ code: 522 })
    mockResolveRecoveredRoom.mockReturnValueOnce(lookup.promise)
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    page.unmount()
    await act(async () => lookup.resolve({
      status: 'resumed', recoveredRoomId: 'nueva', deadline: new Date(Date.now() + 10000).toISOString(),
    }))
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('al cambiar la ruta desmonta la mesa anterior antes de solicitar la siguiente', async () => {
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()
    expect(screen.queryByText('Sentándote a la mesa…')).toBeNull()
    jest.mocked(useParams).mockReturnValue({ id: 'room-456' })
    try {
      page.rerender(<GameRoomPage />)
      expect(leave).toHaveBeenCalledWith(false)
      expect(screen.getByText('Sentándote a la mesa…')).toBeVisible()
      await flushJoinDelay()
      expect(mockJoinById).toHaveBeenLastCalledWith('room-456', expect.anything())
      expect(sessionStorage.getItem('reconnectionToken_room-456')).toBe('fresh-token')
    } finally {
      jest.mocked(useParams).mockReturnValue({ id: 'room-123' })
    }
  })

  it('rechaza el saldo acompañado de un error incluso si parece válido', async () => {
    const { read } = deferredRead('wallets')
    read.resolve({
      data: { balance_cents: 6_000_000, currency: 'DEMO', last_device_id: 'device' },
      error: new Error('unconfirmed'),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.getByText(/no pudimos confirmar tu saldo/i)).toBeVisible()
  })

  it.each(['cuenta-anterior', null])('no reutiliza una reserva de titular %s', async owner => {
    sessionStorage.setItem('reconnectionToken_room-123', 'privado-otra-cuenta')
    if (owner) sessionStorage.setItem('seatOwner_room-123', owner)
    sessionStorage.setItem('nickname_room-123', 'Anterior')
    mockReconnect.mockResolvedValueOnce(makeRoom() as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(sessionStorage.getItem('nickname_room-123')).toBeNull()
    expect(screen.getByText(/Vuelve a elegir la mesa/)).toBeVisible()
    mockReconnect.mockReset()
  })

  it.each(['SIGNED_OUT', 'SIGNED_IN'])('retira las cartas y el acceso al cambiar de cuenta (%s)', async event => {
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS' })
    act(() => messageHandlers.get('private-cards')!(['1O', '7C']))
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
    expect(sessionStorage.getItem('seatOwner_room-123')).toBe('user-1')
    const change = onAuthStateChange.mock.calls.at(-1)![0]
    act(() => change('TOKEN_REFRESHED', { user: { id: 'user-1' } }))
    expect(screen.getByTestId('board')).toBeVisible()
    act(() => change(event, event === 'SIGNED_OUT' ? null : { user: { id: 'user-2' } }))
    act(() => messageHandlers.get('private-cards')!(['3O', '5C']))
    expect(screen.queryByTestId('board')).toBeNull()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(sessionStorage.getItem('seatOwner_room-123')).toBeNull()
    expect(leave).toHaveBeenCalledWith(false)
    page.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it.each(['getUser', 'getSession'] as const)('no entrega la reserva si %s trae datos con error', async method => {
    const supabase = makeSupabase()
    const response = { ...await supabase.auth[method](), error: new Error('Temporal') }
    ;(supabase.auth[method] as jest.Mock).mockResolvedValueOnce(response)
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(screen.getByText(/No se pudo verificar tu sesión/)).toBeVisible()
  })

  it('bloquea la reserva si cambia la sesión antes de enviar el acceso', async () => {
    const supabase = makeSupabase()
    supabase.auth.getSession.mockResolvedValueOnce({
      data: { session: { user: { id: 'user-2' }, access_token: 'nueva' } },
    })
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.getByText(/Vuelve a elegir la mesa/)).toBeVisible()
    expect(sessionStorage.getItem('chips_room-123')).toBeNull()
  })

  it('el cambio de cuenta tardío no borra el asiento posterior', async () => {
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    const change = onAuthStateChange.mock.calls.at(-1)![0]
    page.unmount()
    saveSeat('nuevo')
    act(() => change('SIGNED_OUT', null))
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('nuevo')
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('salir antes de comprobar el titular conserva el token y no lo consume', async () => {
    const supabase = makeSupabase()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof supabase.auth.getSession>>>()
    supabase.auth.getSession.mockReturnValueOnce(pending.promise)
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    saveSeat('pendiente')
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(supabase.auth.getSession).toHaveBeenCalledTimes(1)
    page.unmount()
    await act(async () => pending.resolve({ data: { session: { access_token: 'actual', user: { id: 'user-1' } } } }))
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('pendiente')
  })

  it('entra a la sala, guarda token y muestra lobby sin ghosts', async () => {
    render(<GameRoomPage />)
    expect(screen.getByText('Sentándote a la mesa…')).toBeInTheDocument()

    await flushJoinDelay()
    await waitFor(() => expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      nickname: 'Ana',
      deviceId: 'device-db',
      avatarUrl: 'as-oros',
      chips: 6_000_000,
      userId: 'user-1',
    })))
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    expect(send).toHaveBeenCalledWith('request-resync')

    emitState()

    expect(await screen.findByText('Sala de espera')).toBeInTheDocument()
    expect(screen.getByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('Beto')).toBeInTheDocument()
    expect(screen.queryByText('Ghost')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /estoy listo/i }))
    expect(send).toHaveBeenCalledWith('toggleReady', { isReady: true })
  })

  it('reconecta con token guardado, hidrata cartas privadas y renderiza Board fuera de lobby', async () => {
    saveSeat('old-token')
    mockReconnect.mockResolvedValue(makeRoom({ reconnectionToken: 'new-token' }) as never)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(mockReconnect).toHaveBeenCalledWith('old-token')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('new-token')
    expect(await screen.findByText('Sincronizando tu mesa...')).toBeInTheDocument()

    act(() => {
      messageHandlers.get('private-cards')?.(['1O', '7C', '12E', '3B'])
    })
    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]]) })

    expect(screen.getByTestId('board')).toHaveTextContent('Board APUESTA_4_CARTAS cards=1O,7C,12E,3B')
    expect(screen.queryByText('Sincronizando tu mesa...')).not.toBeInTheDocument()
  })

  it('entra a la sala recuperada si falla el token de reconexión', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'resumed',
      recoveredRoomId: 'recovered-room-456',
      deadline: '2026-07-13T12:05:00.000Z',
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    await waitFor(() => expect(mockResolveRecoveredRoom).toHaveBeenCalledWith('room-123'))
    expect(mockJoinById).toHaveBeenCalledWith('recovered-room-456', expect.objectContaining({
      userId: 'user-1',
      accessToken: expect.any(String),
    }))
    expect(await screen.findByText(/Recuperando tu mesa/)).toBeInTheDocument()
    expect(screen.getByText(/La mesa se reanudó/)).toBeInTheDocument()
  })

  it.each([
    ['recovery_pending', new Date(Date.now() + 60_000).toISOString()],
    ['resumed', '2026-07-13T12:05:00.000Z'],
  ] as const)('recupera la sala mapeada sin token cuando el join original falla y está %s', async (status, deadline) => {
    const originalJoinError = new Error('Mesa no disponible. Actualiza el lobby.')
    sessionStorage.removeItem('reconnectionToken_room-123')
    mockJoinById
      .mockRejectedValueOnce(originalJoinError)
      .mockResolvedValueOnce(makeRoom() as never)
    mockResolveRecoveredRoom.mockResolvedValue({
      status,
      recoveredRoomId: 'recovered-room-456',
      deadline,
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    await waitFor(() => expect(mockResolveRecoveredRoom).toHaveBeenCalledWith('room-123'))
    expect(mockJoinById).toHaveBeenNthCalledWith(1, 'room-123', expect.objectContaining({
      userId: 'user-1',
      accessToken: 'access-token',
    }))
    expect(mockJoinById).toHaveBeenNthCalledWith(2, 'recovered-room-456', expect.objectContaining({
      userId: 'user-1',
      accessToken: 'access-token',
    }))
  })

  it('mantiene el error de conexión actual si el join original falla sin token ni mapping de recuperación', async () => {
    const originalJoinError = new Error('Mesa no disponible. Actualiza el lobby.')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    sessionStorage.removeItem('reconnectionToken_room-123')
    mockJoinById.mockRejectedValue(originalJoinError)
    mockResolveRecoveredRoom.mockResolvedValue(null)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText('Mesa no disponible. Actualiza el lobby.')).toBeInTheDocument()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledWith('room-123')
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('muestra revisión manual cuando el join falla y el mapping pendiente ya venció', async () => {
    sessionStorage.removeItem('reconnectionToken_room-123')
    mockJoinById.mockRejectedValueOnce(new Error('Mesa no disponible. Actualiza el lobby.'))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'recovery_pending',
      recoveredRoomId: 'recovered-room-456',
      deadline: new Date(Date.now() - 1_000).toISOString(),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/recuperación fue cancelada/i)).toBeInTheDocument()
    expect(screen.getByText(/revisión manual/i)).toBeInTheDocument()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
  })

  it('recupera el asiento aunque el saldo actual no alcance el mínimo de una mesa nueva', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    mockCreateClient.mockReturnValue(makeSupabase(1_000) as unknown as ReturnType<typeof createClient>)
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'resumed',
      recoveredRoomId: 'recovered-room-456',
      deadline: '2026-07-13T12:05:00.000Z',
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    await waitFor(() => expect(mockJoinById).toHaveBeenCalledWith('recovered-room-456', expect.anything()))
    expect(screen.queryByText(/Fichas insuficientes/)).not.toBeInTheDocument()
  })

  it('muestra cancelación y revisión manual si vence la recuperación pendiente', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'recovery_pending',
      recoveredRoomId: 'recovered-room-456',
      deadline: new Date(Date.now() - 1_000).toISOString(),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/recuperación fue cancelada/i)).toBeInTheDocument()
    expect(screen.getByText(/revisión manual/i)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.queryByText('No pudimos entrar a la mesa')).not.toBeInTheDocument()
  })

  it('ofrece referencia autorizada, reporte y consulta sin reservar otra mesa en revisión', async () => {
    const review = { status: 'recovery_pending' as const, recoveredRoomId: 'safe-id-456', deadline: new Date(Date.now() - 1_000).toISOString() }
    mockJoinById.mockRejectedValueOnce(new Error('Mesa no disponible. Actualiza el lobby.'))
    mockResolveRecoveredRoom.mockResolvedValueOnce(review).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...review, status: 'resumed' })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Referencia de mesa/)).toHaveTextContent('safe-id-456')
    expect(screen.queryByText(/Restaurando sesión/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Contar un problema' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Contar un problema')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    expect(await screen.findByText(/no pudimos confirmar el estado/i)).toBeInTheDocument()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    await act(async () => {})
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenLastCalledWith('safe-id-456', expect.anything())
    expect(mockJoinById).toHaveBeenCalledTimes(2)
    emitState()
    expect(screen.getByText('Sala de espera')).toBeInTheDocument()
  })

  it('sale de la revisión manual sin volver a la mesa ni solicitar abandono', async () => {
    saveSeat('not-for-display')
    mockReconnect.mockRejectedValueOnce(Object.assign(new Error('Mensaje desconocido'), { code: 524 }))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'recovery_pending', recoveredRoomId: 'recovered-456', deadline: new Date(Date.now() - 1_000).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.queryByText(/not-for-display/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
  })

  it('abre modales por eventos globales y envia abandono intencional desde header', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      window.dispatchEvent(new Event('open-rules-modal'))
      window.dispatchEvent(new Event('open-recharge-modal'))
      window.dispatchEvent(new Event('open-transfer-modal'))
      window.dispatchEvent(new Event('open-table-help'))
    })

    expect(screen.getByText('Reglas abiertas')).toBeInTheDocument()
    expect(screen.queryByText('Deposito abierto')).not.toBeInTheDocument()
    expect(screen.queryByText('Transferir 6000000')).not.toBeInTheDocument()
    expect(screen.getByText('Ayuda room-123 user-1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /abrir menu/i }))
    expect(send).toHaveBeenCalledWith('abandon')
    expect(leave).toHaveBeenCalledWith(true)
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
  })

  it('descarta votaciones de espera por depósitos de versiones antiguas', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      rechargeWaitVoting: true, rechargeWaitTargetIds: 'player-2', rechargeWaitVotersTotal: 1,
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: false, cardCount: 0, lobbyStatus: '' }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 0, isReady: false, cardCount: 0, lobbyStatus: 'recharge_pending' }],
      ]),
    })
    expect(screen.queryByRole('region', { name: '¿Esperamos la recarga de Beto?' })).not.toBeInTheDocument()
    expect(screen.queryByText('Recarga en revisión')).not.toBeInTheDocument()
  })

  it('P3 no juega con una recarga pendiente y puede salir sin reconexión', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ players: new Map([
      ['player-1', { id: 'player-1', nickname: 'P3', connected: true, chips: 0, lobbyStatus: 'recharge_pending' }],
      ['player-2', { id: 'player-2', nickname: 'P2', connected: true, chips: 500000 }],
      ['player-3', { id: 'player-3', nickname: 'P1', connected: true, chips: 500000 }],
    ]) })
    expect(screen.queryByRole('button', { name: /estoy listo/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Salir de la mesa' }))
    expect(leave).toHaveBeenCalledWith(true)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('sale al vencer el minuto sin repetir el abandono que ya aplicó la mesa', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => { messageHandlers.get('broke-timeout')?.({}) })
    expect(leave).toHaveBeenCalledWith(true)
    expect(send).not.toHaveBeenCalledWith('abandon')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('maneja mensajes de pique, banda, error inline y saldo insuficiente', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ proposedPique: 1_000_000, proposedPiqueBy: 'player-2', piqueVotesFor: 1, piqueVotesAgainst: 0, piqueVotersTotal: 2 })

    fireEvent.click(await screen.findByRole('button', { name: /aceptar/i }))
    expect(send).toHaveBeenCalledWith('vote_pique', { approve: true })
    expect(screen.getByText('Voto registrado')).toBeInTheDocument()

    act(() => {
      emitState({ phase: 'JUEGO_VALIDACION' })
    })

    act(() => {
      messageHandlers.get('room-config')?.({ disabledChips: [500, 1000] })
      messageHandlers.get('pique-reopen')?.({})
      messageHandlers.get('declarar-juego-option')?.({ hasJuego: true, handType: 'Primera' })
      messageHandlers.get('paso-juego-choice')?.({ hasJuego: true, handType: 'Primera' })
      messageHandlers.get('juego-validation-start')?.({ hasJuego: true, handType: 'PRIMERA', minPique: 500000 })
      messageHandlers.get('banda')?.({ winnerNickname: 'Ana', totalBanda: 2000, bandaPerPlayer: 1000, details: [{ id: 1 }, { id: 2 }] })
    })
    expect(screen.getByText(/Ana \+20 fichas/)).toBeInTheDocument()
    expect(screen.getByText(/validation=\{"hasJuego":true/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resolver validación' }))
    expect(screen.getByTestId('board')).toHaveTextContent('validation=null')

    act(() => {
      messageHandlers.get('error')?.({ message: 'Pique mínimo no alcanzado' })
    })
    expect(screen.getByText('Pique mínimo no alcanzado')).toBeInTheDocument()

    act(() => {
      emitState({ phase: 'LOBBY' })
    })

    act(() => {
      messageHandlers.get('insufficient-balance')?.({ required: 5000000, current: 1000, message: 'Recarga $50.000 COP para seguir' })
    })
    expect(screen.queryByText(/COP/)).not.toBeInTheDocument()
    expect(screen.getByText(/50.000 fichas para el pique/)).toBeInTheDocument()
    expect(screen.getByText(/una sola vez/i)).toHaveTextContent(/billetera/i)
    expect(screen.queryByText('Deposito abierto')).not.toBeInTheDocument()
    act(() => messageHandlers.get('recharge-credited')?.({}))
    expect(screen.queryByText(/50.000 fichas para el pique/)).not.toBeInTheDocument()
    act(() => messageHandlers.get('insufficient-balance')?.({}))
    expect(screen.getByText(/No tienes suficientes fichas para el pique mínimo/)).toBeVisible()
  })

  it('fuerza logout limpiando token y redirigiendo al login de jugador', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    saveSeat('active-token')

    act(() => {
      messageHandlers.get('ForceLogout')?.({ message: 'Sesion reemplazada' })
    })

    expect(window.alert).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(leave).toHaveBeenCalledWith(true)
    expect(push).toHaveBeenCalledWith('/login/player?kicked=true')
  })

  it.each([[6_000_000, 'COP'], [Number.NaN, 'DEMO'] ] as const)('no entra a una mesa nueva con saldo inválido %s %s', async (balance, currency) => {
    mockCreateClient.mockReturnValue(makeSupabase(balance, currency) as unknown as ReturnType<typeof createClient>)
    sessionStorage.setItem('chips_room-123', '20000000')
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(await screen.findByText(/no pudimos confirmar tu saldo de fichas/i)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it.each([['3000000', 3_000_000], [null, 3_000_000], ['incorrecto', 3_000_000]] as const)(
    'una mesa de 30.000 fichas y un enlace directo delegan la validación final al motor (%s)', async (minimum, balance) => {
      if (minimum) sessionStorage.setItem('minEntry_room-123', minimum)
      mockCreateClient.mockReturnValue(makeSupabase(balance) as unknown as ReturnType<typeof createClient>)
      render(<GameRoomPage />)
      await flushJoinDelay()
      expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({ chips: balance }))
      expect(screen.queryByText(/Fichas insuficientes/)).toBeNull()
    }
  )

  it('limita la recuperación a una plaza existente aunque cambie el saldo', async () => {
    sessionStorage.setItem('returnOnly_room-123', '1')
    sessionStorage.setItem('minEntry_room-123', '7500000')
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({ returnOnly: true }))
    expect(screen.queryByText(/Fichas insuficientes/)).toBeNull()
  })

  it('muestra el mínimo de la mesa elegida cuando el saldo cambió tras salir del lobby', async () => {
    sessionStorage.setItem('minEntry_room-123', '7500000')
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Fichas insuficientes/)).toHaveTextContent('75.000 fichas')
    expect(mockJoinById).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(sessionStorage.getItem('minEntry_room-123')).toBeNull()
  })

  it('bloquea entrada si el saldo es insuficiente antes de abrir Colyseus', async () => {
    sessionStorage.setItem('minEntry_room-123', '5000000')
    mockCreateClient.mockReturnValue(makeSupabase(1000) as unknown as ReturnType<typeof createClient>)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/Fichas insuficientes/)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('en vertical no reserva asiento y permite regresar sin instalar ni activar permisos', async () => {
    window.matchMedia = jest.fn(() => ({
      matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.getByText(/rotación automática/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(send).not.toHaveBeenCalled()
  })

  it('al girar se conecta una sola vez y durante la mano deja libres los controles en vertical', async () => {
    let rotate: (event: { matches: boolean }) => void
    window.matchMedia = jest.fn(() => ({
      matches: true,
      addEventListener: (_type: string, handler: typeof rotate) => { rotate = handler },
      removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia
    render(<StrictMode><GameRoomPage /></StrictMode>)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    act(() => rotate({ matches: false }))
    await flushJoinDelay()
    emitState({phase: 'APUESTA_4_CARTAS'})
    act(() => rotate({ matches: true }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('board')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Abrir menu' })).toBeEnabled()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(leave).not.toHaveBeenCalled()
  })

  it('un giro antes de completar la entrada aplaza la reserva hasta volver a horizontal', async () => {
    let rotate: (event: { matches: boolean }) => void
    window.matchMedia = jest.fn(() => ({
      matches: false,
      addEventListener: (_type: string, handler: typeof rotate) => { rotate = handler },
      removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia
    render(<GameRoomPage />)
    act(() => rotate({ matches: true }))
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    act(() => rotate({ matches: false }))
    expect(screen.getByText('Sentándote a la mesa…')).toBeVisible()
    expect(screen.queryByText('Sala de espera')).not.toBeInTheDocument()
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
  })

  it('auto-cancela listo en portrait y desbloquea orientacion al desmontar', async () => {
    saveSeat('preexisting')
    mockReconnect.mockResolvedValue(makeRoom() as never)
    const unlock = jest.fn()
    const exitFullscreen = jest.fn(() => Promise.resolve())
    window.matchMedia = jest.fn(() => ({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia
    Object.defineProperty(window.screen, 'orientation', { configurable: true, value: { unlock } })
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.body })
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen })

    const { unmount } = render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }]]) })

    expect(await screen.findByText('Gira tu teléfono')).toBeInTheDocument()
    await waitFor(() => expect(send).toHaveBeenCalledWith('toggleReady', { isReady: false }))
    expect(mockReconnect).toHaveBeenCalledWith('preexisting')
    expect(screen.queryByRole('button', { name: /estoy listo/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(leave).toHaveBeenCalledWith(true)
    expect(push).toHaveBeenCalledWith('/lobby')

    act(() => {
      unmount()
    })
    expect(unlock).toHaveBeenCalled()
    expect(exitFullscreen).toHaveBeenCalled()
  })

  it('pasa a voz el roomId real después de recuperar una sala', async () => {
    mockJoinById.mockResolvedValue(makeRoom({ roomId: 'recovered-room-456' }) as never)

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }]]) })

    expect(await screen.findByText('Voice recovered-room-456 Ana')).toBeInTheDocument()
  })

  it('muestra cuenta regresiva y permite anular listo cuando la mesa alcanza minimo', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      countdown: 4,
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
        ['player-3', { id: 'player-3', nickname: 'Caro', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
      ]),
    })

    expect(await screen.findByTestId('waiting-countdown')).toHaveTextContent('La partida empieza en')
    expect(screen.getByTestId('waiting-countdown')).toHaveTextContent('4')
    fireEvent.click(screen.getByRole('button', { name: /ya no estoy listo/i }))
    expect(send).toHaveBeenCalledWith('toggleReady', { isReady: false })
  })

  it('muestra espera de listos cuando la mesa tiene minimo pero falta un jugador', async () => {
    mockJoinById.mockResolvedValue(makeRoom({ state: { isFirstGame: false, minPlayers: 2 } }) as never)

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 5_500_000, isReady: false, cardCount: 0 }],
      ]),
    })

    expect(await screen.findByText(/Listos 1 de 2/i)).toBeInTheDocument()
  })

  it('no muestra espera de listos cuando todos estan listos y no hay countdown', async () => {
    mockJoinById.mockResolvedValue(makeRoom({ state: { isFirstGame: false, minPlayers: 2 } }) as never)

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
      ]),
    })

    expect(await screen.findByText('Sala de espera')).toBeInTheDocument()
    expect(screen.queryByText(/Listos \d+ de/i)).not.toBeInTheDocument()
    expect(screen.queryByTestId('waiting-countdown')).not.toBeInTheDocument()
  })

  it('reproduce un tick por cada segundo nuevo del countdown', async () => {
    const resume = jest.fn(() => Promise.resolve())
    const setFrequency = jest.fn()
    const setGain = jest.fn()
    const rampGain = jest.fn()
    const oscillator = {
      type: 'square',
      frequency: { setValueAtTime: setFrequency },
      connect: jest.fn(),
      disconnect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      onended: null as null | (() => void),
    }
    const gain = {
      gain: {
        setValueAtTime: setGain,
        exponentialRampToValueAtTime: rampGain,
      },
      connect: jest.fn(),
      disconnect: jest.fn(),
    }
    const createOscillator = jest.fn(() => oscillator)
    const createGain = jest.fn(() => gain)
    const audioContextMock = jest.fn(() => ({
      state: 'running',
      currentTime: 0,
      destination: {},
      createOscillator,
      createGain,
      resume,
      close: jest.fn(() => Promise.resolve()),
    }))

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: audioContextMock,
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    emitState({ countdown: 4 })
    emitState({ countdown: 3 })
    emitState({ countdown: 3 })
    emitState({ countdown: 2 })

    expect(audioContextMock).toHaveBeenCalledTimes(1)
    expect(createOscillator).toHaveBeenCalledTimes(3)
    expect(createGain).toHaveBeenCalledTimes(3)
    expect(oscillator.start).toHaveBeenCalledTimes(3)
    expect(oscillator.stop).toHaveBeenCalledTimes(3)
    expect(resume).not.toHaveBeenCalled()
    act(() => {
      oscillator.onended?.()
    })
    expect(oscillator.disconnect).toHaveBeenCalled()
    expect(gain.disconnect).toHaveBeenCalled()
  })

  it('continúa el countdown si el navegador bloquea Web Audio', async () => {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: jest.fn(() => { throw new Error('audio blocked') }),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      countdown: 4,
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 0 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
        ['player-3', { id: 'player-3', nickname: 'Caro', connected: true, chips: 5_500_000, isReady: true, cardCount: 0 }],
      ]),
    })

    expect(screen.getByTestId('waiting-countdown')).toHaveTextContent('La partida empieza en')
    expect(screen.getByTestId('waiting-countdown')).toHaveTextContent('4')
  })

  it('reanuda audio suspendido durante el countdown', async () => {
    const resume = jest.fn(() => Promise.resolve())
    const oscillator = {
      type: 'square',
      frequency: { setValueAtTime: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      onended: null as null | (() => void),
    }
    const gain = {
      gain: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
      connect: jest.fn(),
      disconnect: jest.fn(),
    }
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: jest.fn(() => ({
        state: 'suspended',
        currentTime: 0,
        destination: {},
        createOscillator: jest.fn(() => oscillator),
        createGain: jest.fn(() => gain),
        resume,
        close: jest.fn(() => Promise.resolve()),
      })),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ countdown: 5 })

    expect(resume).toHaveBeenCalled()
  })

  it('marca propuesta propia de pique sin mostrar botones de voto', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ proposedPique: 2_000_000, proposedPiqueBy: 'player-1', piqueVotesFor: 0, piqueVotesAgainst: 0, piqueVotersTotal: 3 })

    expect(await screen.findByText('Propusiste')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /aceptar/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /rechazar/i })).not.toBeInTheDocument()
  })

  it('pasa prompts de juego al tablero y limpia paso resuelto', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => {
      messageHandlers.get('declarar-juego-option')?.({ hasJuego: true, handType: 'Primera' })
    })
    emitState({ phase: 'DECLARAR_JUEGO', players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]]) })

    expect(screen.getByTestId('board')).toHaveTextContent('juego={"hasJuego":true,"handType":"Primera"}')

    act(() => {
      messageHandlers.get('paso-juego-choice')?.({ hasJuego: true, handType: 'Primera' })
    })
    emitState({ phase: 'APUESTA_4_CARTAS', turnPlayerId: 'player-1', players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]]) })
    expect(screen.getByTestId('board')).toHaveTextContent('paso={"hasJuego":true,"handType":"Primera"}')

    fireEvent.click(screen.getByRole('button', { name: /resolver paso/i }))
    expect(screen.getByTestId('board')).toHaveTextContent('paso=null')
  })

  it('limpia paso-juego-choice cuando deja de ser el turno local', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()

    act(() => {
      messageHandlers.get('paso-juego-choice')?.({ hasJuego: true, handType: 'Primera' })
    })

    emitState({
      phase: 'APUESTA_4_CARTAS',
      turnPlayerId: 'player-1',
      players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]])
    })
    expect(screen.getByTestId('board')).toHaveTextContent('paso={"hasJuego":true,"handType":"Primera"}')

    // En GUERRA y CANTICOS también debe conservar paso-juego-choice mientras siga siendo el turno local.
    emitState({
      phase: 'GUERRA',
      turnPlayerId: 'player-1',
      players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]])
    })
    expect(screen.getByTestId('board')).toHaveTextContent('paso={"hasJuego":true,"handType":"Primera"}')

    emitState({
      phase: 'CANTICOS',
      turnPlayerId: 'player-1',
      players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]])
    })
    expect(screen.getByTestId('board')).toHaveTextContent('paso={"hasJuego":true,"handType":"Primera"}')

    emitState({
      phase: 'CANTICOS',
      turnPlayerId: 'player-2',
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }],
      ])
    })

    expect(screen.getByTestId('board')).toHaveTextContent('paso=null')
  })

  it('pasa reapertura de pique al tablero solo durante la fase de pique', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => {
      messageHandlers.get('pique-reopen')?.({})
    })
    emitState({ phase: 'PIQUE', players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]]) })

    expect(screen.getByTestId('board')).toHaveTextContent('reopen=true')

    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map([['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: true, cardCount: 4 }]]) })
    expect(screen.getByTestId('board')).toHaveTextContent('reopen=false')
  })

  it('permite proponer y cancelar cambios de pique cuando no hay propuesta activa', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    fireEvent.click(await screen.findByRole('button', { name: /proponer otro pique/i }))
    fireEvent.click(screen.getByRole('button', { name: '10.000 fichas' }))
    expect(send).toHaveBeenCalledWith('propose_pique', { amount: 1_000_000 })

    fireEvent.click(screen.getByRole('button', { name: /proponer otro pique/i }))
    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }))
    expect(screen.getByRole('button', { name: /proponer otro pique/i })).toBeInTheDocument()
  })

  it('maneja error de Colyseus y vuelve al lobby limpiando token', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    render(<GameRoomPage />)
    await flushJoinDelay()
    saveSeat('bad-token')

    act(() => {
      errorHandler?.(4000, 'Mesa no disponible')
    })

    expect(await screen.findByText('Mesa no disponible')).toBeInTheDocument()
    expect(consoleError).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /volver a las mesas/i }))
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('dispara animacion de descarte y limpia mensajes de pique aprobados o rechazados', async () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    jest.spyOn(Date, 'now').mockReturnValue(12345)
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ proposedPique: 1_000_000, proposedPiqueBy: 'player-2', piqueVotesFor: 1, piqueVotesAgainst: 0, piqueVotersTotal: 2 })

    fireEvent.click(await screen.findByRole('button', { name: /rechazar/i }))
    expect(screen.getByText('Voto registrado')).toBeInTheDocument()

    act(() => {
      messageHandlers.get('pique_approved')?.({})
      messageHandlers.get('pique_rejected')?.({})
      messageHandlers.get('fold-return-cards')?.({ playerId: 'player-2', cardCount: 2 })
    })

    expect(screen.queryByText('Voto registrado')).not.toBeInTheDocument()
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'animate-discard',
      detail: expect.objectContaining({
        fromPlayerId: 'player-2',
        cards: ['fold-back-12345-0', 'fold-back-12345-1'],
        isFaceUp: false,
      }),
    }))
  })

  it('tras vencer el token permite la recuperación confirmada al consultar el estado', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValueOnce(null).mockResolvedValueOnce({
      status: 'resumed', recoveredRoomId: 'mapped-789', deadline: new Date().toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/la sesión de mesa venció/i)).toBeVisible()
    expect(mockJoinById).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    expect(await screen.findByText(/La mesa se reanudó/)).toBeVisible()
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(mockJoinById).toHaveBeenCalledWith('mapped-789', expect.objectContaining({ userId: 'user-1' }))
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
  })

  it('distingue la sesión vencida y evita reservar un asiento nuevo sin consentimiento', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(screen.getByText(/la sesión de mesa venció/i)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('conserva el token ante un fallo de red, reintenta y lo rota sin reservar otro asiento', async () => {
    saveSeat('stale-token')
    mockReconnect.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(makeRoom() as never)
    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(screen.getByText(/60 segundos/i)).toBeInTheDocument()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('stale-token')
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    await act(async () => jest.advanceTimersByTimeAsync(1_000))
    expect(mockReconnect).toHaveBeenCalledTimes(2)
    expect(mockReconnect).toHaveBeenLastCalledWith('stale-token')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    expect(mockJoinById).not.toHaveBeenCalled()
    emitState()
    expect(screen.getByText('Sala de espera')).toBeInTheDocument()
  })

  it('reintenta al volver la red y cancela el temporizador pendiente si se desmonta', async () => {
    saveSeat('stale-token')
    mockReconnect.mockRejectedValue(new Error('network down'))
    const { unmount } = render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(mockReconnect).toHaveBeenCalledTimes(2)
    unmount()
    await act(async () => jest.advanceTimersByTimeAsync(65_000))
    expect(mockReconnect).toHaveBeenCalledTimes(2)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('stale-token')
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('detiene los reintentos al agotar los 60 s, incluso al recargar, y permite volver al lobby', async () => {
    saveSeat('stale-token')
    mockReconnect.mockRejectedValue(new TypeError('Failed to fetch'))
    const { unmount } = render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(40_000))
    unmount()
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(20_000))
    expect(screen.getByText(/se agotó el tiempo/i)).toBeInTheDocument()
    const count = mockReconnect.mock.calls.length
    await act(async () => jest.advanceTimersByTimeAsync(60_000))
    expect(mockReconnect).toHaveBeenCalledTimes(count)
    expect(mockJoinById).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
  })

  it('una conexión que no responde vence, sin revivir la sesión si llega tarde tras salir', async () => {
    saveSeat('stale-token')
    const pending = Promise.withResolvers<never>()
    mockReconnect.mockReturnValue(pending.promise)
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(60_000))
    expect(screen.getByText(/se agotó el tiempo/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    await act(async () => pending.resolve(makeRoom() as never))
    expect(leave).toHaveBeenCalledWith(false)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('usa fallback anonimo de nickname y deviceId cuando no hay usuario ni storage', async () => {
    const randomSpy = jest.spyOn(Math, 'random')
    randomSpy.mockReturnValueOnce(0.123).mockReturnValueOnce(0.456789)
    mockCreateClient.mockReturnValue(makeAnonymousSupabase() as unknown as ReturnType<typeof createClient>)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(sessionStorage.getItem('nickname_room-123')).toBe('Jugador 123')
    expect(localStorage.getItem('deviceId')).toBe('dev_gfzy42h8x2m')
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      nickname: 'Jugador 123',
      deviceId: 'dev_gfzy42h8x2m',
      userId: null,
      chips: 1000,
    }))
  })

  it('ante 4403 durante la reconexión no solicita otro asiento ni descarta la decisión del servidor', async () => {
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce({ code: 4403 })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Ya no ocupas un asiento/)).toBeVisible()
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
  })

  it('un error de red con texto ambiguo no invalida el token y la salida cancela el siguiente intento', async () => {
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce(new Error('Invalid response from proxy'))
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('old-token')
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    await act(async () => jest.advanceTimersByTimeAsync(30_000))
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('una entrada tardía no vuelve a guardar el token tras dejar la página', async () => {
    const delayed = Promise.withResolvers<never>()
    mockJoinById.mockReturnValueOnce(delayed.promise)
    const { unmount } = render(<GameRoomPage />)
    await flushJoinDelay()
    unmount()
    await act(async () => delayed.resolve(makeRoom() as never))
    expect(leave).toHaveBeenCalledWith(false)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('no conecta si la consulta de estado termina tras la salida y no expone detalles internos', async () => {
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce({ code: 522 })
    const result = { status: 'recovery_pending' as const, recoveredRoomId: 'mapped-456', deadline: new Date(Date.now() - 1_000).toISOString() }
    const pending = Promise.withResolvers<typeof result>()
    mockResolveRecoveredRoom.mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('private-reason'))
      .mockResolvedValueOnce(result).mockReturnValueOnce(pending.promise)
    render(<GameRoomPage />)
    await flushJoinDelay()
    const check = screen.getByRole('button', { name: 'Consultar estado' })
    fireEvent.click(check)
    expect(await screen.findByText(/revisa tu conexión/i)).toBeVisible()
    expect(screen.queryByText('private-reason')).not.toBeInTheDocument()
    fireEvent.click(check)
    expect(await screen.findByText(/sigue pendiente de revisión/i)).toBeVisible()
    fireEvent.click(check)
    expect(check).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    await act(async () => pending.resolve({ ...result, deadline: new Date(Date.now() + 60_000).toISOString() }))
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('vence la espera de recuperación y consulta el estado sin duplicar la conexión activa', async () => {
    const current = { status: 'recovery_pending' as const, recoveredRoomId: 'mapped-456', deadline: new Date(Date.now() + 6_000).toISOString() }
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce({ code: 522 })
    mockResolveRecoveredRoom.mockResolvedValueOnce(current).mockResolvedValueOnce({ ...current, status: 'resumed' })
    mockJoinById.mockResolvedValueOnce(makeRoom({roomId: 'mapped-456'}) as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Esperamos a los jugadores/)).toBeVisible()
    await act(async () => jest.advanceTimersByTimeAsync(6_000))
    expect(send).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    expect(await screen.findByText(/La mesa se reanudó/)).toBeVisible()
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenLastCalledWith('request-resync')
    expect(leave).not.toHaveBeenCalled()
    emitState()
    expect(screen.getByText('Sala de espera')).toBeVisible()
  })

  it('una consulta de una conexión anterior no bloquea ni libera la consulta actual', async () => {
    const current = { status: 'recovery_pending' as const, recoveredRoomId: 'mapped-456', deadline: new Date(Date.now() + 1_000).toISOString() }
    const first = Promise.withResolvers<typeof current>()
    const second = Promise.withResolvers<null>()
    saveSeat('old-token')
    mockReconnect.mockRejectedValue({ code: 522 })
    mockResolveRecoveredRoom.mockResolvedValueOnce(current).mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(null).mockReturnValueOnce(second.promise)
    mockJoinById.mockResolvedValueOnce(makeRoom({roomId: 'mapped-456'}) as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    expect(screen.getByRole('button', { name: 'Consultando…' })).toBeDisabled()
    act(() => _leaveHandler?.(1006))
    await flushJoinDelay()
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    await act(async () => first.resolve(current))
    expect(screen.getByRole('button', { name: 'Consultando…' })).toBeDisabled()
    expect(screen.queryByText(/sigue pendiente/)).toBeNull()
    await act(async () => second.resolve(null))
    expect(screen.getByRole('button', { name: 'Consultar estado' })).toBeEnabled()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(4)
  })

  it('salir durante la sincronización cancela el pedido de cartas y las consultas posteriores', async () => {
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce({ code: 522 })
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'mapped-456', deadline: new Date(Date.now() + 1_000).toISOString(),
    })
    mockJoinById.mockResolvedValueOnce(makeRoom({ roomId: 'mapped-456' }) as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(1_000))
    send.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    await act(async () => jest.advanceTimersByTimeAsync(5_000))
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('no solicita cartas a la sala anterior mientras conecta su reemplazo', async () => {
    const current = { status: 'recovery_pending' as const, recoveredRoomId: 'mapped-456', deadline: new Date(Date.now() + 1_000).toISOString() }
    saveSeat('old-token')
    mockReconnect.mockRejectedValueOnce({ code: 522 })
    mockResolveRecoveredRoom.mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ ...current, status: 'resumed', recoveredRoomId: 'mapped-789' })
    mockJoinById.mockResolvedValueOnce(makeRoom({ roomId: 'mapped-456' }) as never)
      .mockReturnValueOnce(new Promise<never>(() => {}))
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => jest.advanceTimersByTimeAsync(1_000))
    fireEvent.click(screen.getByRole('button', { name: 'Consultar estado' }))
    expect(await screen.findByText(/La mesa se reanudó/)).toBeVisible()
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenLastCalledWith('mapped-789', expect.anything())
    expect(leave).toHaveBeenCalledWith(false)
    send.mockClear()
    await act(async () => jest.advanceTimersByTimeAsync(5_500))
    expect(send).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Reintentar sincronización' })).toBeNull()
  })

  it.each([true, false])('mantiene el tablero bloqueado y permite reintentar si faltan cartas (con token · %s)', async withToken => {
    if (withToken) {
      saveSeat('old-token')
      mockReconnect.mockResolvedValueOnce(makeRoom() as never)
    } else {
      mockJoinById.mockRejectedValueOnce(new Error('Mesa no disponible'))
      mockResolveRecoveredRoom.mockResolvedValueOnce({ status: 'resumed', recoveredRoomId: 'mapped-456', deadline: new Date().toISOString() })
    }
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map([['player-1', { id: 'player-1', connected: true, cardCount: 2 }]]) })
    act(() => messageHandlers.get('private-cards')?.(['1O']))
    send.mockClear()
    await act(async () => jest.advanceTimersByTimeAsync(5_000))
    expect(send).toHaveBeenCalledWith('request-resync')
    expect(screen.queryByTestId('board')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar sincronización' }))
    expect(send).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('board')).toBeNull()
    act(() => messageHandlers.get('private-cards')?.(['1O', '7C']))
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
    await act(async () => jest.advanceTimersByTimeAsync(6_000))
    expect(send).toHaveBeenCalledTimes(2)
    expect(mockJoinById).toHaveBeenCalledTimes(withToken ? 0 : 2)
  })

  it('en una mano reconectada espera estado y cartas antes de habilitar el tablero', async () => {
    saveSeat('old-token')
    mockReconnect.mockResolvedValueOnce(makeRoom() as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => messageHandlers.get('private-cards')?.(['1O', '7C']))
    expect(screen.queryByText('Sala de espera')).not.toBeInTheDocument()
    expect(screen.getByText('Sincronizando tu mesa...')).toBeVisible()
    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map([['player-1', { id: 'player-1', connected: true, cardCount: 2 }]]) })
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
  })

  it('una actualización sin el asiento local no da por sincronizada la mano', async () => {
    saveSeat('old-token')
    mockReconnect.mockResolvedValueOnce(makeRoom() as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map() })
    expect(screen.queryByTestId('board')).toBeNull()
    act(() => messageHandlers.get('private-cards')?.(['1O', '7C']))
    expect(screen.queryByTestId('board')).toBeNull()
    emitState({ phase: 'APUESTA_4_CARTAS', players: new Map([['player-1', { id: 'player-1', connected: true, cardCount: 2 }]]) })
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
    send.mockClear()
    await act(async () => jest.advanceTimersByTimeAsync(5_000))
    expect(send).not.toHaveBeenCalled()
  })

  it('si ya transcurrió el plazo al abrir la página, permite consultar sin iniciar reconexiones', async () => {
    saveSeat('token')
    sessionStorage.setItem('reconnectUntil_room-123', String(Date.now() - 1))
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Se agotó el tiempo/)).toBeVisible()
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Consultar estado' })).toBeEnabled()
  })

  it('no solapa peticiones aunque vuelva la red y descarta un rechazo tardío', async () => {
    saveSeat('token')
    const pending = Promise.withResolvers<never>()
    mockReconnect.mockReturnValueOnce(pending.promise)
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    await act(async () => pending.reject(new Error('offline')))
    await act(async () => jest.advanceTimersByTimeAsync(30_000))
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('mantiene token y cierra room como no intencional al desmontar', async () => {
    const { unmount } = render(<GameRoomPage />)
    await flushJoinDelay()
    await waitFor(() => expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token'))

    act(() => {
      unmount()
    })

    expect(leave).toHaveBeenCalledWith(false)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
  })

  it('reconecta sin recargar la página ni duplicar el reintento del SDK al cerrarse una sala', async () => {
    const first = makeRoom()
    mockJoinById.mockResolvedValueOnce(first as never)
    mockReconnect.mockResolvedValueOnce(makeRoom({ reconnectionToken: 'rotated' }) as never)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(first.reconnection.enabled).toBe(false)
    emitState({ phase: 'APUESTA_4_CARTAS' })
    act(() => {
      messageHandlers.get('private-cards')?.(['1O', '7C'])
      errorHandler?.(1006)
      _leaveHandler?.(1006)
      _leaveHandler?.(1006)
    })
    expect(screen.queryByTestId('board')).not.toBeInTheDocument()
    await flushJoinDelay()
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    expect(mockReconnect).toHaveBeenCalledWith('fresh-token')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('rotated')
    expect(send).toHaveBeenCalledTimes(2)
    emitState()
    expect(screen.getByText('Sala de espera')).toBeInTheDocument()
  })

  it('un cierre normal del servidor retira tablero, cartas y reserva sin abrir otro asiento', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS' })
    act(() => messageHandlers.get('private-cards')!(['1O', '7C']))
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
    act(() => _leaveHandler!(1000))
    expect(screen.queryByTestId('board')).toBeNull()
    expect(screen.getByRole('button', { name: 'Volver a las mesas' })).toBeEnabled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(sessionStorage.getItem('seatOwner_room-123')).toBeNull()
    await act(async () => jest.advanceTimersByTimeAsync(60_001))
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
  })

  it.each(['vencida', 'sustituida'])('recargar una pestaña %s no crea una plaza sin pasar por el lobby', async causa => {
    if (causa === 'vencida') {
      saveSeat('expired-token')
      mockReconnect.mockRejectedValue(new Error('expired'))
    }

    const first = render(<GameRoomPage />)
    await flushJoinDelay()
    if (causa === 'sustituida') act(() => { _leaveHandler?.(4000) })
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    first.unmount()
    mockJoinById.mockClear()
    mockReconnect.mockClear()

    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(screen.getByText(/Ya no ocupas un asiento en esta mesa/)).toBeInTheDocument()
  })
  it.each([4403, 4000])('ante cierre %i libera el asiento sin recargar ni atribuir la salida a un admin', async code => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    await waitFor(() => expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token'))
    jest.clearAllTimers()

    act(() => {
      _leaveHandler?.(code)
    })

    expect(await screen.findByText(/Ya no ocupas un asiento en esta mesa/)).toBeInTheDocument()
    expect(screen.queryByText(/administrador/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Sincronizando tu mesa...')).not.toBeInTheDocument()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(mockReconnect).not.toHaveBeenCalled()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('usa Jugador como fallback cuando una propuesta apunta a un jugador ausente', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ proposedPique: 1_000_000, proposedPiqueBy: 'missing-player' })

    expect(await screen.findByText(/Jugador propone/)).toBeInTheDocument()
  })

  it('si falla la entrada ofrece soporte y una salida sin exponer respuestas técnicas', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const joinError = new Error('network down /private-path?token=reserved')
    mockJoinById.mockRejectedValue(joinError)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/Revisa tu conexión/)).toBeVisible()
    expect(screen.queryByText(/private-path/)).not.toBeInTheDocument()
    expect(consoleError).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Contar un problema' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Contar un problema')
  })

  it('cierra el modal de reglas desde el botón onClose', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      window.dispatchEvent(new Event('open-rules-modal'))
    })
    expect(screen.getByText('Reglas abiertas')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Reglas abiertas'))
    expect(screen.queryByText('Reglas abiertas')).not.toBeInTheDocument()
  })

  it('cierra el modal de ayuda de mesa desde el botón onClose', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      window.dispatchEvent(new Event('open-table-help'))
    })
    expect(screen.getByText('Ayuda room-123 user-1')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Ayuda room-123 user-1'))
    expect(screen.queryByText('Ayuda room-123 user-1')).not.toBeInTheDocument()
  })

  it('actualiza orientación cuando cambia el evento de media query', async () => {
    let orientationHandler: ((e: { matches: boolean }) => void) | undefined
    window.matchMedia = jest.fn(() => ({
      matches: false,
      addEventListener: jest.fn((type: string, handler: (e: { matches: boolean }) => void) => {
        if (type === 'change') orientationHandler = handler
      }),
      removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia

    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    expect(screen.queryByText('Gira tu teléfono')).not.toBeInTheDocument()

    act(() => {
      orientationHandler?.({ matches: true })
    })

    expect(await screen.findByText('Gira tu teléfono')).toBeInTheDocument()
  })

  it('muestra banda con details nulo y calcula banda de 5000 con pique mínimo alto', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ minPique: 1_000_000 })

    // La sala de espera muestra la banda por jugador: minPique 1.000.000 centavos
    // → banda 500.000 centavos → 5.000 fichas por jugador (texto repartido en varios nodos).
    expect(screen.getByTestId('waiting-room')).toHaveTextContent('Banda 5.000 fichas por jugador')

    act(() => {
      messageHandlers.get('banda')?.({ winnerNickname: 'Ana', totalBanda: 5000, bandaPerPlayer: 5000 })
    })

    expect(screen.getByText(/Ana \+50 fichas/)).toBeInTheDocument()
    expect(screen.getByText(/0 jugador/i)).toBeInTheDocument()
  })

  it('despacha eventos de moderación de voz al silenciar y reactivar', async () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    render(<GameRoomPage />)
    await flushJoinDelay()

    act(() => {
      // Mensaje de muteo con razón personalizada.
      messageHandlers.get('admin:muted')?.({ muted: true, reason: 'Comportamiento' })
    })
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'admin-voice-muted',
      detail: expect.objectContaining({ reason: 'Comportamiento' }),
    }))

    act(() => {
      // Mensaje de muteo sin `muted:true` → se ignora (rama negativa).
      messageHandlers.get('admin:muted')?.({ muted: false })
      // Muteo sin razón → usa el texto por defecto.
      messageHandlers.get('admin:muted')?.({ muted: true })
      messageHandlers.get('admin:unmuted')?.({})
    })
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'admin-voice-muted',
      detail: expect.objectContaining({ reason: 'Silenciado por admin' }),
    }))
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'admin-voice-unmuted' }))
  })

  it('no reprograma recarga cuando la sala se cierra con código normal (1000)', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      // Código 1000 → cierre intencional: no debe mostrar overlay de reconexión.
      _leaveHandler?.(1000)
    })

    expect(screen.queryByText('Sincronizando tu mesa...')).not.toBeInTheDocument()
  })

  it('permite la salida aunque no haya almacenamiento de sesión disponible', () => {
    mockGateBlocked = true
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('storage unavailable') })
    try {
      render(<GameRoomPage />)
      fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
      expect(push).toHaveBeenCalledWith('/lobby')
      expect(mockJoinById).not.toHaveBeenCalled()
    } finally {
      mockGateBlocked = false
    }
  })

  it('no reserva ni recupera asiento en Colyseus cuando RequirementsGate bloquea (UX-03)', async () => {
    mockGateBlocked = true
    saveSeat('saved-token')
    try {
      render(<GameRoomPage />)
      await act(async () => {
        jest.advanceTimersByTime(500)
      })
      expect(screen.getByTestId('requirements-gate-blocked')).toBeInTheDocument()
      expect(mockJoinById).not.toHaveBeenCalled()
      expect(mockReconnect).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
      expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
      expect(push).toHaveBeenCalledWith('/lobby')
    } finally {
      mockGateBlocked = false
    }
  })
})
