import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'

import { NotificationCenter } from '../NotificationCenter'
import { createClient } from '@/utils/supabase/client'
import { deleteNotification } from '@/app/actions/social-actions'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/app/actions/social-actions', () => ({
  deleteNotification: jest.fn(),
}))

const push = jest.fn()
const subscribeMock = jest.fn()
const onMock = jest.fn().mockReturnValue({ subscribe: subscribeMock })
const removeChannelMock = jest.fn()
const orderMock = jest.fn()
const limitMock = jest.fn()
const eqMock = jest.fn()
const updateChainEqMock = jest.fn()
const selectMock = jest.fn()
const fromMock = jest.fn()
const updateIsMock = jest.fn()
const updateLteMock = jest.fn()
const updateSelectMock = jest.fn()
let updateResult: { data: Array<{ id: string; read_at: string | null }> | null; error: { message: string } | null }
type NotificationHandler = (payload: { new: (typeof notifications)[number] }) => void
let realtimeHandler: NotificationHandler | null = null
let updateHandler: NotificationHandler | null = null

const mockUseRouter = useRouter as unknown as jest.Mock
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>
const mockDeleteNotification = deleteNotification as jest.MockedFunction<typeof deleteNotification>

const notifications = [
  {
    id: 'n1',
    type: 'friend_request',
    title: 'Nueva solicitud',
    body: 'Recibiste $50000 de cortesía',
    created_at: '2025-01-01T10:00:00.000Z',
    read_at: null,
    data: {},
  },
  {
    id: 'n2',
    type: 'wallet_update',
    title: 'Billetera actualizada',
    body: 'Tienes un cambio por $100000.000000000000',
    created_at: '2025-01-02T10:00:00.000Z',
    read_at: '2025-01-02T10:05:00.000Z',
    data: {},
  },
]

function setupSupabase(initialNotifications = notifications) {
  const updateBuilder = {
    eq: updateChainEqMock,
  }
  const persisted = initialNotifications.filter((n) => !n.read_at).map((n) => ({ id: n.id, read_at: '2025-01-03T00:00:00.000Z' }))
  updateResult = { data: persisted, error: null }
  updateChainEqMock.mockReturnValue({
    is: updateIsMock,
  })
  updateIsMock.mockReturnValue({
    lte: updateLteMock,
  })
  updateLteMock.mockReturnValue({
    select: updateSelectMock,
  })
  updateSelectMock.mockImplementation(() => Promise.resolve(updateResult))

  const selectBuilder = {
    eq: eqMock,
    order: orderMock,
    limit: limitMock,
  }
  eqMock.mockReturnValue(selectBuilder)
  orderMock.mockReturnValue(selectBuilder)
  limitMock.mockResolvedValue({ data: initialNotifications })
  selectMock.mockReturnValue(selectBuilder)

  fromMock.mockImplementation(() => ({
    select: selectMock,
    update: jest.fn(() => updateBuilder),
  }))

  mockCreateClient.mockReturnValue({
    from: fromMock,
    channel: jest.fn(() => ({ on: onMock })),
    removeChannel: removeChannelMock,
  } as never)
}

describe('NotificationCenter', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseRouter.mockReturnValue({ push })
    mockDeleteNotification.mockResolvedValue({ success: true } as never)
    realtimeHandler = null
    updateHandler = null
    onMock.mockImplementation((_event, filter, callback) => {
      if (filter.event === 'UPDATE') updateHandler = callback
      else realtimeHandler = callback
      return { on: onMock, subscribe: subscribeMock }
    })
    setupSupabase()
    jest.spyOn(window, 'Audio').mockImplementation(() => ({ volume: 0, play: jest.fn().mockResolvedValue(undefined) } as unknown as HTMLAudioElement))
  })

  it('limita el contador visible y cierra el panel sin marcar lecturas', async () => {
    setupSupabase(Array.from({ length: 10 }, (_, index) => ({ ...notifications[0], id: 'n' + index })))
    render(<NotificationCenter userId="user-1" />)
    fireEvent.click(await screen.findByText('9+'))
    expect(screen.getByText('10 sin leer')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar notificaciones' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateSelectMock).not.toHaveBeenCalled()
  })

  it('descarta avisos recibidos después de cambiar de titular', async () => {
    const { rerender } = render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    const old = realtimeHandler!
    setupSupabase([])
    rerender(<NotificationCenter userId="user-2" />)
    await act(async () => old({ new: { ...notifications[0], id: 'antigua' } }))
    expect(window.Audio).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(screen.getByText('Estás al día.')).toBeVisible()
  })

  it.each([{ data: null }, { data: [{ id: 'n1', read_at: null }] }])(
    'mantiene el aviso sin leer hasta confirmar la marca de tiempo %j', async ({ data }) => {
      updateResult = { data, error: null }
      render(<NotificationCenter userId="user-1" />)
      fireEvent.click(await screen.findByText('1'))
      const mark = screen.getByRole('button', { name: /marcar todas como leídas/i })
      await act(async () => fireEvent.click(mark))
      expect(updateSelectMock).toHaveBeenCalledTimes(1)
      expect(mark).toBeEnabled()
      expect(screen.getByText('1 sin leer')).toBeVisible()
    },
  )

  it('carga notificaciones iniciales y muestra contador de no leídas', async () => {
    render(<NotificationCenter userId="user-1" />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /notificaciones/i })).toBeInTheDocument()
      expect(screen.getByText('1')).toBeInTheDocument()
    })
  })

  it('no consulta Supabase si no hay userId', () => {
    render(<NotificationCenter userId="" />)

    expect(fromMock).not.toHaveBeenCalled()
    expect(screen.queryByText('1')).not.toBeInTheDocument()
  })

  it('refleja la lectura de otro dispositivo sin volver a anunciar el aviso', async () => {
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    expect(onMock).toHaveBeenCalledWith('postgres_changes', expect.objectContaining({
      event: 'UPDATE', filter: 'user_id=eq.user-1', table: 'notifications',
    }), expect.any(Function))
    act(() => {
      updateHandler!({ new: { ...notifications[0], read_at: '2026-12-13T12:00:00Z' } })
      updateHandler!({ new: notifications[0] })
    })
    expect(screen.queryByText('1')).not.toBeInTheDocument()
    expect(window.Audio).not.toHaveBeenCalled()
  })

  it('conserva una lectura recibida antes de que llegue la página inicial', async () => {
    let finish!: () => void
    limitMock.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ data: notifications })
    }))
    render(<NotificationCenter userId="user-1" />)
    act(() => updateHandler!({ new: { ...notifications[0], read_at: '2026-12-13T12:00:00Z' } }))
    await act(async () => finish())
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(screen.getByText('Nueva solicitud')).toBeInTheDocument()
    expect(screen.getByText(/todas leídas/i)).toBeInTheDocument()
  })

  it('conserva un INSERT durante la carga inicial y no cuenta dos veces el mismo aviso', async () => {
    let finish = () => {}
    limitMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: notifications })
    }))
    render(<NotificationCenter userId="user-1" />)
    const added = { ...notifications[0], id: 'nuevo', title: 'Agregado en vivo' }
    act(() => {
      realtimeHandler!({ new: added })
      realtimeHandler!({ new: added })
      realtimeHandler!({ new: notifications[0] })
    })
    await act(async () => { finish() })
    expect(screen.getByText('2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(screen.getAllByText('Agregado en vivo')).toHaveLength(1)
    expect(screen.getByText('Billetera actualizada').compareDocumentPosition(
      screen.getByText('Nueva solicitud')
    ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByText('Nueva solicitud')).toHaveLength(1)
  })

  it('muestra estado vacío cuando no hay notificaciones', async () => {
    setupSupabase([])
    render(<NotificationCenter userId="user-1" />)

    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    expect(await screen.findByText(/no tienes notificaciones/i)).toBeInTheDocument()
  })

  it.each(['red', 'consulta'])('permite recuperar una carga fallida de %s sin anunciar una lista vacía', async (failure) => {
    if (failure === 'red') limitMock.mockRejectedValueOnce(new Error('detalle del proveedor'))
    else limitMock.mockResolvedValueOnce({ data: null, error: { message: 'detalle del proveedor' } })
    render(<NotificationCenter userId="user-1" />)
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos cargar/i)
    expect(screen.queryByText(/estás al día|no tienes notificaciones|detalle del proveedor/i)).toBeNull()
    const live = { ...notifications[0], id: 'nuevo', title: 'Durante el corte' }
    act(() => realtimeHandler!({ new: live }))
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    expect(await screen.findByText('Nueva solicitud')).toBeVisible()
    expect(screen.getByText('Durante el corte')).toBeVisible()
    expect(screen.getByText('2 sin leer')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(subscribeMock).toHaveBeenCalledTimes(1)
  })

  it('descarta la consulta inicial de una cuenta anterior aunque termine más tarde', async () => {
    let finish!: () => void
    limitMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: notifications })
    }))
    const { rerender } = render(<NotificationCenter userId="user-1" />)
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(screen.getByText(/cargando notificaciones/i)).toBeVisible()
    setupSupabase([])
    rerender(<NotificationCenter userId="user-2" />)
    await act(async () => finish())
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(screen.getByText(/no tienes notificaciones/i)).toBeVisible()
  })

  it('abre el panel, formatea montos y permite marcar todas como leídas', async () => {
    render(<NotificationCenter userId="user-1" />)

    await waitFor(() => {
      expect(screen.getByText('1')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    expect(await screen.findByText(/nueva solicitud/i)).toBeInTheDocument()
    expect(screen.getByText(/\$\s?50.000/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /marcar todas como leídas/i }))

    await waitFor(() => {
      expect(updateIsMock).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).not.toBeInTheDocument()
    })
  })

  it('mantiene contador si marcar todas como leídas falla en Supabase', async () => {
    updateResult = { data: null, error: { message: 'DB offline' } }

    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))

    await waitFor(() => expect(updateSelectMock).toHaveBeenCalled())
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirmar la lectura/i)
    expect(screen.queryByText(/DB offline/)).toBeNull()
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /marcar todas como leídas/i })).toBeEnabled()
  })

  it('solo muestra marcar todas como leídas cuando hay no leídas', async () => {
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    const markAll = await screen.findByRole('button', { name: /marcar todas como leídas/i })
    expect(markAll).toBeInTheDocument()

    fireEvent.click(markAll)
    await waitFor(() => expect(updateIsMock).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).not.toBeInTheDocument())
  })

  it('refleja solo las filas confirmadas por el UPDATE (respuesta parcial)', async () => {
    setupSupabase([
      { ...notifications[0] },
      { ...notifications[0], id: 'n2', type: 'game_invite', title: 'Invitación' },
    ])
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('2')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    updateResult = { data: [{ id: 'n1', read_at: '2025-01-03T00:00:00.000Z' }], error: null }
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))

    await waitFor(() => expect(updateSelectMock).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /marcar todas como leídas/i })).toBeInTheDocument()
  })

  it('no simula éxito si el UPDATE no devuelve filas', async () => {
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    updateResult = { data: [], error: null }
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))

    await waitFor(() => expect(updateSelectMock).toHaveBeenCalled())
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /marcar todas como leídas/i })).toBeEnabled()
  })

  it('acepta la lectura de la primera página mientras se marcan los avisos en vivo', async () => {
    let load!: () => void
    let finish!: (result: typeof updateResult) => void
    limitMock.mockImplementationOnce(() => new Promise(resolve => {
      load = () => resolve({ data: [{ ...notifications[0], read_at: notifications[1].read_at }] })
    }))
    updateSelectMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<NotificationCenter userId="user-1" />)
    act(() => realtimeHandler!({ new: notifications[0] }))
    fireEvent.click(screen.getByText('1'))
    fireEvent.click(screen.getByRole('button', { name: /marcar todas/i }))
    await act(async () => load())
    await act(async () => finish({ data: [], error: null }))
    expect(screen.getByText('Todas leídas.')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reconoce la lectura de otro dispositivo durante el marcado de todos', async () => {
    let finish!: (result: typeof updateResult) => void
    updateSelectMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<NotificationCenter userId="user-1" />)
    fireEvent.click(await screen.findByText('1'))
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))
    act(() => updateHandler!({ new: { ...notifications[0], read_at: notifications[1].read_at } }))
    await act(async () => finish({ data: [], error: null }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).toBeNull()
  })

  it('mantiene sin leer un aviso que llega mientras el UPDATE está pendiente', async () => {
    let resolveUpdate: (value: { data: Array<{ id: string; read_at: string | null }>; error: null }) => void = () => {}
    updateSelectMock.mockImplementationOnce(
      () => new Promise<typeof updateResult>((resolve) => { resolveUpdate = resolve })
    )

    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))

    await waitFor(() => expect(updateSelectMock).toHaveBeenCalled())
    expect(updateLteMock).toHaveBeenCalledWith('created_at', notifications[1].created_at)
    act(() => {
      realtimeHandler!({
        new: {
          id: 'n-nuevo',
          type: 'game_invite',
          title: 'Invitación nueva',
          body: 'Llegó mientras se marcaban las demás',
          created_at: '2025-01-03T10:00:00.000Z',
          read_at: null,
          data: {},
        },
      })
    })

    await act(async () => {
      resolveUpdate({ data: [{ id: 'n1', read_at: '2025-01-03T00:00:00.000Z' }], error: null })
    })

    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /marcar todas como leídas/i })).toBeInTheDocument()
  })

  it('no lanza peticiones simultáneas al pulsar dos veces', async () => {
    let resolveUpdate: (value: { data: Array<{ id: string; read_at: string | null }>; error: null }) => void = () => {}
    updateSelectMock.mockImplementationOnce(
      () => new Promise<typeof updateResult>((resolve) => { resolveUpdate = resolve })
    )

    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    const markAll = await screen.findByRole('button', { name: /marcar todas como leídas/i })

    fireEvent.click(markAll)
    fireEvent.click(markAll)
    await waitFor(() => expect(updateSelectMock).toHaveBeenCalledTimes(1))

    await act(async () => {
      resolveUpdate({ data: [{ id: 'n1', read_at: '2025-01-03T00:00:00.000Z' }], error: null })
    })
  })

  it('permite reintentar tras un rechazo de red sin marcar nada', async () => {
    updateSelectMock.mockRejectedValueOnce(new Error('network down'))

    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    const markAll = await screen.findByRole('button', { name: /marcar todas como leídas/i })
    fireEvent.click(markAll)

    await waitFor(() => expect(updateSelectMock).toHaveBeenCalledTimes(1))
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /marcar todas como leídas/i })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: /marcar todas como leídas/i }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).not.toBeInTheDocument())
  })

  it('al remontar usa la respuesta persistida del servidor', async () => {
    const { unmount } = render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    fireEvent.click(await screen.findByRole('button', { name: /marcar todas como leídas/i }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).not.toBeInTheDocument())
    unmount()

    setupSupabase(notifications.map((n) => ({ ...n, read_at: n.read_at ?? '2025-01-03T00:00:00.000Z' })))
    render(<NotificationCenter userId="user-1" />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Notificaciones' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Notificaciones' }))
    expect(await screen.findByText(/todas leídas/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /marcar todas como leídas/i })).not.toBeInTheDocument()
  })

  it('agrega notificaciones realtime, incrementa contador y reproduce audio', async () => {
    const play = jest.fn().mockResolvedValue(undefined)
    ;(window.Audio as unknown as jest.Mock).mockImplementation(() => ({ volume: 0, play } as unknown as HTMLAudioElement))
    setupSupabase([])
    render(<NotificationCenter userId="user-1" />)

    await waitFor(() => expect(realtimeHandler).toBeTruthy())
    act(() => {
      realtimeHandler!({
        new: {
          id: 'n3',
          type: 'game_invite',
          title: 'Invitación',
          body: 'Te invitaron a jugar',
          created_at: '2025-01-03T10:00:00.000Z',
          read_at: null,
          data: {},
        },
      })
    })

    expect(await screen.findByText('1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    expect(await screen.findByText(/invitación/i)).toBeInTheDocument()
    expect(play).toHaveBeenCalled()
  })

  it('ignora errores al reproducir audio realtime', async () => {
    ;(window.Audio as unknown as jest.Mock).mockImplementation(() => {
      throw new Error('Audio blocked')
    })
    setupSupabase([])
    render(<NotificationCenter userId="user-1" />)

    await waitFor(() => expect(realtimeHandler).toBeTruthy())
    expect(() => act(() => {
      realtimeHandler!({
        new: {
          id: 'n4',
          type: 'info',
          title: 'Info',
          body: '',
          created_at: 'fecha-invalida',
          read_at: null,
          data: {},
        },
      })
    })).not.toThrow()
  })

  it('renderiza cuerpo vacío y fecha inválida sin romper el panel', async () => {
    setupSupabase([{ ...notifications[0], id: 'invalid-date', body: '', created_at: 'fecha-invalida' }])
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')

    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    expect(await screen.findByText(/nueva solicitud/i)).toBeInTheDocument()
    const timestamp = screen.getByText('', { selector: 'time' })
    expect(timestamp).toHaveAttribute('dateTime', 'fecha-invalida')
  })

  it('navega y borra una notificación al pulsar Ir', async () => {
    render(<NotificationCenter userId="user-1" />)
    await waitFor(() => {
      expect(screen.getByText('1')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    fireEvent.click(await screen.findByRole('button', { name: /abrir.*nueva solicitud/i }))

    await waitFor(() => {
      expect(mockDeleteNotification).toHaveBeenCalledWith('n1')
      expect(push).toHaveBeenCalledWith('/friends?tab=requests')
    })
  })

  it.each([
    ['game_invite', {}, '/lobby'],
    ['friend_accepted', {}, '/friends'],
    ['friend_removed', {}, '/friends'],
    ['direct_message', { senderId: 'friend-1' }, '/friends?chat=friend-1'],
    ['direct_message', {}, '/friends'],
    ['deposit_success', {}, '/wallet'],
    ['withdraw_success', {}, '/wallet'],
    ['wallet_update', {}, '/wallet'],
    ['transfer_received', { url: 'https://example.org' }, '/wallet'],
    ['balance_adjustment', {}, '/wallet'],
    ['deposit_pending', {}, '/wallet'],
    ['withdrawal_pending', {}, '/wallet'],
    ['deposit_completed', {}, '/wallet'],
    ['withdrawal_completed', {}, '/wallet'],
    // SV-02: tipos que produce notify_financial_request_event para el jugador.
    ['withdrawal_success', {}, '/wallet'],
    ['deposit_failed', {}, '/wallet'],
    ['withdrawal_failed', {}, '/wallet'],
  ])('navega según tipo %s', async (type, data, expectedPath) => {
    setupSupabase([{ ...notifications[0], id: `nav-${type}`, type, data }])
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    fireEvent.click((await screen.findAllByRole('button', { name: /abrir/i }))[0])

    await waitFor(() => expect(push).toHaveBeenCalledWith(expectedPath))
  })

  it.each([['support_reply', 'list'], ['issue_reply', 'issues']])('abre soporte para %s sin navegar a URLs del aviso', async (type, view) => {
    const openChat = jest.fn()
    window.addEventListener('open-support-chat', openChat, { once: true })
    setupSupabase([{ ...notifications[0], type, data: { url: 'https://example.org' } }])
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))
    fireEvent.click(await screen.findByRole('button', { name: /abrir/i }))
    await waitFor(() => expect(openChat).toHaveBeenCalledTimes(1))
    expect(openChat.mock.calls[0][0].detail).toBe(view)
    expect(push).not.toHaveBeenCalled()
  })

  it('no muestra Abrir y permite borrar cuando el tipo no tiene destino', async () => {
    setupSupabase([{ ...notifications[0], id: 'unknown', type: 'system' }])
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    expect(await screen.findByText(/nueva solicitud/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /abrir/i })).not.toBeInTheDocument()

    fireEvent.click((await screen.findAllByRole('button', { name: /borrar/i }))[0])

    await waitFor(() => expect(mockDeleteNotification).toHaveBeenCalledWith('unknown'))
    expect(push).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(screen.queryByText(/nueva solicitud/i)).not.toBeInTheDocument()
    })
  })

  it('borra una notificación manualmente', async () => {
    render(<NotificationCenter userId="user-1" />)
    await waitFor(() => {
      expect(screen.getByText('1')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    fireEvent.click(await screen.findByRole('button', { name: /borrar.*nueva solicitud/i }))

    await waitFor(() => {
      expect(mockDeleteNotification).toHaveBeenCalledWith('n1')
    })
  })

  it('expone acciones accesibles por notificación (Abrir y Borrar con título)', async () => {
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    // El tipo navegable (friend_request) muestra "Abrir"
    expect((await screen.findAllByRole('button', { name: /abrir/i }))[0]).toBeInTheDocument()
    // El botón de borrar expone el título de la notificación en su aria-label
    expect(screen.getByRole('button', { name: 'Borrar notificación: Nueva solicitud' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Borrar notificación: Billetera actualizada' })).toBeInTheDocument()
  })

  it('formatea la fecha como dd/MM HH:mm', async () => {
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    const times = await screen.findAllByText(/^\d{2}\/\d{2}\s\d{2}:\d{2}$/)
    expect(times.length).toBeGreaterThan(0)
    expect(times[0].tagName.toLowerCase()).toBe('time')
  })

  it('no elimina visualmente si deleteNotification falla', async () => {
    mockDeleteNotification.mockResolvedValueOnce({ success: false } as never)
    render(<NotificationCenter userId="user-1" />)
    await screen.findByText('1')
    fireEvent.click(screen.getByRole('button', { name: /notificaciones/i }))

    fireEvent.click(await screen.findByRole('button', { name: /borrar.*nueva solicitud/i }))

    await waitFor(() => expect(mockDeleteNotification).toHaveBeenCalledWith('n1'))
    expect(screen.getByText(/nueva solicitud/i)).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent(/borrar/i)
  })

  it('permite volver a borrar después de un corte de red sin ocultar el aviso antes de tiempo', async () => {
    mockDeleteNotification.mockRejectedValueOnce(new Error('fallo interno'))
    render(<NotificationCenter userId="user-1" />)
    fireEvent.click(await screen.findByText('1'))
    const remove = screen.getByRole('button', { name: /borrar notificación: nueva solicitud/i })
    fireEvent.click(remove)
    expect(await screen.findByRole('alert')).toHaveTextContent(/borrar/i)
    expect(screen.queryByText(/fallo interno/)).toBeNull()
    expect(remove).toBeEnabled()
    await act(async () => fireEvent.click(remove))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/nueva solicitud/i)).toBeNull()
    expect(mockDeleteNotification).toHaveBeenCalledTimes(2)
  })

  it('conserva las lecturas confirmadas mientras llega la primera página', async () => {
    let finish!: () => void
    limitMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: notifications })
    }))
    const live = { ...notifications[0], id: 'nuevo', title: 'Aviso en vivo', created_at: '2025-01-03T00:00:00Z' }
    updateResult.data = ['n1', live.id].map(id => ({ id, read_at: '2025-01-03T00:05:00Z' }))
    render(<NotificationCenter userId="user-1" />)
    act(() => realtimeHandler!({ new: live }))
    fireEvent.click(screen.getByText('1'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /marcar todas/i })))
    await act(async () => finish())
    expect(screen.getByText('Nueva solicitud')).toBeVisible()
    expect(screen.getByText('Todas leídas.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /marcar todas/i })).toBeNull()
  })

  it('no repone un aviso borrado mientras llegaba la primera página', async () => {
    let finish!: () => void
    limitMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ data: notifications })
    }))
    render(<NotificationCenter userId="user-1" />)
    act(() => realtimeHandler!({ new: notifications[0] }))
    fireEvent.click(screen.getByText('1'))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /borrar notificación/i })))
    await act(async () => finish())
    expect(screen.getByText('Billetera actualizada')).toBeVisible()
    expect(screen.queryByText(/nueva solicitud/i)).toBeNull()
    expect(screen.getByText('Todas leídas.')).toBeVisible()
  })

  it('evita el doble envío y descarta la navegación pendiente al cambiar de cuenta', async () => {
    let finish!: () => void
    mockDeleteNotification.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true })
    }))
    const { rerender } = render(<NotificationCenter userId="user-1" />)
    fireEvent.click(await screen.findByText('1'))
    const open = screen.getAllByRole('button', { name: /abrir/i })[0]
    fireEvent.click(open)
    expect(open).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /borrar notificación: nueva solicitud/i }))
    expect(mockDeleteNotification).toHaveBeenCalledTimes(1)
    setupSupabase([])
    rerender(<NotificationCenter userId="user-2" />)
    await act(async () => finish())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(push).not.toHaveBeenCalled()
  })
})
