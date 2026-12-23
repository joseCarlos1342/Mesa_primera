import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PlayerDirectory, TableFriend } from '../player-directory'

const mockDirectory = jest.fn()
const mockSend = jest.fn()
const mockAccept = jest.fn()
const mockList = jest.fn()
const mockConnection = { directory: mockDirectory, presence: {} as object | null, offline: false, retry: jest.fn() }
jest.mock('../community', () => ({ usePlayerCommunity: () => mockConnection }))
jest.mock('@/hooks/use-community', () => ({ useCommunity: () => mockConnection }))
jest.mock('@/app/actions/social-actions', () => ({
  sendFriendRequest: (id: string) => mockSend(id), acceptFriendRequest: (id: string) => mockAccept(id),
  getFriendships: () => mockList(),
}))
const ana = { id: 'u1', name: 'Ana', online: true, avatar: null }
const beto = { id: 'u2', name: 'Beto', online: false, avatar: null }
const relationships = {
  friends: [{ profile: { id: 'u3' } }],
  pendingOutgoing: [{ profile: { id: 'u4' } }],
  pendingIncoming: [{ friendshipId: 'received', profile: { id: 'u2' } }],
}

beforeEach(() => {
  jest.clearAllMocks()
  mockConnection.presence = {}
  mockConnection.offline = false
  mockSend.mockResolvedValue({ success: true })
  mockAccept.mockResolvedValue({ success: true })
  mockList.mockResolvedValue(relationships)
  mockDirectory.mockResolvedValue({ players: [ana], more: false })
})

it('distingue conexión y amistad, envía una vez y permite aceptar la petición inversa', async () => {
  mockDirectory.mockResolvedValueOnce({ players: [ana, beto, { ...ana, id: 'u3', name: 'Carla' },
    { ...ana, id: 'u4', name: 'Darío' }], more: false })
  const refresh = jest.fn()
  render(<PlayerDirectory relations={relationships} refresh={refresh} />)
  expect(await screen.findByText('Beto')).toBeVisible()
  expect(screen.getByText('Sin conexión')).toBeVisible()
  expect(screen.getAllByText('En línea')).toHaveLength(3)
  expect(screen.getByText('Amigos')).toBeVisible()
  expect(screen.getByText('Enviada')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Añadir a Ana' }))
  await waitFor(() => expect(screen.getAllByText('Enviada')).toHaveLength(2))
  expect(mockSend).toHaveBeenCalledWith('u1')
  fireEvent.click(screen.getByRole('button', { name: 'Aceptar a Beto' }))
  await waitFor(() => expect(screen.getAllByText('Amigos')).toHaveLength(2))
  expect(mockAccept).toHaveBeenCalledWith('received')
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('pagina, filtra por apodo y se recupera de una consulta fallida', async () => {
  mockDirectory.mockResolvedValueOnce({ players: [ana], more: true }).mockResolvedValueOnce({ players: [beto], more: false })
  render(<PlayerDirectory relations={relationships} refresh={jest.fn()} />)
  fireEvent.click(await screen.findByText('Siguiente'))
  expect(await screen.findByText('Beto')).toBeVisible()
  expect(mockDirectory).toHaveBeenCalledWith({ page: 1, query: '' })
  fireEvent.click(screen.getByText('Anterior'))
  await screen.findByText('Ana')
  mockDirectory.mockResolvedValueOnce(null)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Luz' } })
  fireEvent.click(screen.getByText('Buscar'))
  mockDirectory.mockResolvedValueOnce({ players: [], more: false })
  fireEvent.click(await screen.findByText('Reintentar'))
  expect(await screen.findByText(/No encontramos/)).toBeVisible()
  expect(mockDirectory).toHaveBeenLastCalledWith({ page: 0, query: 'Luz' })
})

it('el avatar usa la identidad del asiento, aunque el apodo de pantalla sea otro', async () => {
  render(<TableFriend userId="me" roomId="azul" seat="s1" name="Alias local" />)
  fireEvent.click(screen.getByRole('button', { name: 'Ver perfil de Alias local' }))
  expect(await screen.findByText('Ana')).toBeVisible()
  expect(mockDirectory).toHaveBeenCalledWith({ roomId: 'azul', seat: 's1' })
  mockSend.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Añadir a Ana' }))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(mockSend).toHaveBeenCalledWith('u1')
  fireEvent.click(screen.getByText('Añadir'))
  expect(await screen.findByText('Enviada')).toBeVisible()
  fireEvent.click(screen.getByLabelText('Cerrar'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('oculta la acción si el asiento ya no se puede verificar', async () => {
  mockDirectory.mockResolvedValueOnce(null)
  render(<TableFriend userId="me" roomId="azul" seat="s1" name="Tina" />)
  fireEvent.click(screen.getByRole('button', { name: 'Ver perfil de Tina' }))
  expect(await screen.findByText(/asiento/)).toBeVisible()
  expect(screen.queryByText('Añadir')).toBeNull()
})

it('no consulta ni ofrece amistades sin conexión y permite reintentar', async () => {
  mockConnection.presence = null
  mockConnection.offline = true
  render(<><PlayerDirectory relations={relationships} refresh={jest.fn()} />
    <TableFriend userId="yo" roomId="verde" seat="a" name="Ana" /></>)
  fireEvent.click(screen.getByText('Reintentar'))
  expect(mockConnection.retry).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByLabelText('Ver perfil de Ana'))
  expect(await screen.findByText(/No se pudo verificar el asiento/)).toBeVisible()
  expect(mockDirectory).not.toHaveBeenCalled()
  expect(mockList).not.toHaveBeenCalled()
})

it('limpia la búsqueda, evita el doble envío y permite reintentar tras una denegación', async () => {
  const refresh = jest.fn()
  render(<PlayerDirectory relations={relationships} refresh={refresh} />)
  await screen.findByText('Ana')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ana' } })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
  const button = await screen.findByLabelText('Añadir a Ana')
  expect(mockDirectory).toHaveBeenCalledTimes(2)
  expect(mockDirectory).toHaveBeenLastCalledWith({ page: 0, query: '' })
  mockSend.mockResolvedValueOnce({ error: 'denegado' })
  button.addEventListener('click', () => button.click(), { once: true })
  fireEvent.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo completar la solicitud')
  expect(mockSend).toHaveBeenCalledTimes(1)
  expect(refresh).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByText('Enviada')).toBeVisible()
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('un cambio de asiento retira inmediatamente la identidad anterior', async () => {
  const { rerender } = render(<TableFriend userId="me" roomId="azul" seat="s1" name="Anterior" />)
  fireEvent.click(screen.getByLabelText('Ver perfil de Anterior'))
  expect(await screen.findByLabelText('Añadir a Ana')).toBeVisible()
  const pending = Promise.withResolvers<unknown>()
  mockDirectory.mockReturnValueOnce(pending.promise)
  rerender(<TableFriend userId="me" roomId="azul" seat="s2" name="Siguiente" />)
  expect(screen.queryByLabelText('Añadir a Ana')).toBeNull()
  pending.resolve({ players: [beto], more: false })
  expect(await screen.findByLabelText('Aceptar a Beto')).toBeVisible()
  expect(mockSend).not.toHaveBeenCalled()
})
