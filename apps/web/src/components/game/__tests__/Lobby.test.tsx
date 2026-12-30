import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'

import { Lobby } from '../Lobby'

const mockWatch = jest.fn()
jest.mock('@/components/wallet/wallet-updates', () => ({
  useLobbyBalance: (...args: unknown[]) => mockWatch(...args),
}))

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

jest.mock('@/app/actions/support', () => ({ createSupportIssue: jest.fn() }))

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
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 6500000 } })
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

  it('actualiza la ficha de entrada al recibir un envío sin reabrir el vestíbulo', async () => {
    render(<Lobby lobbyTables={configuredTables} />)
    expect(await screen.findByText('65.000')).toBeVisible()
    const [id, update] = mockWatch.mock.calls.at(-1)!
    expect(id).toBe('user-1')
    act(() => update(8_100_000))
    expect(screen.getByText('81.000')).toBeVisible()
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
    act(() => onAuthStateChange.mock.calls.at(-1)![0]('SIGNED_OUT', null))
    act(() => update(10_000_000))
    expect(screen.queryByText('100.000')).toBeNull()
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

  it('cancelar una reconexión retira ambos marcadores pero conserva las preferencias', async () => {
    sessionStorage.setItem('seatOwner_r', 'user-1')
    sessionStorage.setItem('reconnectionToken_r', 'pendiente')
    sessionStorage.setItem('reconnectUntil_r', '30000')
    sessionStorage.setItem('preferencia', 'intacta')
    render(<Lobby lobbyTables={configuredTables} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }))
    await screen.findByText('65.000')
    expect(sessionStorage.getItem('reconnectionToken_r')).toBeNull()
    expect(sessionStorage.getItem('reconnectUntil_r')).toBeNull()
    expect(sessionStorage.getItem('preferencia')).toBe('intacta')
    expect(joinOrCreateMock).toHaveBeenCalledTimes(1)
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
    fireEvent.click(screen.getByRole('button', { name: 'Contar un problema' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Lobby')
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

  it('enlaza a la recarga demo y muestra el saldo en fichas', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await screen.findByText('65.000')
    expect(screen.getByText(/tu saldo/i)).toHaveTextContent('65.000 fichas')
    expect(screen.getByRole('link', { name: 'Recargar fichas' })).toHaveAttribute('href', '/wallet/recharge')
    expect(screen.queryByTestId('deposit-modal')).not.toBeInTheDocument()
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
      expect(console.error).not.toHaveBeenCalled()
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

  it('excluye el saldo de billeteras anteriores a la demo', async () => {
    singleMock.mockReset().mockResolvedValueOnce({ data: { id: 'user-1', role: 'player' } })
      .mockResolvedValueOnce({ data: { currency: 'COP', balance_cents: 9_000_000 } })
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByRole('button', { name: 'Reintentar consulta de saldo' })
    expect(screen.queryByText(/tu saldo/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeDisabled()
    expect(screen.queryByRole('link', { name: 'Recargar fichas' })).not.toBeInTheDocument()
  })

  it('sin wallet no muestra cero ni permite abrir mesa y permite reintentar sin reconectar', async () => {
    singleMock.mockReset()
    const profile = { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: null }
    singleMock
      .mockResolvedValueOnce({ data: profile })
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: profile })
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 0 } })

    render(<Lobby lobbyTables={configuredTables} />)
    const retry = await screen.findByRole('button', { name: 'Reintentar consulta de saldo' })
    expect(screen.queryByText(/tu saldo/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeDisabled()
    expect(screen.queryByTestId('deposit-modal')).not.toBeInTheDocument()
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
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 6500000 } })

    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => {
      expect(localStorage.getItem('avatarUrl')).toBe('metadata-avatar')
    })
  })

  it('actualiza rooms desde mensajes del lobby y permite entrar a una mesa activa', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)

    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')

    act(() => {
      roomsHandler([
        {
          roomId: 'live-room-1',
          clients: 3,
          maxClients: 7,
          metadata: { tableName: 'Mesa #1', activePlayers: 3, totalReservedSeats: 3, minEntry: 3_000_000 },
        },
      ])
    })

    expect(screen.getByText('Mesa #1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(push).toHaveBeenCalledWith('/play/live-room-1')
    expect(sessionStorage.getItem('minEntry_live-room-1')).toBe('3000000')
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

  it.each([4, 6])('permite recuperar una plaza en gracia sin exigir otra entrada con aforo %i', async capacity => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')
    act(() => roomsHandler([{
      roomId: 'reserved', clients: 3, maxClients: capacity + 1,
      metadata: { tableName: 'Mesa #1', maxPlayers: capacity, totalReservedSeats: 4, activePlayers: 3, minEntry: 9_000_000 },
    }]))
    fireEvent.click(screen.getByRole('button', { name: 'Recuperar mi plaza' }))
    expect(push).toHaveBeenCalledWith('/play/reserved')
    expect(sessionStorage.getItem('returnOnly_reserved')).toBe('1')
  })

  it('permite entradas nuevas con saldo suficiente aunque exista otra reserva en gracia', async () => {
    render(<Lobby lobbyTables={{ common: [], custom: [] }} />)
    await waitFor(() => expect(onMessageMock).toHaveBeenCalledWith('rooms', expect.any(Function)))
    const roomsHandler = getHandler('rooms')
    act(() => roomsHandler([{
      roomId: 'available', clients: 3, maxClients: 7,
      metadata: { tableName: 'Mesa #1', maxPlayers: 6, totalReservedSeats: 4, activePlayers: 3, minEntry: 5_000_000 },
    }]))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(push).toHaveBeenCalledWith('/play/available')
    expect(sessionStorage.getItem('returnOnly_available')).toBeNull()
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

  it('crea una mesa del catálogo y genera nickname/device si faltan', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'user-1', role: 'player', username: null, avatar_url: null } })
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 8000000 } })
    setAuthSession('user-1', 'access-token')
    jest.spyOn(Math, 'random').mockReturnValue(0.123456)

    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('80.000')

    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledWith('mesa', expect.objectContaining({
        tableName: 'Mesa #1',
        maxPlayers: 7,
        nickname: expect.stringMatching(/^Jugador /),
        deviceId: expect.stringMatching(/^dev_/),
        avatarUrl: 'as-oros',
        chips: 8000000,
        userId: 'user-1',
        accessToken: 'access-token',
      }))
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
      expect(console.error).not.toHaveBeenCalled()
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

  it.each<[unknown, RegExp]>([
    [new Error('No se pudo verificar el saldo de la cuenta'), /confirmar tu saldo/i],
    ['Sala bloqueada para revisión financiera manual', /mesa está en revisión/i],
    [{ code: 500 }, /no se pudo abrir la mesa/i],
  ])('clasifica el fallo de entrada sin mostrar detalles internos · %s', async (reason, expected) => {
    createMock.mockRejectedValueOnce(reason)
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(expected))
    expect(console.error).not.toHaveBeenCalled()
  })

  it('muestra el mensaje del servidor cuando el matchmaking deniega el acceso', async () => {
    createMock.mockRejectedValueOnce(new Error('Acceso denegado: tienes una sanción activa'))
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/acceso denegado.*soporte/i))
  })

  it('bloquea apertura de placeholder sin abrir depósitos si el saldo no alcanza', async () => {
    singleMock.mockReset()
    singleMock
      .mockResolvedValueOnce({ data: { id: 'user-1', role: 'player', username: 'Chepe', avatar_url: null } })
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 1000000 } })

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
      expect(screen.getByRole('alert')).toHaveTextContent(/necesitas al menos .* fichas para entrar a mesa cara/i)
      expect(screen.queryByTestId('deposit-modal')).not.toBeInTheDocument()
      expect(createMock).not.toHaveBeenCalled()
    })
    const update = mockWatch.mock.calls.at(-1)![1]
    act(() => update(4_900_000))
    expect(screen.getByRole('alert')).toHaveTextContent(/necesitas al menos/i)
    act(() => update(5_000_000))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(createMock).not.toHaveBeenCalled()
  })

  it.each([
    'Capacidad completa. Ya hay cinco mesas abiertas. Únete a una mesa disponible.',
    'Esta mesa ya está abierta. Actualiza el lobby.',
    'Mesa no disponible. Actualiza el lobby.',
  ])('muestra el rechazo de catálogo en el lobby · %s', async message => {
    createMock.mockRejectedValueOnce(new Error(message))
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message))
    expect(push).not.toHaveBeenCalled()
  })

  it('no ofrece al administrador crear, cerrar o jugar mesas desde el lobby del jugador', async () => {
    setAdminIdentity()
    singleMock.mockReset()
      .mockResolvedValueOnce({ data: { id: 'admin-1', role: 'admin', username: 'Admin', avatar_url: null } })
      .mockResolvedValueOnce({ data: { currency: 'DEMO', balance_cents: 6500000 } })
    render(<Lobby lobbyTables={configuredTables} />)
    await screen.findByText('65.000')
    expect(screen.queryByRole('button', { name: /nueva mesa|mesa personalizada/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir mesa' })).toBeDisabled()
    act(() => getHandler('rooms')([{ roomId: 'live', clients: 2, maxClients: 7, metadata: { tableName: 'Mesa #1' } }]))
    expect(screen.queryByRole('button', { name: /cerrar mesa/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /entrar/i })).toBeDisabled()
    expect(createMock).not.toHaveBeenCalled()
    expect(joinByIdMock).not.toHaveBeenCalled()
  })

  it('pide girar antes de reservar y permite abrir desde Safari sin instalar la app', async () => {
    const matchMedia = window.matchMedia
    let portrait = true
    window.matchMedia = jest.fn((query: string) => ({
      matches: query.includes('portrait') && portrait,
    })) as unknown as typeof window.matchMedia
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1')
    try {
      render(<Lobby lobbyTables={configuredTables} />)
      await screen.findByText('65.000')
      fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
      expect(screen.getByRole('dialog')).toHaveTextContent(/rotación automática/i)
      expect(createMock).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      portrait = false
      fireEvent.click(screen.getByRole('button', { name: 'Entendido' }))
      fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
      await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1))
      expect(push).toHaveBeenCalledWith('/play/created-room')
    } finally {
      window.matchMedia = matchMedia
    }
  })

  it('vuelve a comprobar la orientación tras identificar al jugador y antes de reservar', async () => {
    const matchMedia = window.matchMedia
    let portrait = false
    window.matchMedia = jest.fn((query: string) => ({
      matches: query.includes('portrait') && portrait,
    })) as unknown as typeof window.matchMedia
    try {
      render(<Lobby lobbyTables={configuredTables} />)
      await screen.findByText('65.000')
      fireEvent.click(screen.getByRole('button', { name: 'Abrir mesa' }))
      portrait = true
      expect(await screen.findByRole('dialog')).toHaveTextContent(/rotación automática/i)
      fireEvent.click(screen.getByTestId('sheet-backdrop'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(createMock).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    } finally {
      window.matchMedia = matchMedia
    }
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
    expect(screen.getByRole('alert')).toHaveTextContent(/https:\/\//i)
  })
})
