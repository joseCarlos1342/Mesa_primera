import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { CommunityProvider, CommunityPanel, CommunityHeader, usePlayerCommunity } from '../community'
import { WaitingInvites } from '@/components/game/waiting-invites'
import { recentChat, useCommunity } from '@/hooks/use-community'

const mockEvents = new Map<string, (payload?: unknown) => void>()
const mockEmit = jest.fn()
const mockAck = jest.fn()
const mockTimeout = jest.fn(() => ({ emitWithAck: mockAck }))
const mockUnsubscribe = jest.fn()
const mockDisconnect = jest.fn()
let mockSession: (event: string, value: unknown) => void
const mockPush = jest.fn()
const mockBlocked = jest.fn(() => [] as { hint: string }[])
jest.mock('@/lib/browser-requirements', () => ({ getBlockingBrowserRequirements: () => mockBlocked() }))
beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  mockEvents.clear()
})
jest.mock('socket.io-client', () => ({
  io: () => ({
    connected: true, timeout: mockTimeout, emit: mockEmit, disconnect: mockDisconnect, removeAllListeners: jest.fn(),
    on: (name: string, callback: () => void) => mockEvents.set(name, callback),
  }),
}))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => '/lobby' }))
jest.mock('@/utils/supabase/client', () => ({
  createClient: () => ({ auth: { onAuthStateChange: (fn: (event: string, value: unknown) => void) => {
    mockSession = fn
    fn('SIGNED_IN', { user: { id: 'me' }, access_token: 'test' })
    return { data: { subscription: { unsubscribe: mockUnsubscribe } } }
  } } }),
}))

const snapshot = { online: 5, seated: 2, searching: false, blocked: false,
  available: [{ key: 'p', name: 'Tina', avatar: null }] }

it('solo entrega el directorio de la conexión que recibió la respuesta', async () => {
  const page = { players: [{ id: 'id', name: 'Ana', avatar: null, online: true }], more: false }
  const filter = { query: 'Ana', page: 1 }
  const { result } = renderHook(() => useCommunity('me', false))
  mockAck.mockResolvedValueOnce(page)
  await expect(result.current.directory(filter)).resolves.toEqual(page)
  expect(mockTimeout).toHaveBeenCalledWith(8000)
  expect(mockAck).toHaveBeenCalledWith('directory', filter)
  mockAck.mockRejectedValueOnce(Error('Sin confirmación'))
  await expect(result.current.directory(filter)).resolves.toBeNull()
  const pending = Promise.withResolvers<typeof page>()
  mockAck.mockReturnValueOnce(pending.promise)
  const old = result.current.directory(filter)
  act(() => mockSession('TOKEN_REFRESHED', { user: { id: 'me' }, access_token: 'renovado' }))
  pending.resolve(page)
  await expect(old).resolves.toBeNull()
  act(() => mockSession('SIGNED_OUT', null))
  await expect(result.current.directory(filter)).resolves.toBeNull()
  expect(mockAck).toHaveBeenCalledTimes(3)
})

it('sin titular avisa que no hay conexión y no transmite al servidor', () => {
  const { result } = renderHook(() => useCommunity('', false))
  expect(result.current.offline).toBe(true)
  result.current.send('say', 'Hola')
  expect(mockEmit).not.toHaveBeenCalled()
  expect(mockEvents.size).toBe(0)
})

it('no entrega mensajes, voz ni navegación sin presencia confirmada del jugador', () => {
  const { result } = renderHook(() => useCommunity('me', false, mockPush))
  const grant = { token: 'temporal', url: 'wss://local.test' }
  act(() => {
    mockEvents.get('message')!({ id: 'm', key: 'p', text: 'Pendiente', time: Date.now() })
    mockEvents.get('join')!(invitation)
  })
  expect(result.current.unread).toBe(0)
  expect(result.current.messages).toEqual([])
  expect(mockPush).not.toHaveBeenCalled()
  presence()
  act(() => result.current.show())
  act(() => mockEvents.get('voice:ready')!(grant))
  expect(result.current.voice).toBeNull()
  expect(mockEmit).toHaveBeenLastCalledWith('voice:leave')
  act(() => result.current.joinVoice())
  act(() => mockEvents.get('voice:ready')!(grant))
  expect(result.current.voice).toEqual(grant)
  presence({ blocked: true })
  expect(result.current.voice).toBeNull()
  expect(result.current.open).toBe(false)
  expect(mockEmit).toHaveBeenLastCalledWith('voice:leave', undefined)
})

it('mantiene la conexión al repetir el token y descarta credenciales tardías al salir', () => {
  const { result, unmount } = renderHook(() => useCommunity('me', false))
  presence()
  act(() => mockSession('TOKEN_REFRESHED', { user: { id: 'me' }, access_token: 'test' }))
  expect(mockDisconnect).not.toHaveBeenCalled()
  expect(result.current.presence?.online).toBe(5)
  act(() => mockSession('SIGNED_OUT', null))
  expect(result.current.presence).toBeNull()
  expect(mockDisconnect).toHaveBeenCalledTimes(1)
  mockEvents.clear()
  unmount()
  expect(mockUnsubscribe).toHaveBeenCalledTimes(1)
  act(() => mockSession('SIGNED_IN', { user: { id: 'me' }, access_token: 'nuevo' }))
  expect(mockEvents.size).toBe(0)
})

it('al cambiar de cuenta no conserva el audio ni los avisos de la anterior', () => {
  const { result, rerender } = renderHook((id: string) => useCommunity(id, false), { initialProps: 'me' })
  presence()
  act(() => {
    result.current.show()
    result.current.joinVoice()
    mockEvents.get('voice:ready')!({ token: 'temporal', url: 'wss://local.test' })
    mockEvents.get('notice')!('Aviso de la cuenta anterior')
    result.current.toggle('p', 'Tina')
  })
  expect(result.current.voice?.token).toBe('temporal')
  rerender('otro')
  expect(result.current.voice).toBeNull()
  expect(result.current.presence).toBeNull()
  expect(result.current.open).toBe(false)
  expect(result.current.notice).toBe('')
  expect(result.current.muted.size).toBe(0)
})

it('cuenta jugadores, permite declararse disponible y elegir a quién invitar', () => {
  render(<CommunityProvider userId="me"><CommunityHeader /><CommunityPanel /></CommunityProvider>)
  act(() => mockEvents.get('presence')?.(snapshot))
  expect(screen.getByText('5 en línea')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Chat global' })).toHaveLength(1)
  expect(screen.getByText('2 en mesas')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Busco mesa'))
  expect(mockEmit).toHaveBeenCalledWith('search', true)
  fireEvent.click(screen.getByRole('button', { name: 'Invitar a Tina' }))
  expect(screen.getByText(/Elige una mesa para invitar a Tina/)).toBeInTheDocument()
})

it('el chat solo aparece fuera de mesa y permite silenciar y reportar', () => {
  render(<CommunityProvider userId="me"><CommunityHeader /><CommunityPanel /></CommunityProvider>)
  act(() => mockEvents.get('presence')?.(snapshot))
  const message = { id: 'one', key: 'p', name: 'Tina', text: '¿Quién abre una mesa?', time: Date.now() }
  act(() => mockEvents.get('message')?.(message))
  fireEvent.click(screen.getByRole('button', { name: /Chat global/ }))
  expect(screen.getByText(message.text)).toBeVisible()
  expect(screen.getByText('Reportar')).toBeVisible()
  fireEvent.click(screen.getByText('Silenciar'))
  expect(screen.queryByText(message.text)).not.toBeInTheDocument()
  act(() => mockEvents.get('presence')?.({ ...snapshot, blocked: true }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('envía la invitación pendiente una sola vez al entrar a la sala de espera', () => {
  mockEmit.mockClear()
  sessionStorage.setItem('inviteAfterJoin_azul', JSON.stringify({ owner: 'me', key: 'p', expires: Date.now() + 60_000 }))
  render(<WaitingInvites userId="me" roomId="azul" />)
  expect(mockEmit).not.toHaveBeenCalled()
  act(() => mockEvents.get('presence')?.({ ...snapshot, blocked: true }))
  act(() => mockEvents.get('presence')?.({ ...snapshot, blocked: true }))
  expect(mockEmit).toHaveBeenCalledTimes(1)
  expect(mockEmit).toHaveBeenCalledWith('invite', { key: 'p', roomId: 'azul' })
  expect(sessionStorage.getItem('inviteAfterJoin_azul')).toBeNull()
})

it.each([['me', -1], ['otra', 60_000]] as const)('descarta invitaciones caducadas o de otra cuenta (%s)', (owner, offset) => {
  mockEmit.mockClear()
  sessionStorage.setItem('inviteAfterJoin_azul', JSON.stringify({ owner, key: 'p', expires: Date.now() + offset }))
  render(<WaitingInvites userId="me" roomId="azul" />)
  act(() => mockEvents.get('presence')?.({ ...snapshot, blocked: true }))
  expect(mockEmit).not.toHaveBeenCalled()
})

it('combina historial y mensajes en vivo sin duplicados y los retira a los 15 minutos', () => {
  const now = Date.now()
  const items = Array.from({ length: 51 }, (_, index) => ({
    ...snapshot.available[0], id: String(index), text: 'Hola', time: now - 50 + index,
  }))
  const result = recentChat([items[50]], items, now)
  expect(result).toEqual(items.slice(1))
  expect(recentChat(result, [], now + 900_000)).toEqual([])
})

const invitation = { id: 'invite', roomId: 'room', entry: 500_000, pique: 100_000, table: 'Mesa Azul', from: 'Tina' }
const presence = (data = {}) => act(() => mockEvents.get('presence')?.({ ...snapshot, ...data }))
const receive = () => act(() => mockEvents.get('invitation')?.({ ...invitation, expires: Date.now() + 60_000 }))

it('responde en todas las pestañas y solo navega cuando el motor confirma la entrada', () => {
  render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
  presence({ searching: true })
  receive()
  expect(screen.getByText('Tina te invita a Mesa Azul')).toBeVisible()
  fireEvent.click(screen.getByText('Rechazar'))
  expect(mockEmit).toHaveBeenCalledWith('answer', { id: 'invite', accept: false })
  act(() => mockEvents.get('answered')?.('otra'))
  expect(screen.getByText('Aceptar')).toBeVisible()
  act(() => mockEvents.get('answered')?.('invite'))
  expect(screen.queryByText('Aceptar')).toBeNull()
  receive()
  mockBlocked.mockReturnValueOnce([{ hint: 'Revisa tu navegador' }])
  fireEvent.click(screen.getByText('Aceptar'))
  expect(screen.getByText('Revisa tu navegador')).toBeVisible()
  fireEvent.click(screen.getByText('Aceptar'))
  expect(mockEmit).toHaveBeenCalledWith('answer', { id: 'invite', accept: true })
  expect(mockPush).not.toHaveBeenCalled()
  sessionStorage.setItem('returnOnly_room', '1')
  act(() => mockEvents.get('join')?.(invitation))
  expect(mockPush).toHaveBeenCalledWith('/play/room')
  expect(sessionStorage.getItem('returnOnly_room')).toBeNull()
  expect(sessionStorage.getItem('minEntry_room')).toBe('500000')
})

it('recupera la conexión, borra invitaciones vencidas y descarta los avisos', () => {
  jest.useFakeTimers()
  try {
    render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
    act(() => mockEvents.get('disconnect')?.())
    expect(screen.getByText('Sin conexión')).toBeVisible()
    fireEvent.click(screen.getByText('Reintentar'))
    presence({ searching: true })
    receive()
    act(() => jest.advanceTimersByTime(60_001))
    expect(screen.getByText('La invitación venció.')).toBeVisible()
    act(() => jest.advanceTimersByTime(6000))
    expect(screen.queryByText('La invitación venció.')).toBeNull()
  } finally { jest.useRealTimers() }
})

it('envía texto, indica los no leídos y prepara un reporte sin enviarlo', () => {
  const report = jest.fn()
  window.addEventListener('open-support-chat', report)
  render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
  presence()
  const item = { id: '1', key: 'p', name: 'Tina', text: 'Vamos', time: Date.now() }
  act(() => mockEvents.get('history')?.([item]))
  act(() => mockEvents.get('message')?.({ ...item, id: '2', text: 'Aquí' }))
  expect(screen.getByLabelText('1 sin leer')).toBeVisible()
  fireEvent.click(screen.getByText('Chat global'))
  expect(screen.getByRole('dialog')).toHaveFocus()
  const input = screen.getByRole('textbox', { name: 'Mensaje global' })
  fireEvent.change(input, { target: { value: ' Hola ' } })
  fireEvent.click(screen.getByLabelText('Enviar mensaje'))
  expect(mockEmit).toHaveBeenCalledWith('say', 'Hola')
  expect(input).toHaveValue('')
  fireEvent.click(screen.getAllByText('Silenciar')[0])
  fireEvent.click(screen.getByText('Activar a Tina'))
  fireEvent.click(screen.getAllByText('Reportar')[0])
  expect(report.mock.calls[0][0].detail.report).toContain('Vamos')
  expect(screen.queryByRole('dialog')).toBeNull()
  window.removeEventListener('open-support-chat', report)
})

it('al cerrar el panel abandona la voz y rechaza un permiso tardío', () => {
  render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
  presence()
  fireEvent.click(screen.getByText('Chat global'))
  fireEvent.click(screen.getByText('Entrar a escuchar'))
  expect(mockEmit).toHaveBeenCalledWith('voice:join', undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
  expect(mockEmit).toHaveBeenCalledWith('voice:leave', undefined)
  act(() => mockEvents.get('voice:ready')?.({ token: 'temporal' }))
  expect(mockEmit).toHaveBeenLastCalledWith('voice:leave')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('permite elegir, cancelar y recordar la invitación para una sola mesa', () => {
  function Lobby() {
    const community = usePlayerCommunity()
    return <button onClick={() => community?.remember('azul')}>Entrar</button>
  }
  render(<CommunityProvider userId="me"><CommunityHeader /><CommunityPanel /><Lobby /></CommunityProvider>)
  presence()
  fireEvent.click(screen.getByText('Invitar'))
  fireEvent.click(screen.getByText('Cancelar invitación'))
  fireEvent.click(screen.getByText('Entrar'))
  expect(sessionStorage.getItem('inviteAfterJoin_azul')).toBeNull()
  fireEvent.click(screen.getByText('Invitar'))
  fireEvent.click(screen.getByText('Entrar'))
  expect(JSON.parse(sessionStorage.getItem('inviteAfterJoin_azul')!)).toMatchObject({ owner: 'me', key: 'p' })
})

it('invita desde la espera, muestra la respuesta y permite cerrar', () => {
  render(<WaitingInvites userId="me" roomId="verde" />)
  presence({ blocked: true })
  fireEvent.click(screen.getByText('Invitar'))
  fireEvent.click(screen.getByRole('button', { name: 'Invitar a Tina' }))
  expect(mockEmit).toHaveBeenCalledWith('invite', { key: 'p', roomId: 'verde' })
  act(() => mockEvents.get('notice')?.('Enviada'))
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('Enviada')).toBeVisible()
})

it('descarta una invitación local truncada y ofrece reconexión antes de invitar', () => {
  sessionStorage.setItem('inviteAfterJoin_verde', '{')
  render(<WaitingInvites userId="me" roomId="verde" />)
  presence()
  expect(sessionStorage.getItem('inviteAfterJoin_verde')).toBeNull()
  expect(mockEmit).not.toHaveBeenCalledWith('invite', expect.anything())
  act(() => mockEvents.get('disconnect')?.())
  const retry = screen.getByRole('button', { name: 'Reconectar' })
  expect(retry).not.toHaveAttribute('aria-haspopup')
  fireEvent.click(retry)
  expect(screen.queryByRole('dialog')).toBeNull()
  presence()
  expect(screen.getByRole('button', { name: 'Invitar' })).toHaveAttribute('aria-haspopup', 'dialog')
})

jest.mock('next/dynamic', () => () => function Voice({ leave }: { leave: () => void }) {
  return <button onClick={leave}>Salir de la voz</button>
})

it('deja de buscar y distingue una lista vacía de la desconexión', () => {
  render(<CommunityProvider userId="me"><CommunityHeader /><CommunityPanel /></CommunityProvider>)
  presence({ searching: true, available: [] })
  expect(screen.getByText('Todavía no hay otros jugadores buscando mesa.')).toBeVisible()
  fireEvent.click(screen.getByText('Dejar de buscar'))
  expect(mockEmit).toHaveBeenCalledWith('search', false)
})

it('espera a que el invitado gire el teléfono antes de aceptar', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const media = jest.fn(() => ({ matches: true }))
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: media })
  try {
    render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
    presence()
    receive()
    fireEvent.click(screen.getByText('Aceptar'))
    expect(media).toHaveBeenCalledWith('(orientation: portrait)')
    expect(screen.getByText('Gira el teléfono en horizontal y pulsa Aceptar.')).toBeVisible()
    expect(mockEmit).not.toHaveBeenCalledWith('answer', expect.anything())
    media.mockReturnValue({ matches: false })
    fireEvent.click(screen.getByText('Aceptar'))
    expect(mockEmit).toHaveBeenCalledWith('answer', { id: 'invite', accept: true })
  } finally {
    if (original) Object.defineProperty(window, 'matchMedia', original)
    else Reflect.deleteProperty(window, 'matchMedia')
  }
})

it('abre al final del chat, evita mensajes vacíos y libera la voz concedida', () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  const scroll = jest.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
  try {
    render(<CommunityProvider userId="me"><CommunityHeader /></CommunityProvider>)
    presence()
    fireEvent.click(screen.getByText('Chat global'))
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    fireEvent.submit(screen.getByLabelText('Mensaje global').closest('form')!)
    expect(mockEmit).not.toHaveBeenCalledWith('say', expect.anything())
    fireEvent.click(screen.getByText('Entrar a escuchar'))
    act(() => mockEvents.get('voice:ready')?.({ token: 'temporal', url: 'wss://voz.test' }))
    fireEvent.click(screen.getByText('Salir de la voz'))
    expect(mockEmit).toHaveBeenCalledWith('voice:leave', undefined)
    expect(screen.getByText('Entrar a escuchar')).toBeVisible()
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})
