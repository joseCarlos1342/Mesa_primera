import { act, fireEvent, render, screen } from '@testing-library/react'
import { CommunityProvider, CommunityPanel, CommunityHeader, usePlayerCommunity } from '../community'
import { WaitingInvites } from '@/components/game/waiting-invites'
import { recentChat } from '@/hooks/use-community'

const mockEvents = new Map<string, (payload?: unknown) => void>()
const mockEmit = jest.fn()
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
    connected: true, emit: mockEmit, disconnect: jest.fn(), removeAllListeners: jest.fn(),
    on: (name: string, callback: () => void) => mockEvents.set(name, callback),
  }),
}))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => '/lobby' }))
jest.mock('@/utils/supabase/client', () => ({
  createClient: () => ({ auth: { onAuthStateChange: (fn: (event: string, value: unknown) => void) => {
    fn('SIGNED_IN', { user: { id: 'me' }, access_token: 'test' })
    return { data: { subscription: { unsubscribe: jest.fn() } } }
  } } }),
}))

const snapshot = { online: 5, seated: 2, searching: false, blocked: false,
  available: [{ key: 'p', name: 'Tina', avatar: null }] }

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
