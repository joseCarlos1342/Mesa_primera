import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'

import { Lobby } from '../Lobby'

const configuredTables = {
  common: [{ id: '1', name: 'Mesa #1', game_type: 'primera_28', max_players: 7, table_category: 'common' as const, lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 1 }],
  custom: [],
}

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

const mockCommunity = jest.fn()
jest.mock('@/components/player/community', () => ({
  CommunityPanel: () => null,
  usePlayerCommunity: () => mockCommunity(),
}))

const joinOrCreateMock = jest.fn()
const createMock = jest.fn()
const joinByIdMock = jest.fn()

jest.mock('@/lib/colyseus', () => ({
  client: {
    joinOrCreate: (...args: unknown[]) => joinOrCreateMock(...args),
    create: (...args: unknown[]) => createMock(...args),
    joinById: (...args: unknown[]) => joinByIdMock(...args),
  },
}))

const singleMock = jest.fn()
const eqMock = jest.fn()
const selectMock = jest.fn()
const unsubscribe = jest.fn()
const onAuthStateChange = jest.fn((_callback: (event: string, session: { user: { id: string } } | null) => void) => ({
  data: { subscription: { unsubscribe } },
}))
const authGetUserMock = jest.fn()
const authGetSessionMock = jest.fn()

function setAuthSession(userId = 'user-1', accessToken = 'access-token') {
  authGetSessionMock.mockResolvedValue({
    data: {
      session: {
        access_token: accessToken,
        user: { id: userId },
      },
    },
  })
}

function setAdminIdentity() {
  authGetUserMock.mockResolvedValue({ data: { user: { id: 'admin-1' } } })
  setAuthSession('admin-1', 'admin-access-token')
}

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(() => ({
    auth: { onAuthStateChange, getUser: authGetUserMock, getSession: authGetSessionMock },
    from: jest.fn(() => ({
      select: selectMock,
    })),
  })),
}))

jest.mock('@/components/game/DepositModal', () => ({
  DepositModal: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => (
    <div data-testid="deposit-modal">
      open:{String(isOpen)}
      {isOpen && <button type="button" onClick={onClose}>Cerrar depósito</button>}
    </div>
  ),
}))

jest.mock('@/components/game/CustomMesaModal', () => ({
  CustomMesaModal: ({ isOpen, onClose, onCreateMesa, creating }: { isOpen: boolean; onClose: () => void; onCreateMesa: (options: Record<string, unknown>) => void; creating: boolean }) => (
    <div data-testid="custom-mesa-modal">
      open:{String(isOpen)} creating:{String(creating)}
      {isOpen && (
        <>
          <button type="button" onClick={onClose}>Cerrar VIP</button>
          <button
            type="button"
            onClick={() => onCreateMesa({
              tableName: 'Mesa VIP Test',
              maxPlayers: 4,
              minEntry: 7000000,
              minPique: 900000,
              disabledChips: [1000, 2000],
              isCustom: true,
            })}
          >
            Crear VIP
          </button>
        </>
      )}
    </div>
  ),
}))

const push = jest.fn()
const leaveMock = jest.fn()
const onMessageMock = jest.fn()
const onLeaveMock = jest.fn()

function makeLobbyRoom() {
  return {
    roomId: 'lobby-room',
    leave: leaveMock,
    onMessage: onMessageMock,
    onLeave: onLeaveMock,
  }
}

describe('Lobby', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCommunity.mockReturnValue(null)
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    window.confirm = jest.fn(() => true)
    ;(useRouter as unknown as jest.Mock).mockReturnValue({ push })

    joinOrCreateMock.mockResolvedValue(makeLobbyRoom())
    createMock.mockResolvedValue({
      roomId: 'created-room',
      reconnectionToken: 'created-token',
      connection: { transport: { close: jest.fn() } },
    })
    joinByIdMock.mockResolvedValue({ send: jest.fn() })

    authGetUserMock.mockResolvedValue({ data: { user: { id: 'user-1', user_metadata: {} } } })
    setAuthSession()

    selectMock.mockReturnValue({ eq: eqMock })
    eqMock.mockReturnValue({ single: singleMock })
    singleMock
      .mockResolvedValueOnce({ data: { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: 'as-oros' } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  // Helper para disparar el handler de un mensaje del lobby desde fuera del render.
  const getHandler = (type: string) => onMessageMock.mock.calls.find(([t]) => t === type)?.[1]

  it.each(['éxito', 'fallo'])('tras salir descarta la conexión pendiente con %s y no reintenta', async mode => {
    jest.useFakeTimers()
    const connection = Promise.withResolvers<ReturnType<typeof makeLobbyRoom>>()
    joinOrCreateMock.mockReturnValueOnce(connection.promise)
    const page = render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    page.unmount()
    await act(async () => {
      if (mode === 'éxito') connection.resolve(makeLobbyRoom())
      else connection.reject(Error('Sin red'))
    })
    await act(async () => { jest.advanceTimersByTime(60_000) })
    expect(leaveMock).toHaveBeenCalledTimes(mode === 'éxito' ? 1 : 0)
    expect(onMessageMock).not.toHaveBeenCalled()
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
  })

  it('al salir cancela el reintento y rechaza actualizaciones de la conexión perdida', async () => {
    jest.useFakeTimers()
    const page = render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('65.000')
    const leave = onLeaveMock.mock.calls[0][0]
    act(() => leave(4001))
    act(() => {
      getHandler('rooms')([{ roomId: 'tardia', metadata: { tableName: 'Obsoleta' } }])
      getHandler('+')(['nueva', { roomId: 'nueva', metadata: { tableName: 'Antigua' } }])
      getHandler('-')('tardia')
      leave(4001)
    })
    expect(screen.queryByText('Antigua')).not.toBeInTheDocument()
    page.unmount()
    await act(async () => { jest.advanceTimersByTime(60_000) })
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
  })

  it.each(['perfil', 'billetera'])('no guarda datos de una lectura de %s completada tras salir', async step => {
    const pending = Promise.withResolvers<{ data: Record<string, unknown> }>()
    singleMock.mockReset()
    if (step === 'billetera') singleMock.mockResolvedValueOnce({ data: { id: 'user-1', username: 'Anterior' } })
    singleMock.mockReturnValueOnce(pending.promise)
    const page = render(<Lobby lobbyTables={configuredTables} />)
    const reads = step === 'perfil' ? 1 : 2
    await waitFor(() => expect(singleMock).toHaveBeenCalledTimes(reads))
    page.unmount()
    await act(async () => { pending.resolve({ data: { username: 'Anterior', currency: 'DEMO', balance_cents: 2000 } }) })
    expect(singleMock).toHaveBeenCalledTimes(reads)
    expect(localStorage.getItem('nickname')).toBeNull()
    expect(leaveMock).toHaveBeenCalledTimes(1)
  })

  it('si el perfil no está disponible bloquea la entrada sin leer el saldo', async () => {
    singleMock.mockReset().mockResolvedValueOnce({ data: null, error: { message: 'Sin permiso' } })
    render(<Lobby lobbyTables={configuredTables} />)
    expect(await screen.findByRole('button', { name: 'Reintentar consulta de saldo' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeDisabled()
    expect(singleMock).toHaveBeenCalledTimes(1)
  })

  it('requiere dos asientos libres para una invitación y guarda solo la mesa elegida', async () => {
    const remember = jest.fn()
    const setNotice = jest.fn()
    mockCommunity.mockReturnValue({ presence: { blocked: false }, target: { key: 'p' }, remember, setNotice })
    const custom = { ...configuredTables.common[0], name: 'Amigos', table_category: 'custom' as const }
    render(<Lobby lobbyTables={{ common: [], custom: [custom] }} />)
    await screen.findByText('65.000')
    const room = { roomId: 'azul', clients: 5, maxClients: 7, metadata: { tableName: 'Amigos', activePlayers: 5 } }
    act(() => getHandler('rooms')([{ ...room, metadata: { ...room.metadata, totalReservedSeats: 6 } }]))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('dos puestos libres'))
    expect(remember).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    act(() => getHandler('rooms')([room]))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(remember).toHaveBeenCalledTimes(1)
    expect(remember).toHaveBeenCalledWith('azul')
    expect(push).toHaveBeenCalledWith('/play/azul')
  })

  it('descarta la mesa de la cuenta anterior en lugar de redirigir', async () => {
    sessionStorage.setItem('reconnectionToken_ajena', 'token-ajeno')
    sessionStorage.setItem('seatOwner_ajena', 'user-2')
    sessionStorage.setItem('chips_ajena', '9000000')
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    expect(push).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_ajena')).toBeNull()
    expect(sessionStorage.getItem('chips_ajena')).toBeNull()
  })

  it('no presenta el saldo si el perfil recibido pertenece a otra cuenta', async () => {
    singleMock.mockReset().mockResolvedValueOnce({ data: { id: 'user-2', username: 'Otra' } })
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByRole('button', { name: /reintentar/i })
    expect(singleMock).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('nickname')).toBeNull()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('no mezcla la identidad nueva con el saldo anterior', async () => {
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    setAuthSession('user-2')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('Tu sesión expiró')
    expect(createMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  it.each(['desmontaje', 'cambio de cuenta'])('libera la reserva recibida después de %s', async event => {
    const pending = Promise.withResolvers<unknown>()
    createMock.mockReturnValueOnce(pending.promise)
    const page = render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
    if (event === 'desmontaje') page.unmount()
    else act(() => onAuthStateChange.mock.calls.at(-1)![0]('SIGNED_IN', { user: { id: 'user-2' } }))
    const leave = jest.fn()
    await act(async () => pending.resolve({ roomId: 'tarde', reconnectionToken: 'obsoleto', leave }))
    expect(leave).toHaveBeenCalledWith(true)
    expect(sessionStorage.getItem('reconnectionToken_tarde')).toBeNull()
    expect(push).not.toHaveBeenCalled()
  })

  it('ignora la validación de sesión que llega después de salir', async () => {
    const pending = Promise.withResolvers<unknown>()
    authGetUserMock.mockReturnValueOnce(pending.promise)
    const page = render(<Lobby lobbyTables={configuredTables} />)
    page.unmount()
    await act(async () => pending.resolve({ data: { user: { id: 'user-1' } } }))
    expect(singleMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it.each(['identidad', 'reserva'])('salir durante la consulta de %s no modifica el lobby siguiente', async stage => {
    const pending = Promise.withResolvers<unknown>()
    const page = render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    const request = stage === 'identidad' ? authGetSessionMock : createMock
    request.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    page.unmount()
    await act(async () => {
      if (stage === 'identidad') pending.resolve({ data: { session: { user: { id: 'user-1' }, access_token: 'válido' } } })
      else pending.reject(new Error('tarde'))
    })
    expect(createMock).toHaveBeenCalledTimes(stage === 'identidad' ? 0 : 1)
    expect(push).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('recuerda la invitación al crear una mesa sin capacidad configurada', async () => {
    const remember = jest.fn()
    const reconnection = { enabled: true }
    mockCommunity.mockReturnValue({ presence: { blocked: true }, target: { key: 'p' }, remember })
    createMock.mockResolvedValueOnce({
      roomId: 'nueva', reconnectionToken: 'test', reconnection, connection: { transport: { close: jest.fn() } },
    })
    render(<Lobby lobbyTables={{ common: [{ ...configuredTables.common[0], max_players: 0 }], custom: [] }} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(remember).toHaveBeenCalledWith('nueva'))
    expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({ maxPlayers: 7 }))
    expect(sessionStorage.getItem('reconnectionToken_nueva')).toBe('test')
    expect(reconnection.enabled).toBe(false)
    expect(push).toHaveBeenCalledWith('/play/nueva')
  })

  it('libera una suscripción incompleta al reintentar sin aceptar el cierre anterior', async () => {
    jest.useFakeTimers()
    const first = { ...makeLobbyRoom(), onMessage: jest.fn(() => { throw Error('Sala no disponible') }) }
    joinOrCreateMock.mockResolvedValueOnce(first)
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    const retry = await screen.findByRole('button', { name: /reintentar/i })
    await act(async () => { fireEvent.click(retry) })
    expect(leaveMock).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'online')
    act(() => getHandler('rooms')([{ roomId: 'sin-alias', clients: 1 }]))
    expect(screen.getByText('1/7')).toBeVisible()
    await act(async () => { jest.advanceTimersByTime(8000) })
    expect(joinOrCreateMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Fondos insuficientes', 'Fondos insuficientes'],
    [{ internal: 'detalle privado' }, 'No se pudo abrir la mesa. Inténtalo de nuevo.'],
  ] as const)('conserva el motivo de saldo y evita exponer un error desconocido %#', async (failure, expected) => {
    createMock.mockRejectedValueOnce(failure)
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    expect(await screen.findByText(expected)).toBeVisible()
    expect(push).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('reconnectionToken_created-room')).toBeNull()
  })

  it.each([-100, 1.5, Number.MAX_SAFE_INTEGER + 1])('no permite entrar con un importe inválido de %s centésimas', async amount => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('65.000')
    act(() => getHandler('rooms')([{
      roomId: 'monto-invalido', clients: 1, maxClients: 7,
      metadata: { tableName: 'Importe sin verificar', minEntry: amount },
    }]))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(push).not.toHaveBeenCalled()
    expect(createMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo verificar el importe de entrada')
  })

  it('descarta el cierre confirmado si la mesa desaparece con el diálogo abierto', async () => {
    singleMock.mockReset()
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin' } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
    setAdminIdentity()
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('65.000')
    act(() => getHandler('rooms')([{ roomId: 'fin', clients: 1, metadata: { tableName: 'Última' } }]))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar Última' }))
    act(() => getHandler('-')('fin'))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, cerrar' }))
    expect(joinByIdMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('detecta sesión activa y redirige a /play/:roomId con pantalla "Volviendo a tu mesa"', async () => {
    sessionStorage.setItem('seatOwner_room-77', 'user-1')
    sessionStorage.setItem('reconnectionToken_room-77', 'token-77')
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/play/room-77')
      expect(screen.getByText(/volviendo a tu mesa/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }))
    expect(sessionStorage.getItem('reconnectionToken_room-77')).toBeNull()
    // Al cancelar, vuelve a mostrarse el encabezado de mesas.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Reportar bug' })).not.toBeInTheDocument()
  })

  it('renderiza encabezado, saldo y placeholders de mesas comunes cuando no hay rooms activas', async () => {
    render(
      <Lobby
        lobbyTables={{
          common: [
            { id: '1', name: 'Mesa #1', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 1 },
            { id: '2', name: 'Mesa #2', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 2, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 2 },
          ],
          custom: [],
        }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument()
      expect(screen.getByText(/elige una mesa libre/i)).toBeInTheDocument()
      expect(screen.getByText('65.000')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Abrir mesa' })).toHaveLength(2)
    })
  })

  it('muestra el estado del servidor en línea con contadores reales', async () => {
    render(
      <Lobby
        lobbyTables={{
          common: [
            { id: '1', name: 'Mesa #1', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 1 },
          ],
          custom: [],
        }}
      />,
    )

    await waitFor(() => {
      const bar = screen.getByTestId('server-status')
      expect(bar).toHaveAttribute('data-status', 'online')
    })
    expect(screen.getByText(/mesas en línea/i)).toBeInTheDocument()
  })

  it('abre y cierra la recarga desde el saldo del jugador', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: /cargar saldo/i }))

    expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:true')

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar depósito' }))

    expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:false')
  })

  it('ofrece enlace a repeticiones', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await screen.findByText('65.000')
    expect(screen.getByRole('link', { name: /repeticiones/i })).toHaveAttribute('href', '/replays')
  })

  it('permite reintentar la configuración sin inventar mesas ni ocultar salas reales', async () => {
    const refresh = jest.fn()
    ;(useRouter as jest.Mock).mockReturnValue({ push, refresh })
    render(<Lobby />)
    await screen.findByText('65.000')
    expect(screen.queryByRole('button', { name: 'Abrir mesa' })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar carga de mesas' }))
    expect(refresh).toHaveBeenCalledTimes(1)
    act(() => getHandler('rooms')([{ roomId: 'r1', clients: 1, metadata: { tableName: 'Mesa activa' } }]))
    expect(screen.getByText('Mesa activa')).toBeInTheDocument()
  })

  it('muestra vacío solo cuando no hay configuración ni salas en línea', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('65.000')
    act(() => getHandler('rooms')([]))
    expect(screen.getByText('No hay mesas disponibles por ahora.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Abrir mesa' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('pasa a offline y reintenta la conexión si falla entrar al lobby', async () => {
    jest.useFakeTimers()
    joinOrCreateMock.mockRejectedValueOnce(new Error('server offline'))

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith('Lobby Connection Error:', expect.any(Error))
    })
    await waitFor(() => {
      expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'offline')
    })

    // El segundo intento sí conecta tras el temporizador de 8s.
    await act(async () => {
      jest.advanceTimersByTime(8000)
    })
    await waitFor(() => {
      expect(joinOrCreateMock).toHaveBeenCalledTimes(2)
    })
    jest.useRealTimers()
  })

  it('reintenta manualmente con el botón Reintentar cuando está offline', async () => {
    jest.useFakeTimers()
    joinOrCreateMock.mockRejectedValueOnce(new Error('server offline'))

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => {
      expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'offline')
    })

    joinOrCreateMock.mockResolvedValueOnce(makeLobbyRoom())
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    })

    await waitFor(() => {
      expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'online')
    })
    jest.useRealTimers()
  })

  it('pasa a offline con reintento cuando el lobby expulsa al cliente', async () => {
    jest.useFakeTimers()
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onLeaveMock).toHaveBeenCalled())
    const leaveHandler = onLeaveMock.mock.calls[0][0]

    act(() => {
      leaveHandler(1006)
    })

    await waitFor(() => {
      expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'offline')
    })

    await act(async () => {
      jest.advanceTimersByTime(8000)
    })
    await waitFor(() => expect(joinOrCreateMock).toHaveBeenCalledTimes(2))
    jest.useRealTimers()
  })

  it('no reintenta si el cierre del lobby fue normal (código 1000)', async () => {
    jest.useFakeTimers()
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onLeaveMock).toHaveBeenCalled())
    const leaveHandler = onLeaveMock.mock.calls[0][0]

    act(() => {
      leaveHandler(1000)
    })

    await act(async () => {
      jest.advanceTimersByTime(8000)
    })
    // Sigue en línea y no hubo reconexión.
    expect(screen.getByTestId('server-status')).toHaveAttribute('data-status', 'online')
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
    jest.useRealTimers()
  })

  it('libera la sala lobby al desmontar', async () => {
    const { unmount } = render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    unmount()

    expect(leaveMock).toHaveBeenCalledTimes(1)
  })

  it('mantiene el lobby funcional cuando no hay usuario autenticado', async () => {
    authGetUserMock.mockResolvedValueOnce({ data: { user: null } })

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument()
    expect(screen.queryByText('65.000')).not.toBeInTheDocument()
  })

  it('sin wallet no muestra cero ni permite abrir mesa y permite reintentar sin reconectar', async () => {
    singleMock.mockReset()
    const profile = { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: null }
    singleMock
      .mockResolvedValueOnce({ data: profile })
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: profile })
      .mockResolvedValueOnce({ data: { balance_cents: 0 } })

    render(<Lobby lobbyTables={configuredTables} />)
    const retry = await screen.findByRole('button', { name: 'Reintentar consulta de saldo' })
    expect(screen.queryByText(/tu saldo/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeDisabled()
    expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:false')
    fireEvent.click(retry)
    await waitFor(() => expect(screen.getByText(/tu saldo/i)).toHaveTextContent('0'))
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeEnabled()
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
  })

  it('si falla la red no sugiere recargar ni muestra saldo cero', async () => {
    singleMock.mockReset().mockResolvedValueOnce({ data: { id: 'user-1', role: 'player' } })
      .mockRejectedValueOnce(new Error('offline'))
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByRole('button', { name: 'Reintentar consulta de saldo' })
    expect(screen.queryByText(/tu saldo|cargar saldo/i)).not.toBeInTheDocument()
    expect(createMock).not.toHaveBeenCalled()
  })

  it('usa avatar de metadata cuando el perfil no trae avatar_url', async () => {
    singleMock.mockReset()
    authGetUserMock.mockResolvedValueOnce({ data: { user: { id: 'user-1', user_metadata: { avatar_url: 'metadata-avatar' } } } })
    singleMock
      .mockResolvedValueOnce({ data: { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => {
      expect(localStorage.getItem('avatarUrl')).toBe('metadata-avatar')
    })
  })

  it('actualiza rooms desde mensajes del lobby y permite entrar a una mesa activa', async () => {
    sessionStorage.setItem('returnOnly_live-room-1', 'released')
    sessionStorage.setItem('returnOnly_otra', 'released')
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([
        {
          roomId: 'live-room-1',
          clients: 3,
          maxClients: 7,
          metadata: { tableName: 'Mesa #1', activePlayers: 3, totalReservedSeats: 3 },
        },
      ])
    })

    expect(screen.getByText('Mesa #1')).toBeInTheDocument()
    expect(sessionStorage.getItem('returnOnly_live-room-1')).toBe('released')
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(push).toHaveBeenCalledWith('/play/live-room-1')
    expect(sessionStorage.getItem('returnOnly_live-room-1')).toBeNull()
    expect(sessionStorage.getItem('returnOnly_otra')).toBe('released')
  })

  it('usa clients y maxClients por defecto para una sala activa incompleta', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([{ roomId: 'partial-room', clients: 2, metadata: { tableName: 'Mesa #1' } }])
    })

    expect(screen.getByText('2/7')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled()
  })

  it('actualiza y elimina rooms con mensajes incrementales del lobby', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('+', expect.any(Function)))
    const plusHandler = getHandler('+')
    const minusHandler = getHandler('-')

    act(() => {
      plusHandler(['room-1', {
        roomId: 'room-1',
        clients: 1,
        maxClients: 7,
        metadata: { tableName: 'Mesa Extra', totalReservedSeats: 1 },
      }])
    })
    expect(screen.getByText('Mesa Extra')).toBeInTheDocument()

    act(() => {
      plusHandler(['room-1', {
        roomId: 'room-1',
        clients: 2,
        maxClients: 7,
        metadata: { tableName: 'Mesa Extra', totalReservedSeats: 2, activePlayers: 2 },
      }])
    })
    expect(screen.getByText('2/7')).toBeInTheDocument()

    act(() => {
      minusHandler('room-1')
    })
    expect(screen.queryByText('Mesa Extra')).not.toBeInTheDocument()
  })

  it('deshabilita entrada cuando la mesa activa está llena', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([{ roomId: 'full-room', clients: 7, maxClients: 7, metadata: { tableName: 'Mesa #1', totalReservedSeats: 7 } }])
    })

    expect(screen.getByRole('button', { name: 'Mesa llena' })).toBeDisabled()
  })

  it('no ofrece plazas extra cuando dos jugadores conservan sus asientos durante la reconexión', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    act(() => getHandler('rooms')([{
      roomId: 'gracia', clients: 7, maxClients: 9,
      metadata: { tableName: 'Mesa #1', maxPlayers: 7, totalReservedSeats: 7, activePlayers: 5 },
    }]))
    expect(screen.getByText('5/7')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mesa llena' })).toBeDisabled()
  })

  it('crea una mesa placeholder con config de DB y guarda token de reconexión', async () => {
    render(
      <Lobby
        lobbyTables={{
          common: [
            { id: '1', name: 'Mesa Premium', game_type: 'primera_28', max_players: 5, table_category: 'common', lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 700000, disabled_chips: [1000], sort_order: 1 },
          ],
          custom: [],
        }}
      />,
    )

    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({
        tableName: 'Mesa Premium',
        maxPlayers: 5,
        minEntry: 5000000,
        minPique: 700000,
        disabledChips: [1000],
        isCustom: false,
        chips: 6500000,
        userId: 'user-1',
        accessToken: 'access-token',
      }))
      expect(sessionStorage.getItem('reconnectionToken_created-room')).toBe('created-token')
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('no crea mesa si la sesión Supabase ya no está disponible', async () => {
    // Perfil con saldo suficiente, pero la sesión de matchmaking expiró.
    authGetSessionMock.mockResolvedValue({ data: { session: null } })

    render(<Lobby lobbyTables={configuredTables} />)

    await screen.findByText('65.000')
    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir mesa' })[0])

    await waitFor(() => {
      expect(createMock).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(/sesión expiró/i)
    })
  })

  it('trata como sesión expirada si getSession lanza una excepción', async () => {
    authGetSessionMock.mockRejectedValue(new Error('network down'))

    render(<Lobby lobbyTables={configuredTables} />)

    await screen.findByText('65.000')
    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir mesa' })[0])

    await waitFor(() => {
      expect(createMock).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toHaveTextContent(/sesión expiró/i)
    })
  })

  it('evita crear dos veces una mesa placeholder con doble click', async () => {
    let resolveCreate: ((value: { roomId: string; reconnectionToken: string }) => void) | undefined
    createMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveCreate = resolve
    }))
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    const openButton = screen.getAllByRole('button', { name: 'Abrir mesa' })[0]

    act(() => {
      fireEvent.click(openButton)
      fireEvent.click(openButton)
    })

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
    resolveCreate?.({ roomId: 'created-room', reconnectionToken: 'created-token' })
    await waitFor(() => expect(push).toHaveBeenCalledWith('/play/created-room'))
  })

  it('crea mesa normal desde botón admin y genera nickname/device si faltan', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: null, avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 8000000 } })
    setAdminIdentity()
    jest.spyOn(Math, 'random').mockReturnValue(0.123456)

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('80.000')

    fireEvent.click(screen.getByRole('button', { name: 'Nueva mesa normal' }))

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({
        tableName: 'Mesa #1',
        maxPlayers: 7,
        nickname: expect.stringMatching(/^Jugador /),
        deviceId: expect.stringMatching(/^dev_/),
        avatarUrl: 'as-oros',
        chips: 8000000,
        userId: 'admin-1',
        accessToken: 'admin-access-token',
      }))
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('evita crear dos mesas normales con doble click', async () => {
    let resolveCreate: ((value: { roomId: string; reconnectionToken: string }) => void) | undefined
    createMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveCreate = resolve
    }))
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 8000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('80.000')
    const createButton = screen.getByRole('button', { name: 'Nueva mesa normal' })

    act(() => {
      fireEvent.click(createButton)
      fireEvent.click(createButton)
    })

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
    resolveCreate?.({ roomId: 'created-room', reconnectionToken: 'created-token' })
    await waitFor(() => expect(push).toHaveBeenCalledWith('/play/created-room'))
  })

  it('tolera conexión creada sin transport.close al abrir mesa normal', async () => {
    const connectionClose = jest.fn()
    createMock.mockResolvedValueOnce({
      roomId: 'created-room',
      reconnectionToken: 'created-token',
      connection: { close: connectionClose },
    })
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 8000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('80.000')

    fireEvent.click(screen.getByRole('button', { name: 'Nueva mesa normal' }))

    await waitFor(() => {
      expect(connectionClose).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('muestra error si falla crear mesa normal admin', async () => {
    createMock.mockRejectedValueOnce(new Error('create failed'))
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 8000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('80.000')

    fireEvent.click(screen.getByRole('button', { name: 'Nueva mesa normal' }))

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith('Room Creation Error:', expect.any(Error))
      expect(screen.getByRole('alert')).toHaveTextContent(/error al crear la mesa/i)
    })
  })

  it('muestra AuthAlert y abre depósito cuando admin intenta crear mesa normal sin saldo', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 1000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('10.000')

    fireEvent.click(screen.getByRole('button', { name: 'Nueva mesa normal' }))

    await waitFor(() => {
      expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:true')
      expect(screen.getByRole('alert')).toHaveTextContent(/necesitas al menos .* de saldo para entrar a una mesa nueva/i)
      expect(createMock).not.toHaveBeenCalled()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar depósito' }))
    expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:false')
  })

  it('crea mesa personalizada desde modal VIP admin', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: 'avatar-admin' } })
      .mockResolvedValueOnce({ data: { balance_cents: 9000000 } })
    setAdminIdentity()
    localStorage.setItem('deviceId', 'device-admin')

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('90.000')

    fireEvent.click(screen.getByRole('button', { name: 'Mesa personalizada' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar VIP' }))
    expect(screen.getByTestId('custom-mesa-modal')).toHaveTextContent('open:false')

    fireEvent.click(screen.getByRole('button', { name: 'Mesa personalizada' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crear VIP' }))

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({
        tableName: 'Mesa VIP Test',
        maxPlayers: 4,
        minEntry: 7000000,
        minPique: 900000,
        disabledChips: [1000, 2000],
        isCustom: true,
        nickname: 'Admin',
        deviceId: 'device-admin',
        avatarUrl: 'avatar-admin',
        accessToken: 'admin-access-token',
      }))
      expect(screen.getByTestId('custom-mesa-modal')).toHaveTextContent('open:false')
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('tolera conexión creada sin transport.close al crear mesa VIP', async () => {
    const connectionClose = jest.fn()
    createMock.mockResolvedValueOnce({
      roomId: 'created-room',
      reconnectionToken: 'created-token',
      connection: { close: connectionClose },
    })
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: 'avatar-admin' } })
      .mockResolvedValueOnce({ data: { balance_cents: 9000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('90.000')

    fireEvent.click(screen.getByRole('button', { name: 'Mesa personalizada' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crear VIP' }))

    await waitFor(() => {
      expect(connectionClose).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('renderiza placeholder custom desde tablas admin y lo crea con reglas DB', async () => {
    render(
      <Lobby
        lobbyTables={{
          common: [],
          custom: [
            { id: 'vip-1', name: 'Mesa Privada', game_type: 'primera_28', max_players: 4, table_category: 'custom', lobby_slot: null, min_entry_cents: 6000000, min_pique_cents: 900000, disabled_chips: [1000, 2000, 5000], sort_order: 1 },
          ],
        }}
      />,
    )

    await screen.findByText('65.000')
    expect(screen.getByText('Mesa Privada')).toBeInTheDocument()
    expect(screen.getByText(/mesa personalizada · 3 fichas habilitadas/i)).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir mesa' }).at(-1)!)

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({
        tableName: 'Mesa Privada',
        maxPlayers: 4,
        minEntry: 6000000,
        minPique: 900000,
        disabledChips: [1000, 2000, 5000],
        isCustom: true,
        accessToken: 'access-token',
      }))
    })
  })

  it('muestra error si falla crear mesa placeholder', async () => {
    createMock.mockRejectedValueOnce(new Error('fixed create failed'))

    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')

    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir mesa' })[0])

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith('Room Creation Error:', expect.any(Error))
      expect(screen.getByRole('alert')).toHaveTextContent(/no se pudo abrir la mesa/i)
    })
    expect(screen.getAllByRole('button', { name: 'Abrir mesa' })[0]).not.toBeDisabled()
  })

  it('ignora errores al cerrar conexión alternativa en mesa placeholder creada', async () => {
    createMock.mockResolvedValueOnce({
      roomId: 'created-room',
      reconnectionToken: 'created-token',
      connection: { close: jest.fn(() => { throw new Error('close failed') }) },
    })

    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')

    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir mesa' })[0])

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/play/created-room')
    })
  })

  it('muestra el mensaje del servidor cuando el matchmaking deniega el acceso', async () => {
    createMock.mockRejectedValueOnce(new Error('Acceso denegado: tienes una sanción activa'))
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 9000000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('90.000')
    fireEvent.click(screen.getByRole('button', { name: 'Mesa personalizada' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crear VIP' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/acceso denegado: tienes una sanción activa/i)
    })
  })

  it('bloquea apertura de placeholder y abre depósito si el saldo no alcanza', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 1000000 } })

    render(
      <Lobby
        lobbyTables={{
          common: [
            { id: '1', name: 'Mesa Cara', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 1 },
          ],
          custom: [],
        }}
      />,
    )

    await screen.findByText('10.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/necesitas al menos .* de saldo para entrar a mesa cara/i)
      expect(screen.getByTestId('deposit-modal')).toHaveTextContent('open:true')
      expect(createMock).not.toHaveBeenCalled()
    })
  })

  it('permite al admin cerrar una mesa activa confirmada', async () => {
    const deleteRoom = { send: jest.fn() }
    joinByIdMock.mockResolvedValue(deleteRoom)
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([
        {
          roomId: 'admin-room-1',
          clients: 1,
          maxClients: 7,
          metadata: { tableName: 'Mesa #1', totalReservedSeats: 1 },
        },
      ])
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar Mesa #1' }))

    // Se abre el diálogo de confirmación propio (no window.confirm).
    expect(screen.getByText('¿Cerrar Mesa #1?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sí, cerrar' }))

    await waitFor(() => {
      expect(joinByIdMock).toHaveBeenCalledWith('admin-room-1')
      expect(deleteRoom.send).toHaveBeenCalledWith('delete-room', { adminToken: 'admin-1' })
    })
  })

  it('no elimina mesa si el admin cancela confirmación', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([{ roomId: 'admin-room-2', clients: 1, maxClients: 7, metadata: { tableName: 'Mesa #1', totalReservedSeats: 1 } }])
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar Mesa #1' }))
    expect(screen.getByText('¿Cerrar Mesa #1?')).toBeInTheDocument()

    const cancelButtons = screen.getAllByRole('button', { name: 'Cancelar' })
    const footerCancel = cancelButtons.find((b) => b.getAttribute('aria-label') === null) ?? cancelButtons[0]
    fireEvent.click(footerCancel)

    expect(joinByIdMock).not.toHaveBeenCalled()
  })

  it('avisa al admin si no puede eliminar mesa', async () => {
    joinByIdMock.mockRejectedValueOnce(new Error('not found'))
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([{ roomId: 'admin-room-3', clients: 1, maxClients: 7, metadata: { tableName: 'Mesa #1', totalReservedSeats: 1 } }])
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar Mesa #1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, cerrar' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/no se pudo cerrar la mesa/i)
    })
  })

  it('bloquea antes de crear sala si el navegador es in-app (UX-03)', async () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) Instagram 320.0')
    render(<Lobby lobbyTables={configuredTables} />)
    await waitFor(() => expect(screen.getByText('65.000')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /abrir mesa/i }))

    expect(createMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/estás dentro de otra app/i)
  })

  it('bloquea antes de entrar a sala activa si falta contexto seguro HTTPS (UX-03)', async () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
    sessionStorage.setItem('returnOnly_active-room-1', 'released')
    render(<Lobby lobbyTables={configuredTables} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([{ roomId: 'active-room-1', clients: 2, maxClients: 7, metadata: { tableName: 'Mesa #1', totalReservedSeats: 2 } }])
    })
    await waitFor(() => expect(screen.getByText('65.000')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /entrar/i }))

    expect(createMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('returnOnly_active-room-1')).toBe('released')
    expect(screen.getByRole('alert')).toHaveTextContent(/https:\/\//i)
  })

  it('bloquea creación administrativa de mesa nueva si el navegador no cumple requisitos indispensables', async () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { balance_cents: 6500000 } })
    setAdminIdentity()

    render(<Lobby lobbyTables={configuredTables} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /nueva mesa/i })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))

    expect(createMock).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/https:\/\//i)
  })
})
