import { act, StrictMode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import GameRoomPage from '../page'
import { useParams } from 'next/navigation'
import { client } from '@/lib/colyseus'
import { createClient } from '@/utils/supabase/client'
import { readRecoveryReceipt, resolveRecoveredRoom } from '@/app/actions/recovery'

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
          <button onClick={() => (props.onJuegoValidationResolved as () => void)()}>Resolver validación</button>
           Board {String(props.phase)} cards={String(props.myCards)} disabled={JSON.stringify(props.disabledChips)} juego={JSON.stringify(props.validJuegoOption)} validation={JSON.stringify(props.juegoValidation)} reopen={String(props.piqueReopenActive)} paso={JSON.stringify(props.pasoJuegoChoice)}
          <button onClick={() => (props.onPasoJuegoResolved as () => void)()}>Resolver paso</button>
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
  GameHeader: ({ onMenuClick, tableCode, handCode }: {
    onMenuClick: () => void; tableCode?: string; handCode?: string
  }) => <><button onClick={onMenuClick}>Abrir menu</button><span>{tableCode}</span><span>{handCode}</span></>,
}))

jest.mock('@/components/game/RulesModal', () => ({
  RulesModal: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => isOpen ? <button onClick={onClose}>Reglas abiertas</button> : null,
}))

jest.mock('@/components/game/ReconnectOverlay', () => ({
  ReconnectOverlay: ({ isVisible, message }: { isVisible: boolean; message: string }) => isVisible ? <p>{message}</p> : null,
}))

jest.mock('@/components/game/DepositModal', () => ({
  DepositModal: ({ isOpen, onClose, onSubmitted }: { isOpen: boolean; onClose: () => void; onSubmitted?: () => void }) => isOpen ? (
    <>
      <button onClick={onClose}>Deposito abierto</button>
      <button onClick={() => { onSubmitted?.(); onClose() }}>Enviar recarga</button>
    </>
  ) : null,
}))

jest.mock('@/components/game/TransferModal', () => ({
  GameTransferModal: ({ isOpen, myChips, onClose }: { isOpen: boolean; myChips: number; onClose: () => void }) => isOpen ? <button onClick={onClose}>Transferir {myChips}</button> : null,
}))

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
  readRecoveryReceipt: jest.fn(),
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

function makeSupabase(balance = 6_000_000) {
  return {
    rpc: jest.fn().mockResolvedValue({ data: false }),
    auth: {
      onAuthStateChange,
      getUser: jest.fn(() => Promise.resolve({ data: { user: { id: 'user-1', user_metadata: { username: 'Ana' } } } })),
      getSession: jest.fn(() => Promise.resolve({ data: { session: { access_token: 'access-token', user: { id: 'user-1' } } } })),
    },
    from: jest.fn((table: string) => ({
      select: jest.fn(() => ({
        eq: jest.fn(() => ({
          single: jest.fn(() => Promise.resolve({
            data: table === 'wallets' ? { balance_cents: balance } : { last_device_id: 'device-db' },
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
    mockResolveRecoveredRoom.mockReset().mockResolvedValue(null)
    jest.mocked(readRecoveryReceipt).mockResolvedValue(null)
  })

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers()
    })
    jest.useRealTimers()
    jest.restoreAllMocks()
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
    mockReconnect.mockRejectedValueOnce(Error('expired'))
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

  it('salir antes de arrancar cancela el acceso a la sesión y la reserva', async () => {
    const page = render(<GameRoomPage />)
    page.unmount()
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['rechazo', 'éxito'])('una reconexión tardía no reemplaza el token posterior al salir (%s)', async result => {
    saveSeat('anterior')
    const pending = Promise.withResolvers<ReturnType<typeof makeRoom>>()
    mockReconnect.mockReturnValueOnce(pending.promise as unknown as ReturnType<typeof client.reconnect>)
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    page.unmount()
    saveSeat('actual')
    await act(async () => {
      if (result === 'rechazo') pending.reject(Error('expired'))
      else pending.resolve(makeRoom())
    })
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('actual')
    expect(leave).toHaveBeenCalledTimes(result === 'rechazo' ? 0 : 1)
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('no deduce fichas del almacenamiento si no pudo verificar la billetera', async () => {
    const { read } = deferredRead('wallets')
    read.resolve({ data: null })
    sessionStorage.setItem('chips_room-123', '99000000')
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.getByText(/no se pudo verificar el saldo/i)).toBeVisible()
  })

  it('un error sin mensaje tras agotar la búsqueda conserva un único intento de recuperación', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {})
    saveSeat('anterior')
    mockReconnect.mockRejectedValueOnce({ code: 4404 })
    mockJoinById.mockRejectedValueOnce({})
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(warning).toHaveBeenCalledWith('Fallo al reconectar:', { code: 4404 })
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Error al conectar con la sala')).toBeVisible()
  })

  it('ante un error de transporte sin texto muestra un mensaje legible', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    render(<GameRoomPage />)
    await flushJoinDelay()
    act(() => errorHandler!(4000))
    expect(screen.getByText('Ocurrió un error inesperado al conectar al servidor.')).toBeVisible()
  })

  it('sale de la verificación aunque el navegador bloquee el almacenamiento', () => {
    mockGateBlocked = true
    try {
      render(<GameRoomPage />)
      jest.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw Error('Bloqueado') })
      fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
      expect(push).toHaveBeenCalledWith('/lobby')
      expect(mockJoinById).not.toHaveBeenCalled()
    } finally {
      mockGateBlocked = false
    }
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
    expect(screen.getByText(/no se pudo verificar el saldo/i)).toBeVisible()
  })

  it('una ruta sin identificador informa el problema sin reservar asiento', async () => {
    jest.mocked(useParams).mockReturnValue({ id: '' })
    try {
      render(<GameRoomPage />)
      await flushJoinDelay()
      expect(screen.getByText(/Falta el identificador de la mesa/)).toBeVisible()
      expect(mockJoinById).not.toHaveBeenCalled()
    } finally {
      jest.mocked(useParams).mockReturnValue({ id: 'room-123' })
    }
  })

  it('StrictMode reserva un solo asiento y lo cierra una vez', async () => {
    const page = render(<StrictMode><GameRoomPage /></StrictMode>)
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(leave).not.toHaveBeenCalled()
    page.unmount()
    expect(leave).toHaveBeenCalledTimes(1)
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

  it('no hereda la recuperación si cambia el titular durante la espera', async () => {
    const supabase = makeSupabase()
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockJoinById.mockRejectedValueOnce(new Error('room not found'))
    render(<GameRoomPage />)
    await flushJoinDelay()
    supabase.auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'user-2', user_metadata: { username: 'Beto' } } } })
    await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
    expect(screen.getByRole('alert')).toHaveTextContent('La sesión cambió')
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('seatOwner_room-123')).toBeNull()
  })

  it('ignora un fallo de consulta si ya se abandonó la página', async () => {
    const pending = Promise.withResolvers<null>()
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockReturnValueOnce(pending.promise)
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    page.unmount()
    await act(async () => { pending.reject(Error('conexión perdida')) })
    expect(log).not.toHaveBeenCalled()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('limita los reintentos de transporte sin reservar otro asiento', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockJoinById.mockRejectedValue(new Error('room not found'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { await jest.advanceTimersByTimeAsync(122_000) })
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos entrar')
    expect(mockJoinById).toHaveBeenCalledTimes(61)
    expect(mockReconnect).toHaveBeenCalledTimes(1)
    expect(mockJoinById.mock.calls.every(([, options]) => options?.returnOnly === true)).toBe(true)
  })

  it.each(['2026-12-28T12:00:00Z', '2026-12-28T14:00:00+02:00'])(
    'calcula el mismo minuto restante para el vencimiento %s', async deadline => {
      jest.setSystemTime(new Date('2026-12-28T11:59:00Z'))
      saveSeat('expired-token')
      mockReconnect.mockRejectedValueOnce(new Error('expired'))
      mockResolveRecoveredRoom.mockResolvedValueOnce({ status:'recovery_pending', recoveredRoomId:'nueva', deadline })
      render(<GameRoomPage />)
      await flushJoinDelay()
      expect(screen.getByText(/Tiempo restante: 1:00/)).toBeInTheDocument()
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000) })
      expect(screen.getByText(/plazo de recuperación terminó/i)).toBeInTheDocument()
    },
  )

  it('recupera el plazo original tras perder la conexión durante la espera sin volver a reservar', async () => {
    saveSeat('segundo-token')
    mockReconnect.mockResolvedValueOnce(makeRoom({ roomId: 'relevo' }) as never)
    const deadline = new Date(Date.now() + 39_000).toISOString()
    mockResolveRecoveredRoom.mockResolvedValueOnce({ status: 'recovery_pending', recoveredRoomId: 'relevo', deadline })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    emitState({ phase: 'PIQUE', recoveryLocked: true })
    emitState({ phase: 'PIQUE', recoveryLocked: true })
    act(() => { messageHandlers.get('private-cards')?.(['1O', '7C']) })
    expect(await screen.findByText(/Esperando a los demás jugadores.*Tiempo restante: 0:39/)).toBeVisible()
    await act(async () => { await jest.advanceTimersByTimeAsync(6_000) })
    expect(screen.getByText(/Tiempo restante: 0:33/)).toBeVisible()
    expect(mockResolveRecoveredRoom.mock.calls).toEqual([['room-123']])
    expect(mockJoinById).not.toHaveBeenCalled()
    emitState({ phase: 'PIQUE', recoveryLocked: false })
    expect(screen.queryByText(/Tiempo restante/)).toBeNull()
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
  })

  it.each(['reanudada', 'otra sala', 'desmontaje', 'otro titular', 'respuesta tardía'])(
    'ignora el plazo que ya no corresponde a la reconexión por token (%s)', async reason => {
      saveSeat('segundo-token')
      mockReconnect.mockResolvedValueOnce(makeRoom({ roomId: 'relevo' }) as never)
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof resolveRecoveredRoom>>>()
      mockResolveRecoveredRoom.mockReturnValueOnce(pending.promise)
      const view = render(<GameRoomPage />)
      await flushJoinDelay()
      emitState({ phase: 'PIQUE', recoveryLocked: true })
      expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
      if (reason === 'respuesta tardía') emitState({ phase: 'PIQUE', recoveryLocked: false })
      if (reason === 'desmontaje') view.unmount()
      if (reason === 'otro titular') act(() => { onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null) })
      await act(async () => {
        pending.resolve({
          status: reason === 'reanudada' ? 'resumed' : 'recovery_pending',
          recoveredRoomId: reason === 'otra sala' ? 'otro-destino' : 'relevo',
          deadline: new Date(Date.now() + 45_000).toISOString(),
        })
      })
      expect(screen.queryByText(/Tiempo restante|Esperando a los demás jugadores/)).toBeNull()
      expect(mockJoinById).not.toHaveBeenCalled()
    },
  )

  it('reintenta una consulta fallida durante la espera sin ampliar el plazo ni ocultar la mesa al reanudar', async () => {
    saveSeat('segundo-token')
    mockReconnect.mockResolvedValueOnce(makeRoom({ roomId: 'relevo' }) as never)
    mockResolveRecoveredRoom.mockRejectedValueOnce(new Error('corte')).mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 27_000).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'PIQUE', recoveryLocked: true })
    await act(async () => { await jest.advanceTimersByTimeAsync(2_100) })
    expect(screen.getByText(/Tiempo restante: 0:25/)).toBeVisible()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(2)
    emitState({ phase: 'PIQUE', recoveryLocked: false })
    expect(screen.queryByText(/Tiempo restante/)).toBeNull()
  })

  it.each(['sin respuesta', 'desmontaje', 'cierre de sesión', 'reanuda'])(
    'limita la consulta del reloj y cancela las consultas pendientes (%s)', async reason => {
      saveSeat('segundo-token')
      mockReconnect.mockResolvedValueOnce(makeRoom({ roomId: 'relevo' }) as never)
      const view = render(<GameRoomPage />)
      await flushJoinDelay()
      emitState({ phase: 'PIQUE', recoveryLocked: true })
      await act(async () => { await jest.advanceTimersByTimeAsync(1_000) })
      expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
      if (reason === 'desmontaje') view.unmount()
      if (reason === 'cierre de sesión') act(() => onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null))
      if (reason === 'reanuda') emitState({ phase: 'PIQUE', recoveryLocked: false })
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000) })
      expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(reason === 'sin respuesta' ? 2 : 1)
      expect(screen.queryByText(/Tiempo restante|Partida cancelada/)).toBeNull()
      expect(mockJoinById).not.toHaveBeenCalled()
    },
  )

  it('espera la publicación tras la caída y mantiene el bloqueo hasta el último reingreso', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockJoinById.mockRejectedValueOnce(new Error('room not found'))
    mockResolveRecoveredRoom.mockResolvedValueOnce(null).mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'nueva',
      deadline: new Date(Date.now() + 90_000).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
    expect(mockJoinById).toHaveBeenLastCalledWith('nueva', expect.objectContaining({
      userId: 'user-1', returnOnly: true, accessToken: 'access-token',
    }))
    emitState({ phase: 'DESCARTE', recoveryLocked: true })
    act(() => { messageHandlers.get('private-cards')?.(['1O', '7C']) })
    expect(screen.getByText(/Esperando a los demás jugadores/)).toBeInTheDocument()
    emitState({ phase: 'DESCARTE', recoveryLocked: false })
    expect(screen.queryByText(/Esperando a los demás jugadores/)).not.toBeInTheDocument()
    expect(mockJoinById).toHaveBeenCalledTimes(2)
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
    const originalJoinError = new Error('Mesa original no disponible')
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
    const originalJoinError = new Error('Mesa original no disponible')
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    sessionStorage.removeItem('reconnectionToken_room-123')
    mockJoinById.mockRejectedValue(originalJoinError)
    mockResolveRecoveredRoom.mockResolvedValue(null)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText('Mesa original no disponible')).toBeInTheDocument()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledWith('room-123')
    expect(mockJoinById).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith('Join Error:', originalJoinError)
  })

  it('informa del vencimiento cuando el join falla y el mapping pendiente ya venció', async () => {
    sessionStorage.removeItem('reconnectionToken_room-123')
    mockJoinById.mockRejectedValueOnce(new Error('Mesa original no disponible'))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'recovery_pending',
      recoveredRoomId: 'recovered-room-456',
      deadline: new Date(Date.now() - 1_000).toISOString(),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/plazo de recuperación terminó/i)).toBeInTheDocument()
    expect(screen.getByText(/historial de movimientos/i)).toBeInTheDocument()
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
    expect(screen.queryByText(/Fondos insuficientes/)).not.toBeInTheDocument()
  })

  it('indica cómo verificar la devolución si vence la recuperación pendiente', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValue({
      status: 'recovery_pending',
      recoveredRoomId: 'recovered-room-456',
      deadline: new Date(Date.now() - 1_000).toISOString(),
    })

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/plazo de recuperación terminó/i)).toBeInTheDocument()
    expect(screen.getByText(/historial de movimientos/i)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(screen.queryByText('No pudimos entrar a la mesa')).not.toBeInTheDocument()
    expect(screen.queryByText(/devolvimos/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ver movimientos' }))
    expect(push).toHaveBeenCalledWith('/wallet/history')
  })

  it.each([500_000, null])('consulta solo el abono propio al cerrar la espera (%s)', async refundCents => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 120_000).toISOString(),
    })
    mockJoinById.mockResolvedValueOnce(makeRoom({ roomId: 'relevo' }) as never)
    jest.mocked(readRecoveryReceipt).mockResolvedValueOnce({ refundCents })
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'PIQUE', recoveryLocked: true })
    await act(async () => { _leaveHandler?.(4000) })
    expect(readRecoveryReceipt).toHaveBeenCalledWith('relevo', 'user-1')
    expect(screen.getByRole('heading', { name: 'Partida cancelada' })).toBeInTheDocument()
    expect(!!screen.queryByText(/devolvimos.*5\.000/i)).toBe(!!refundCents)
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(send).not.toHaveBeenCalledWith('abandon')
  })

  it('no vuelve a esperar dos minutos si el jugador llega después de la devolución', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockJoinById.mockRejectedValueOnce(new Error('room not found'))
    jest.mocked(readRecoveryReceipt).mockResolvedValueOnce({ refundCents: 500_000 })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/devolvimos.*5\.000/i)).toBeInTheDocument()
    await act(async () => { await jest.advanceTimersByTimeAsync(6000) })
    expect(mockJoinById).toHaveBeenCalledTimes(1)
  })

  it('permite consultar los movimientos sin afirmar que hubo abono si falla la lectura al vencer', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 2_000).toISOString(),
    })
    jest.mocked(readRecoveryReceipt).mockRejectedValueOnce(new Error('sin conexión'))
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000) })
    await act(async () => { _leaveHandler?.(4000) })
    expect(screen.getByText('Terminó la espera')).toBeInTheDocument()
    expect(screen.queryByText(/devolvimos|partida cancelada/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ver movimientos' }))
    expect(push).toHaveBeenCalledWith('/wallet/history')
    expect(mockJoinById).toHaveBeenCalledTimes(1)
  })

  it('una pestaña sustituida antes de vencer conserva el aviso de asiento liberado', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 45_000).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { _leaveHandler?.(4000) })
    expect(screen.getByText(/Ya no ocupas un asiento/)).toBeInTheDocument()
    expect(screen.queryByText(/devolvimos|partida cancelada/i)).not.toBeInTheDocument()
  })

  it.each([true, false])('muestra el recibo que se confirmó entre la búsqueda y el vencimiento, con token %s', async hasToken => {
    if (hasToken) {
      saveSeat('expired-token')
      mockReconnect.mockRejectedValueOnce(new Error('expired'))
    } else {
      mockJoinById.mockRejectedValueOnce(new Error('Mesa original no disponible'))
    }
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() - 1000).toISOString(),
    })
    jest.mocked(readRecoveryReceipt).mockResolvedValueOnce({ refundCents: 500_000 })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(readRecoveryReceipt).toHaveBeenCalledWith('relevo', 'user-1')
    expect(screen.getByText(/devolvimos.*5\.000/i)).toBeInTheDocument()
    expect(mockJoinById).toHaveBeenCalledTimes(hasToken ? 0 : 1)
  })

  it('no consulta un recibo de otra persona al abrir una sala sin sesión', async () => {
    mockCreateClient.mockReturnValue(makeAnonymousSupabase() as unknown as ReturnType<typeof createClient>)
    mockJoinById.mockRejectedValueOnce(new Error('room not found'))
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(readRecoveryReceipt).not.toHaveBeenCalled()
    expect(screen.getByText('No pudimos entrar a la mesa')).toBeInTheDocument()
  })

  it('salir de la espera al agotarse el contador conserva la reserva hasta el cierre del motor', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 2_000).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000) })
    fireEvent.click(screen.getByRole('button', { name: 'Volver a las mesas' }))
    expect(leave).toHaveBeenCalledWith(false)
    expect(send).not.toHaveBeenCalledWith('abandon')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    expect(push).toHaveBeenCalledWith('/lobby')
  })

  it('descarta el recibo pendiente cuando cambia la cuenta', async () => {
    const lookup = Promise.withResolvers<{ refundCents: number }>()
    saveSeat('expired-token')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockJoinById.mockRejectedValueOnce(new Error('room not found'))
    jest.mocked(readRecoveryReceipt).mockReturnValueOnce(lookup.promise)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(readRecoveryReceipt).toHaveBeenCalled()
    act(() => onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null))
    await act(async () => { lookup.resolve({ refundCents: 500_000 }) })
    expect(screen.queryByText(/devolvimos/i)).not.toBeInTheDocument()
    expect(screen.getByText(/la sesión cambió/i)).toBeInTheDocument()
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
    expect(screen.getByText('Deposito abierto')).toBeInTheDocument()
    expect(screen.getByText('Transferir 6000000')).toBeInTheDocument()
    expect(screen.getByText('Ayuda room-123 user-1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /abrir menu/i }))
    expect(send).toHaveBeenCalledWith('abandon')
    expect(leave).toHaveBeenCalledWith(true)
    expect(push).toHaveBeenCalledWith('/lobby')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
  })

  it('avisa al servidor cuando la recarga se envía desde la mesa', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()
    act(() => { window.dispatchEvent(new Event('open-recharge-modal')) })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar recarga' }))
    expect(send).toHaveBeenCalledWith('broke-choice', { choice: 'recharge_submitted' })
    expect(screen.queryByText('Deposito abierto')).not.toBeInTheDocument()
  })

  it('pasa al lobby el estado de votaciones de la sala de espera', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({
      rechargeWaitVoting: true, rechargeWaitTargetIds: 'player-2', rechargeWaitVotersTotal: 1,
      players: new Map([
        ['player-1', { id: 'player-1', nickname: 'Ana', connected: true, chips: 6_000_000, isReady: false, cardCount: 0, lobbyStatus: '' }],
        ['player-2', { id: 'player-2', nickname: 'Beto', connected: true, chips: 0, isReady: false, cardCount: 0, lobbyStatus: 'recharge_pending' }],
      ]),
    })
    expect(screen.getByRole('region', { name: '¿Esperamos la recarga de Beto?' })).toBeInTheDocument()
    expect(screen.getByText('Recarga en revisión')).toBeInTheDocument()
  })

  it('permite volver a votar por la misma recarga cuando el servidor abre otro plazo', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    const vote = { rechargeWaitVoting: true, rechargeWaitTargetIds: 'player-2', rechargeWaitVotersTotal: 2 }
    emitState({ ...vote, rechargeWaitVoteDeadline: 1000 })
    fireEvent.click(screen.getByRole('button', { name: 'Esperar 5 min' }))
    emitState({ ...vote, rechargeWaitVoteDeadline: 1000 })
    expect(screen.queryByRole('button', { name: 'No esperar' })).not.toBeInTheDocument()
    emitState({ ...vote, rechargeWaitVoteDeadline: 5000 })
    fireEvent.click(screen.getByRole('button', { name: 'No esperar' }))
    expect(send).toHaveBeenCalledWith('recharge-wait-vote', { choice: 'no_wait' })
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

  it('recupera la referencia de la sala y descarta la mano anterior al volver a empezar', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'PIQUE' })
    act(() => {
      messageHandlers.get('room-config')?.({ references: { room: 'SAL-2', game: 'MAN-37' } })
    })
    expect(screen.getByText('SAL-2')).toBeVisible()
    expect(screen.getByText('MAN-37')).toBeVisible()

    emitState({ phase: 'LOBBY' })
    emitState({ phase: 'PIQUE' })
    expect(screen.queryByText('MAN-37')).not.toBeInTheDocument()
    act(() => {
      messageHandlers.get('room-references')?.({ room: 'SAL-2', table: 'M-1', game: 'MAN-38' })
    })
    expect(screen.getByText('M-1')).toBeVisible()
    expect(screen.getByText('MAN-38')).toBeVisible()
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
    expect(screen.getByText(/Ana \+\$/)).toBeInTheDocument()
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
      messageHandlers.get('insufficient-balance')?.({ required: 5000000, current: 1000, message: 'Recarga para seguir' })
    })
    expect(screen.getByText('Recarga para seguir')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cargar saldo' }))
    expect(screen.getByText('Deposito abierto')).toBeInTheDocument()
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

  it.each(['recovery_pending', 'resumed'] as const)(
    'vuelve desde una pestaña nueva con menos del mínimo si conserva un asiento (%s)', async status => {
      mockCreateClient.mockReturnValue(makeSupabase(4_500_000) as unknown as ReturnType<typeof createClient>)
      mockResolveRecoveredRoom.mockResolvedValueOnce({
        status, recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 48_000).toISOString(),
      })
      render(<GameRoomPage />)
      await flushJoinDelay()
      expect(mockResolveRecoveredRoom.mock.calls).toEqual([['room-123']])
      expect(mockReconnect).not.toHaveBeenCalled()
      expect(mockJoinById.mock.calls).toEqual([['relevo', expect.objectContaining({
        userId: 'user-1', accessToken: 'access-token', returnOnly: true, chips: 4_500_000,
      })]])
      expect(screen.queryByText(/Fondos insuficientes/)).toBeNull()
      expect(readRecoveryReceipt).not.toHaveBeenCalled()
    },
  )

  it('con menos del mínimo y el plazo agotado consulta el cierre sin intentar una plaza', async () => {
    mockCreateClient.mockReturnValue(makeSupabase(4_500_000) as unknown as ReturnType<typeof createClient>)
    mockResolveRecoveredRoom.mockResolvedValueOnce({
      status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() - 1).toISOString(),
    })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/plazo de recuperación terminó/i)).toBeVisible()
    expect(readRecoveryReceipt).toHaveBeenCalledWith('relevo', 'user-1')
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('la cancelación confirmada prevalece sobre el mínimo al abrir una pestaña nueva', async () => {
    mockCreateClient.mockReturnValue(makeSupabase(1_000) as unknown as ReturnType<typeof createClient>)
    jest.mocked(readRecoveryReceipt).mockResolvedValueOnce({ refundCents: null })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(readRecoveryReceipt).toHaveBeenCalledWith('room-123', 'user-1')
    expect(screen.getByText('Partida cancelada')).toBeVisible()
    expect(screen.queryByText(/devolvimos/i)).toBeNull()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('descarta el destino de una sesión que terminó mientras se verificaba el mínimo', async () => {
    mockCreateClient.mockReturnValue(makeSupabase(4_500_000) as unknown as ReturnType<typeof createClient>)
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof resolveRecoveredRoom>>>()
    mockResolveRecoveredRoom.mockReturnValueOnce(pending.promise)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockResolveRecoveredRoom).toHaveBeenCalledTimes(1)
    act(() => onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null))
    await act(async () => {
      pending.resolve({ status: 'recovery_pending', recoveredRoomId: 'relevo', deadline: new Date(Date.now() + 45_000).toISOString() })
    })
    expect(screen.getByRole('alert')).toHaveTextContent('La sesión cambió')
    expect(sessionStorage.getItem('chips_room-123')).toBeNull()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('descarta la confirmación de una plaza si la sesión terminó durante la consulta', async () => {
    const pending = Promise.withResolvers<{ data: boolean }>()
    const supabase = makeSupabase(4_500_000)
    supabase.rpc.mockReturnValueOnce(pending.promise)
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(supabase.rpc).toHaveBeenCalledWith('has_my_recent_table_seat', { p_room_id: 'room-123' })
    act(() => onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null))
    await act(async () => pending.resolve({ data: true }))
    expect(screen.getByRole('alert')).toHaveTextContent('La sesión cambió')
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('sin token y por debajo del mínimo solo intenta recuperar la plaza propia durante la gracia', async () => {
    const supabase = makeSupabase(4_500_000)
    supabase.rpc.mockResolvedValueOnce({ data: true })
    mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(supabase.rpc).toHaveBeenCalledWith('has_my_recent_table_seat', { p_room_id: 'room-123' })
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      userId: 'user-1', accessToken: 'access-token', returnOnly: true, chips: 4_500_000,
    }))
    expect(send).toHaveBeenCalledWith('request-resync')
  })

  it.each([{ data: 'true' }, { data: true, error: new Error('red') }])(
    'no usa una reserva sin confirmar para entrar por debajo del mínimo (%j)', async reply => {
      const supabase = makeSupabase(4_500_000)
      supabase.rpc.mockResolvedValueOnce(reply)
      mockCreateClient.mockReturnValue(supabase as unknown as ReturnType<typeof createClient>)
      render(<GameRoomPage />)
      await flushJoinDelay()
      expect(mockJoinById).not.toHaveBeenCalled()
    },
  )

  it('bloquea entrada si el saldo es insuficiente antes de abrir Colyseus', async () => {
    mockCreateClient.mockReturnValue(makeSupabase(1000) as unknown as ReturnType<typeof createClient>)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText(/Fondos insuficientes/)).toBeInTheDocument()
    expect(mockJoinById).not.toHaveBeenCalled()
  })

  it('auto-cancela listo en portrait y desbloquea orientacion al desmontar', async () => {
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
    await screen.findByTestId('voice-chat')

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
    fireEvent.click(screen.getByRole('button', { name: '$10.000' }))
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
    expect(consoleError).toHaveBeenCalledWith('Colyseus Error [%s]: %s', 4000, 'Mesa no disponible')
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

  it('tras expirar el token solo intenta recuperar un asiento existente', async () => {
    saveSeat('expired-token')
    mockReconnect.mockRejectedValue(new Error('expired'))
    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      userId: 'user-1', returnOnly: true,
    }))
  })

  it('avisa del fallo de red y solicita solo la reserva del titular', async () => {
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    saveSeat('stale-token')
    mockReconnect.mockRejectedValue(new Error('network down'))

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(consoleWarn).toHaveBeenCalledWith('Fallo al reconectar:', 'network down')
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      userId: 'user-1', returnOnly: true,
    }))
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

  it.each([true, false])('solo recarga a los tres segundos si la mesa sigue abierta (%s)', async abierta => {
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    // jsdom avisa por la consola al recibir una navegación real de Location.reload.
    const navigation = jest.spyOn(console, 'error').mockImplementation(() => {})
    act(() => {
      _leaveHandler!(1006)
      _leaveHandler!(1006)
    })
    expect(screen.getByText('Sincronizando tu mesa...')).toBeVisible()
    await act(async () => jest.advanceTimersByTimeAsync(2_999))
    expect(navigation).not.toHaveBeenCalled()
    if (!abierta) page.unmount()
    await act(async () => jest.advanceTimersByTimeAsync(1))
    expect(navigation).toHaveBeenCalledTimes(abierta ? 1 : 0)
    if (abierta) {
      expect(navigation).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.stringMatching(/not implemented: navigation/i),
        stack: expect.stringContaining('Location.reload'),
      }))
    }
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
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

  it('un cierre 4403 durante la reserva no intenta otra entrada', async () => {
    saveSeat('revocado')
    mockReconnect.mockRejectedValueOnce({ code: 4403 })
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(screen.getByText(/Ya no ocupas un asiento/)).toBeVisible()
    expect(mockJoinById).not.toHaveBeenCalled()
    expect(mockResolveRecoveredRoom).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBeNull()
    expect(sessionStorage.getItem('seatOwner_room-123')).toBeNull()
  })

  it('una apuesta que dejó menos del mínimo permite al motor reconocer una reserva por titular', async () => {
    saveSeat('consumido')
    mockReconnect.mockRejectedValueOnce(new Error('expired'))
    mockCreateClient.mockReturnValue(makeSupabase(4_900_000) as unknown as ReturnType<typeof createClient>)
    render(<GameRoomPage />)
    await flushJoinDelay()
    expect(mockJoinById).toHaveBeenCalledWith('room-123', expect.objectContaining({
      userId: 'user-1', accessToken: 'access-token', chips: 4_900_000,
    }))
    expect(send).toHaveBeenCalledWith('request-resync')
  })

  it.each([true, false])('impide el reenvío automático de apuestas tras una caída (con token %s)', async withToken => {
    const source = makeRoom()
    if (withToken) {
      saveSeat('anterior')
      mockReconnect.mockResolvedValueOnce(source as never)
    } else {
      mockJoinById.mockResolvedValueOnce(source as never)
    }
    const page = render(<GameRoomPage />)
    await flushJoinDelay()
    emitState({ phase: 'APUESTA_4_CARTAS' })
    act(() => messageHandlers.get('private-cards')!(['1O', '7C']))
    expect(screen.getByTestId('board')).toHaveTextContent('cards=1O,7C')
    expect(source.reconnection.enabled).toBe(false)
    act(() => _leaveHandler!(1006))
    expect(screen.queryByTestId('board')).toBeNull()
    expect(screen.getByText('Sincronizando tu mesa...')).toBeVisible()
    expect(sessionStorage.getItem('reconnectionToken_room-123')).toBe('fresh-token')
    page.unmount()
  })


  it.each(['vencida', 'sustituida'])('recargar una pestaña %s no crea una plaza sin pasar por el lobby', async causa => {
    if (causa === 'vencida') {
      saveSeat('expired-token')
      mockReconnect.mockRejectedValue(new Error('expired'))
      mockJoinById.mockRejectedValueOnce(new Error('No hay una reserva vigente'))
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

  it('muestra error si no puede unirse a Colyseus', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const joinError = new Error('servidor caido')
    mockJoinById.mockRejectedValue(joinError)

    render(<GameRoomPage />)
    await flushJoinDelay()

    expect(await screen.findByText('servidor caido')).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith('Join Error:', joinError)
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

  it('cierra el modal de depósito desde el botón onClose', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      window.dispatchEvent(new Event('open-recharge-modal'))
    })
    expect(screen.getByText('Deposito abierto')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Deposito abierto'))
    expect(screen.queryByText('Deposito abierto')).not.toBeInTheDocument()
  })

  it('cierra el modal de transferencia desde el botón onClose', async () => {
    render(<GameRoomPage />)
    await flushJoinDelay()
    emitState()

    act(() => {
      window.dispatchEvent(new Event('open-transfer-modal'))
    })
    expect(screen.getByText('Transferir 6000000')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Transferir 6000000'))
    expect(screen.queryByText('Transferir 6000000')).not.toBeInTheDocument()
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
    // → banda 500.000 centavos → $5.000 por jugador (texto repartido en varios nodos).
    expect(screen.getByTestId('waiting-room').textContent).toContain('$5.000')
    expect(screen.getByText(/por jugador/)).toBeInTheDocument()

    act(() => {
      messageHandlers.get('banda')?.({ winnerNickname: 'Ana', totalBanda: 5000, bandaPerPlayer: 5000 })
    })

    expect(screen.getByText(/Ana \+\$/)).toBeInTheDocument()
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
