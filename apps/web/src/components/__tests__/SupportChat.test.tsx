import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SupportChat } from '../SupportChat'
import { v4 as uuid } from 'uuid'
import {
  appendSupportMessage,
  closeSupportTicket,
  createSupportIssue,
  createSupportTicket,
  getSupportAttachmentUrl,
  getSupportTicket,
  getSupportTicketHistory,
  listUserTickets,
  uploadSupportAttachment,
} from '@/app/actions/support'
import { closeIssueTicket, getPlayerIssueMessages, listIssueTicketAttachments, listPlayerIssueTickets } from '@/app/actions/admin-issues'

const socketHandlers = new Map<string, (payload: any) => void>()
const socket = {
  emit: jest.fn(),
  on: jest.fn((event: string, handler: (payload: any) => void) => {
    socketHandlers.set(event, handler)
  }),
  disconnect: jest.fn(),
}
const mockGetSession = jest.fn().mockResolvedValue({ data: { session: { access_token: 'token-player' } } })
const originalAudio = window.Audio

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => socket),
}))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(() => ({ auth: { getSession: mockGetSession } })),
}))

jest.mock('uuid', () => ({
  v4: jest.fn(() => 'uuid-ticket'),
}))

jest.mock('@/app/actions/support', () => ({
  createSupportTicket: jest.fn(),
  createSupportIssue: jest.fn(),
  appendSupportMessage: jest.fn(),
  closeSupportTicket: jest.fn(),
  listUserTickets: jest.fn(),
  getSupportTicketHistory: jest.fn(),
  uploadSupportAttachment: jest.fn(),
  getSupportAttachmentUrl: jest.fn(),
  getSupportTicket: jest.fn(),
}))

jest.mock('@/app/actions/admin-issues', () => ({
  listPlayerIssueTickets: jest.fn(),
  getPlayerIssueMessages: jest.fn(),
  listIssueTicketAttachments: jest.fn(),
  closeIssueTicket: jest.fn(),
}))

const defaultHistory = {
  data: {
    messages: [
      {
        id: 'msg-1',
        ticket_id: 'ticket-1',
        message: 'Necesito ayuda con mi mesa',
        from_admin: false,
        created_at: '2026-05-24T10:00:00.000Z',
      },
      {
        id: 'msg-2',
        ticket_id: 'ticket-1',
        message: 'Ya revisamos tu solicitud',
        from_admin: true,
        created_at: '2026-05-24T10:05:00.000Z',
      },
    ],
    attachments: [],
  },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((promiseResolve) => { resolve = promiseResolve })
  return { promise, resolve }
}

describe('SupportChat', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    socketHandlers.clear()
    Element.prototype.scrollIntoView = jest.fn()
    ;(listUserTickets as jest.Mock).mockResolvedValue({ data: [] })
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValue({ data: [] })
    ;(getPlayerIssueMessages as jest.Mock).mockResolvedValue({ data: [] })
    ;(listIssueTicketAttachments as jest.Mock).mockResolvedValue({ data: [] })
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue(defaultHistory)
    ;(getSupportTicket as jest.Mock).mockResolvedValue({ data: { status: 'pending' } })
    ;(createSupportTicket as jest.Mock).mockResolvedValue({ data: { ticket_id: 'uuid-ticket', message_id: 'msg-new' } })
    ;(createSupportIssue as jest.Mock).mockResolvedValue({ data: { ticket_id: 'issue-ticket', message_id: 'issue-message' } })
    ;(appendSupportMessage as jest.Mock).mockResolvedValue({ data: { message_id: 'msg-next', from: 'player' } })
    ;(closeSupportTicket as jest.Mock).mockResolvedValue({ data: { closed_by_role: 'player' } })
    ;(uploadSupportAttachment as jest.Mock).mockResolvedValue({
      data: { id: 'attachment-1', file_name: 'evidencia.png', storage_path: 'u/ticket-1/a.png' },
    })
    ;(getSupportAttachmentUrl as jest.Mock).mockResolvedValue({
      data: 'https://signed.test/evidencia.png',
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    Object.defineProperty(window, 'Audio', { configurable: true, writable: true, value: originalAudio })
  })

  it('abre la lista de reclamos desde una notificación de incidencia', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat', { detail: 'issues' })))
    await waitFor(() => expect(listPlayerIssueTickets).toHaveBeenCalled())
  })

  it('permite reportar un depósito no acreditado desde el centro de ayuda', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: /depósito no acreditado/i }))
    fireEvent.change(screen.getByLabelText('Referencia del movimiento'), { target: { value: 'deposit-123' } })
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'El saldo no se actualizó.' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    await waitFor(() => expect(createSupportIssue).toHaveBeenCalledWith(expect.objectContaining({
      category: 'deposit_missing',
      transactionReference: 'deposit-123',
      message: 'El saldo no se actualizó.',
    })))
  })

  it('conserva el formulario y muestra un error cuando no se puede registrar un reclamo', async () => {
    ;(createSupportIssue as jest.Mock).mockResolvedValueOnce({ error: 'No se pudo validar la referencia' })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: /depósito no acreditado/i }))
    fireEvent.change(screen.getByLabelText('Referencia del movimiento'), { target: { value: 'deposit-1' } })
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'Sigue sin acreditarse' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    expect(await screen.findByText('No se pudo validar la referencia')).toBeInTheDocument()
    expect(screen.getByLabelText('¿Qué pasó?')).toHaveValue('Sigue sin acreditarse')
  })

  it('permite revisar y cerrar un reclamo abierto del jugador', async () => {
    const issue = {
      id: 'issue-1', user_id: 'user-1', category: 'table_error', description: 'La mesa quedó bloqueada',
      transaction_reference: null, table_reference: 'room-1', occurred_at: '2026-07-16T10:00:00.000Z',
      status: 'open', resolution_notes: null, created_at: '2026-07-16T10:00:00.000Z', updated_at: '2026-07-16T10:00:00.000Z',
    }
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValue({ data: [issue] })
    ;(getPlayerIssueMessages as jest.Mock).mockResolvedValue({ data: [{ id: 'issue-message-1', ticket_id: 'issue-1', message: 'Estamos revisando la mesa.', from_admin: true, created_at: '2026-07-16T10:05:00.000Z' }] })
    ;(closeIssueTicket as jest.Mock).mockResolvedValue({ data: undefined })

    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /mis reclamos/i }))
    fireEvent.click(await screen.findByRole('button', { name: /error en mesa o partida/i }))
    await act(async () => { await Promise.resolve() })

    expect(await screen.findByText('Estamos revisando la mesa.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar caso' }))

    await waitFor(() => expect(closeIssueTicket).toHaveBeenCalledWith('issue-1'))
    expect(await screen.findByText('El caso fue cerrado por el jugador.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar caso' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    expect(await screen.findByRole('button', { name: /error en mesa o partida/i })).toBeInTheDocument()
  })

  it('mantiene las acciones ocultas para un reclamo resuelto', async () => {
    const resolvedIssue = {
      id: 'issue-2', user_id: 'user-1', category: 'deposit_missing', description: 'Depósito resuelto',
      transaction_reference: 'deposit-1', table_reference: null, occurred_at: '2026-07-16T10:00:00.000Z',
      status: 'resolved', resolution_notes: 'Acreditado', created_at: '2026-07-16T10:00:00.000Z', updated_at: '2026-07-16T10:00:00.000Z',
    }
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValue({ data: [resolvedIssue] })

    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /mis reclamos/i }))
    fireEvent.click(await screen.findByRole('button', { name: /depósito no acreditado/i }))
    await act(async () => { await Promise.resolve() })

    expect(await screen.findByText('Depósito resuelto')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar caso' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Seleccionar imagen')).not.toBeInTheDocument()
  })

  it('envía la referencia de mesa sin referencia financiera al reportar un error de juego', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: /error en mesa o partida/i }))
    fireEvent.change(screen.getByLabelText('Mesa'), { target: { value: 'room-7' } })
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'La mano no avanzó' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    await waitFor(() => expect(createSupportIssue).toHaveBeenCalledWith(expect.objectContaining({
      category: 'table_error', tableReference: 'room-7', transactionReference: undefined,
    })))
  })

  it('reporta la categoría otro sin asociar referencias financieras ni de mesa', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: /otro problema/i }))

    expect(screen.queryByLabelText('Referencia del movimiento')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Mesa')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'Necesito ayuda con otro caso' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    await waitFor(() => expect(createSupportIssue).toHaveBeenCalledWith({
      category: 'other',
      message: 'Necesito ayuda con otro caso',
      transactionReference: undefined,
      tableReference: undefined,
      occurredAt: expect.any(String),
    }))
    expect(await screen.findByText('Necesito ayuda con otro caso')).toBeInTheDocument()
    await waitFor(() => expect(getPlayerIssueMessages).toHaveBeenCalledWith('issue-ticket'))
  })

  it('carga historial y estado cuando recibe un ticket embebido', async () => {
    const { unmount } = render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    expect(await screen.findByText('Necesito ayuda con mi mesa')).toBeInTheDocument()
    expect(screen.getByText('Ya revisamos tu solicitud')).toBeInTheDocument()
    expect(getSupportTicketHistory).toHaveBeenCalledWith('ticket-1')
    expect(getSupportTicket).toHaveBeenCalledWith('ticket-1')
    expect(socket.emit).toHaveBeenCalledWith('support:join', 'ticket-1')
    unmount()
    expect(socket.emit).toHaveBeenCalledWith('support:leave', 'ticket-1')
    expect(socket.disconnect).toHaveBeenCalled()
  })

  it('muestra la lista de tickets del jugador y abre el historial seleccionado', async () => {
    ;(listUserTickets as jest.Mock).mockResolvedValue({
      data: [
        {
          id: 'ticket-1',
          last_message_preview: 'Consulta sobre deposito pendiente',
          created_at: '2026-05-24T10:00:00.000Z',
          status: 'attended',
        },
      ],
    })

    render(<SupportChat userId="user-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })

    expect(await screen.findByText(/Consulta sobre deposito/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /consulta sobre deposito/i }))

    expect(await screen.findByText('Necesito ayuda con mi mesa')).toBeInTheDocument()
    expect(getSupportTicketHistory).toHaveBeenCalledWith('ticket-1')
  })

  it('abre tickets archivados desde la lista sin habilitar nuevas respuestas', async () => {
    ;(listUserTickets as jest.Mock).mockResolvedValue({
      data: [{
        id: 'ticket-final',
        last_message_preview: 'Consulta ya archivada',
        created_at: '2026-05-24T10:00:00.000Z',
        status: 'finalized',
      }],
    })
    ;(getSupportTicket as jest.Mock).mockResolvedValue({ data: { status: 'finalized' } })

    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /consulta ya archivada/i }))

    await screen.findByText('Necesito ayuda con mi mesa')
    expect(await screen.findByText('Consulta finalizada')).toBeInTheDocument()
    expect(screen.queryByLabelText('Mensaje para soporte')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /nueva consulta/i })).toBeInTheDocument()
  })

  it('crea un ticket con el primer mensaje del jugador', async () => {
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })

    render(<SupportChat userId="user-1" embedded />)

    fireEvent.change(screen.getByPlaceholderText('Escribe tu consulta...'), {
      target: { value: 'Tengo un problema con la recarga' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => {
      expect(createSupportTicket).toHaveBeenCalledWith('user-1', 'Tengo un problema con la recarga')
    })
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-created', {
      ticketId: 'user-1',
      userId: 'user-1',
      username: 'Usuario',
      preview: 'Tengo un problema con la recarga',
    })
    expect(screen.getByText('Tengo un problema con la recarga')).toBeInTheDocument()
  })

  it('agrega mensajes posteriores y emite eventos compatibles', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(screen.getByPlaceholderText('Escribe tu consulta...'), {
      target: { value: 'Gracias por responder' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => {
      expect(appendSupportMessage).toHaveBeenCalledWith('ticket-1', 'Gracias por responder')
    })
    expect(socket.emit).toHaveBeenCalledWith(
      'support:message-created',
      expect.objectContaining({ ticketId: 'ticket-1', message: 'Gracias por responder', from: 'player' })
    )
  })

  it('evita duplicar mensajes mientras el envío anterior sigue pendiente', async () => {
    const pendingAppend = deferred<{ data: { message_id: string; from: 'player' } }>()
    ;(appendSupportMessage as jest.Mock).mockReturnValueOnce(pendingAppend.promise)
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    const input = screen.getByPlaceholderText('Escribe tu consulta...')
    fireEvent.change(input, { target: { value: 'Enviar una sola vez' } })
    const form = input.closest('form')!
    fireEvent.submit(form)
    fireEvent.submit(form)

    expect(appendSupportMessage).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('Enviar una sola vez')).toHaveLength(1)
    expect(input).toBeDisabled()

    pendingAppend.resolve({ data: { message_id: 'msg-pending', from: 'player' } })
    await waitFor(() => expect(input).toBeEnabled())
  })

  it('incorpora mensajes entrantes del socket del ticket activo', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    await act(async () => {
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1',
        messageId: 'socket-msg',
        message: 'Mensaje nuevo de soporte',
        from: 'admin',
        timestamp: '2026-05-24T10:10:00.000Z',
      })
    })

    expect(screen.getByText('Mensaje nuevo de soporte')).toBeInTheDocument()
  })

  it('incorpora para admin mensajes player modernos sin duplicar los propios', async () => {
    render(<SupportChat userId="user-1" embedded isAdmin ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    await act(async () => {
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1', messageId: 'player-msg', message: 'Respuesta del jugador',
        from: 'player', timestamp: '2026-05-24T10:10:00.000Z',
      })
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1', messageId: 'admin-msg', message: 'Eco del administrador',
        from: 'admin', timestamp: '2026-05-24T10:11:00.000Z',
      })
    })

    expect(screen.getByText('Respuesta del jugador')).toBeInTheDocument()
    expect(screen.queryByText('Eco del administrador')).not.toBeInTheDocument()
  })

  it('ignora mensajes propios y notifica mensajes remotos cuando el chat flotante está cerrado', async () => {
    const play = jest.fn(() => Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError')))
    const audioMock = jest.fn(() => ({ volume: 0, play }))
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    Object.defineProperty(window, 'Audio', { configurable: true, value: audioMock })

    render(<SupportChat userId="user-1" ticketId="ticket-1" />)

    await waitFor(() => expect(socketHandlers.has('support:message-created')).toBe(true))

    await act(async () => {
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1',
        messageId: 'own-msg',
        message: 'Mensaje propio optimista',
        from: 'player',
        timestamp: '2026-05-24T10:10:00.000Z',
      })
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1',
        messageId: 'remote-msg',
        message: 'Respuesta remota',
        from: 'admin',
        timestamp: '2026-05-24T10:11:00.000Z',
      })
    })

    expect(audioMock).toHaveBeenCalledWith('/sounds/notification.mp3')
    expect(play).toHaveBeenCalled()
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'support-notification' }))
  })

  it('actualiza estado con eventos de ticket finalizado y atendido', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    await act(async () => {
      socketHandlers.get('support:ticket-attended')?.({ ticketId: 'ticket-1' })
      socketHandlers.get('support:ticket-finalized')?.({ ticketId: 'ticket-1', closedByRole: 'admin' })
    })

    expect(screen.getByText('Chat finalizado')).toBeInTheDocument()
  })

  it('no registra listeners de eventos legacy de soporte', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')

    expect(socketHandlers.has('support:incoming')).toBe(false)
    expect(socketHandlers.has('support:message')).toBe(false)
    expect(socketHandlers.has('support:resolved')).toBe(false)
  })

  it('sube adjuntos y muestra el mensaje de archivo', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['img'], 'evidencia.png', { type: 'image/png' })

    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(uploadSupportAttachment).toHaveBeenCalledWith('ticket-1', expect.any(FormData))
    })
    await waitFor(() => expect(screen.getByText('📎 evidencia.png')).toBeInTheDocument())
    expect(socket.emit).toHaveBeenCalledWith('support:attachment-added', {
      ticketId: 'ticket-1',
      fileName: 'evidencia.png',
      mimeType: 'image/png',
    })
  })

  it('muestra adjuntos persistidos del historial y los abre en una ventana abierta en el clic', async () => {
    const popup = { opener: window, location: { href: '' }, close: jest.fn() }
    const openSpy = jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({
      data: {
        messages: defaultHistory.data.messages,
        attachments: [{
          id: 'att-persisted',
          ticket_id: 'ticket-1',
          message_id: null,
          uploaded_by: 'user-1',
          storage_path: 'user-1/ticket-1/proof.png',
          file_name: 'comprobante.png',
          mime_type: 'image/png',
          size_bytes: 1024,
          created_at: '2026-05-24T10:02:00.000Z',
        }],
      },
    })

    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    const attachmentBtn = await screen.findByRole('button', { name: '📎 comprobante.png' })
    fireEvent.click(attachmentBtn)

    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(popup.opener).toBeNull()
    await waitFor(() => expect(getSupportAttachmentUrl).toHaveBeenCalledWith('user-1/ticket-1/proof.png'))
    expect(popup.location.href).toBe('https://signed.test/evidencia.png')
    expect(popup.close).not.toHaveBeenCalled()
  })

  it('cierra la ventana y muestra error accesible si falla la firma de un adjunto en vista jugador', async () => {
    const popup = { opener: window, location: { href: '' }, close: jest.fn() }
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    ;(getSupportAttachmentUrl as jest.Mock).mockResolvedValueOnce({ error: 'No se pudo generar la URL del adjunto' })
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({
      data: {
        messages: defaultHistory.data.messages,
        attachments: [{
          id: 'att-player',
          ticket_id: 'ticket-1',
          message_id: null,
          uploaded_by: 'user-1',
          storage_path: 'user-1/ticket-1/recibo.pdf',
          file_name: 'recibo.pdf',
          mime_type: 'application/pdf',
          size_bytes: 2048,
          created_at: '2026-05-24T10:02:00.000Z',
        }],
      },
    })

    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))

    const attachmentBtn = await screen.findByRole('button', { name: '📎 recibo.pdf' })
    fireEvent.click(attachmentBtn)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo generar la URL del adjunto')
    expect(popup.close).toHaveBeenCalledTimes(1)
  })

  it('muestra error de adjunto como mensaje de sistema', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(uploadSupportAttachment as jest.Mock).mockResolvedValueOnce({ error: 'Archivo demasiado grande' })
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    fireEvent.change(fileInput, {
      target: { files: [new File(['pdf'], 'reclamo.pdf', { type: 'application/pdf' })] },
    })

    expect(await screen.findByText('Error: Archivo demasiado grande')).toBeInTheDocument()
    consoleError.mockRestore()
  })

  it('abre el chat flotante por evento global y permite cerrar la consulta', async () => {
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })

    expect(await screen.findByText('Necesito ayuda con mi mesa')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cerrar consulta/i }))

    await waitFor(() => {
      expect(closeSupportTicket).toHaveBeenCalledWith('ticket-1')
    })
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-finalized', {
      ticketId: 'ticket-1',
      closedByRole: 'player',
    })
    expect(screen.getByText('Consulta finalizada')).toBeInTheDocument()
  })

  it('muestra error al cerrar consulta si la accion falla', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(closeSupportTicket as jest.Mock).mockResolvedValueOnce({ error: 'No se pudo cerrar' })
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.click(screen.getByRole('button', { name: /cerrar consulta/i }))

    await waitFor(() => expect(consoleError).toHaveBeenCalledWith('Error closing ticket:', 'No se pudo cerrar'))
    expect(screen.queryByText('Consulta finalizada')).not.toBeInTheDocument()
  })

  it('abre tickets desde la lista con el botón accesible', async () => {
    ;(listUserTickets as jest.Mock).mockResolvedValue({
      data: [
        {
          id: 'ticket-1',
          last_message_preview: 'Consulta con teclado',
          created_at: '2026-05-24T10:00:00.000Z',
          status: 'pending',
        },
      ],
    })

    render(<SupportChat userId="user-1" />)
    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })

    const ticket = await screen.findByRole('button', { name: /consulta con teclado/i })
    fireEvent.click(ticket)

    expect(await screen.findByText('Necesito ayuda con mi mesa')).toBeInTheDocument()
  })

  it('cierra el chat flotante con el boton X', async () => {
    render(<SupportChat userId="user-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    expect(await screen.findByRole('heading', { name: 'Soporte' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar soporte' }))

    expect(screen.queryByRole('heading', { name: 'Soporte' })).not.toBeInTheDocument()
  })

  it('crea una consulta desde el chat flotante no embebido', async () => {
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    render(<SupportChat userId="user-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    fireEvent.click(await screen.findByRole('button', { name: /nueva consulta/i }))
    const input = screen.getByLabelText('Mensaje para soporte')
    fireEvent.change(input, {
      target: { value: 'Consulta desde flotante' },
    })
    fireEvent.submit(input.closest('form')!)

    await waitFor(() => expect(createSupportTicket).toHaveBeenCalledWith('uuid-ticket', 'Consulta desde flotante'))
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-created', expect.objectContaining({
      ticketId: 'uuid-ticket',
      preview: 'Consulta desde flotante',
    }))
  })

  it('abre el selector de archivos desde el boton de adjuntar', async () => {
    const clickSpy = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)

    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.click(screen.getByTitle('Adjuntar archivo'))

    expect(clickSpy).toHaveBeenCalled()
  })

  it('inicia un nuevo ticket desde la lista flotante y desde un chat embebido finalizado', async () => {
    ;(getSupportTicket as jest.Mock).mockResolvedValue({ data: { status: 'finalized' } })
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    const { rerender } = render(<SupportChat userId="user-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    fireEvent.click(await screen.findByRole('button', { name: /nueva consulta/i }))
    expect(screen.getByText(/en qué te ayudamos/i)).toBeInTheDocument()

    rerender(<SupportChat userId="user-1" embedded ticketId="ticket-final" />)
    expect(await screen.findByText('Chat finalizado')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /iniciar nueva consulta/i }))
    expect(screen.getByPlaceholderText('Escribe tu consulta...')).toBeEnabled()
  })

  it('inicia nueva solicitud desde el chat flotante finalizado', async () => {
    ;(getSupportTicket as jest.Mock).mockImplementation((ticketId: string) => Promise.resolve(
      ticketId === 'ticket-1' ? { data: { status: 'finalized' } } : { data: null }
    ))
    ;(getSupportTicketHistory as jest.Mock).mockImplementation((ticketId: string) => Promise.resolve(
      ticketId === 'ticket-1' ? defaultHistory : { data: { messages: [], attachments: [] } }
    ))
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    expect(await screen.findByText('Consulta finalizada')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /nueva consulta/i }))

    await waitFor(() => {
      expect(getSupportTicketHistory).toHaveBeenCalledWith('uuid-ticket')
      expect(getSupportTicket).toHaveBeenCalledWith('uuid-ticket')
    })
    expect(screen.getByText(/en qué te ayudamos/i)).toBeInTheDocument()
  })

  it('respuesta admin a ticket pendiente lo marca como atendido y emite legacy reply', async () => {
    ;(appendSupportMessage as jest.Mock).mockResolvedValue({ data: { message_id: 'admin-msg', from: 'admin' } })
    render(<SupportChat userId="user-1" embedded isAdmin ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(screen.getByPlaceholderText('Responder al usuario...'), {
      target: { value: 'Te ayudo ahora' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => expect(appendSupportMessage).toHaveBeenCalledWith('ticket-1', 'Te ayudo ahora'))
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-attended', { ticketId: 'ticket-1' })
  })

  it('recupera el borrador y vuelve a crear el ticket si falló el primer envío', async () => {
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    ;(createSupportTicket as jest.Mock).mockResolvedValueOnce({ error: 'DB caída' })

    render(<SupportChat userId="user-1" embedded />)
    fireEvent.change(screen.getByPlaceholderText('Escribe tu consulta...'), {
      target: { value: 'Tengo un problema' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => expect(createSupportTicket).toHaveBeenCalledWith('user-1', 'Tengo un problema'))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar el envío')
    expect(screen.getByPlaceholderText('Escribe tu consulta...')).toHaveValue('Tengo un problema')
    expect(screen.queryByText('Tengo un problema')).not.toBeInTheDocument()
    expect(socket.emit).not.toHaveBeenCalledWith('support:ticket-created', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await waitFor(() => expect(createSupportTicket).toHaveBeenCalledTimes(2))
    expect(appendSupportMessage).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('no emite message-created cuando appendSupportMessage falla en mensaje posterior', async () => {
    ;(appendSupportMessage as jest.Mock).mockResolvedValueOnce({ error: 'RPC caída' })

    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(screen.getByPlaceholderText('Escribe tu consulta...'), {
      target: { value: 'Segundo mensaje' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => expect(appendSupportMessage).toHaveBeenCalledWith('ticket-1', 'Segundo mensaje'))
    expect(socket.emit).not.toHaveBeenCalledWith('support:message-created', expect.objectContaining({ message: 'Segundo mensaje' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar el envío')
    expect(screen.getByPlaceholderText('Escribe tu consulta...')).toHaveValue('Segundo mensaje')
    expect(screen.queryByText('Segundo mensaje')).not.toBeInTheDocument()
  })

  it('ignora mensajes socket de otros tickets', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')

    await act(async () => {
      socketHandlers.get('support:message-created')?.({
        ticketId: 'other-ticket',
        messageId: 'msg-other',
        message: 'Mensaje de otro ticket',
        from: 'admin',
        timestamp: '2026-05-24T10:12:00.000Z',
      })
    })

    expect(screen.queryByText('Mensaje de otro ticket')).not.toBeInTheDocument()
  })

  it('usa fallback de uuid y Date.now cuando el socket no envia messageId ni timestamp', async () => {
    ;(uuid as jest.Mock).mockReturnValueOnce('fallback-uuid')

    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')

    await act(async () => {
      socketHandlers.get('support:message-created')?.({
        ticketId: 'ticket-1',
        message: 'Sin IDs',
        from: 'admin',
      })
    })

    expect(screen.getByText('Sin IDs')).toBeInTheDocument()
    expect(screen.getByText('Sin IDs').closest('div')?.parentElement).toBeInTheDocument()
  })

  it('no registra el relay legacy de notificaciones', async () => {
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    await waitFor(() => expect(socketHandlers.has('support:message-created')).toBe(true))
    expect(socketHandlers.has('support:message')).toBe(false)
  })

  it('no procesa adjuntos sin archivo o sin ticketId activo', async () => {
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    ;(getSupportTicket as jest.Mock).mockResolvedValue({ data: { status: 'pending' } })

    render(<SupportChat userId="user-1" embedded />)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [] } })

    await waitFor(() => {
      expect(uploadSupportAttachment).not.toHaveBeenCalled()
    })
  })

  it('no cierra un ticket finalizado', async () => {
    ;(getSupportTicket as jest.Mock).mockResolvedValue({ data: { status: 'finalized' } })

    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })

    await screen.findByText('Consulta finalizada')
    // No hay botón de cerrar consulta visible porque está finalizado
    expect(screen.queryByRole('button', { name: /cerrar consulta/i })).not.toBeInTheDocument()
    expect(closeSupportTicket).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('no envia mensaje cuando input esta vacio o esta enviando', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    const submitBtn = screen.getByRole('button', { name: 'Enviar' })
    expect(submitBtn).toBeDisabled()
  })

  it('maneja preview de ticket largo con elipsis y preview nulo con fallback', async () => {
    ;(listUserTickets as jest.Mock).mockResolvedValue({
      data: [
        {
          id: 'ticket-long',
          last_message_preview: 'x'.repeat(50),
          created_at: '2026-05-24T10:00:00.000Z',
          status: 'pending',
        },
        {
          id: 'ticket-null',
          last_message_preview: null,
          created_at: '2026-06-01T10:00:00.000Z',
          status: 'attended',
        },
      ],
    })

    render(<SupportChat userId="user-1" />)
    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })

    // Ticket con preview largo (>30 chars) muestra elipsis
    expect(await screen.findByText(/x{30}\.\.\./i)).toBeInTheDocument()
    // Ticket con preview nulo usa fallback "Consulta" y muestra su fecha
    expect(screen.getByText('6/1/2026')).toBeInTheDocument()
  })
})
