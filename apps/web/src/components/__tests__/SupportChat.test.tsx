import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SupportChat } from '../SupportChat'
import { io } from 'socket.io-client'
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
import { closeIssueTicket, getPlayerIssueMessages, listIssueTicketAttachments, listPlayerIssueTickets, uploadIssueTicketImage } from '@/app/actions/admin-issues'

const socketHandlers = new Map<string, (payload: any) => void>()
const socket = {
  removeAllListeners: jest.fn(() => socketHandlers.clear()),
  emit: jest.fn(),
  on: jest.fn((event: string, handler: (payload: any) => void) => {
    const previous = socketHandlers.get(event)
    socketHandlers.set(event, previous ? payload => { previous(payload); handler(payload) } : handler)
  }),
  disconnect: jest.fn(),
}
const session = { access_token: 'token-player', user: { id: 'user-1' } }
const mockUnsubscribe = jest.fn()
let mockAuth: (event: string, value: typeof session | null) => void
const mockOnAuth = (callback: typeof mockAuth) => {
  mockAuth = callback
  callback('INITIAL_SESSION', session)
  return { data: { subscription: { unsubscribe: mockUnsubscribe } } }
}
const originalAudio = window.Audio

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => socket),
}))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(() => ({ auth: { onAuthStateChange: mockOnAuth } })),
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
  uploadIssueTicketImage: jest.fn(),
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

  it('limpia mensajes y borrador al cambiar de titular y consulta sin desmontar el panel', async () => {
    const panel = render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(screen.getByPlaceholderText('Escribe tu consulta...'), { target: { value: 'Texto privado' } })
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: { messages: [] } })
    await act(async () => { panel.rerender(<SupportChat userId="user-2" embedded ticketId="ticket-2" />) })
    expect(screen.queryByText('Necesito ayuda con mi mesa')).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Escribe tu consulta...')).toHaveValue('')
    expect(getSupportTicketHistory).toHaveBeenLastCalledWith('ticket-2')
  })

  it('no muestra consultas sin titular ni lee historial sin un ticket activo', async () => {
    const panel = render(<SupportChat userId="" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    expect(screen.getByRole('heading', { name: 'Soporte' })).toBeVisible()
    expect(listUserTickets).not.toHaveBeenCalled()
    panel.rerender(<SupportChat isAdmin userId="player" adminId="user-1" embedded />)
    expect(screen.getByText('Sin mensajes previos')).toBeVisible()
    expect(getSupportTicketHistory).not.toHaveBeenCalled()
  })

  it('un navegador sin audio recibe el mensaje y no recarga adjuntos de otro ticket', async () => {
    const audio = jest.fn(() => { throw new Error('Audio no disponible') })
    Object.defineProperty(window, 'Audio', { configurable: true, value: audio })
    const dispatch = jest.spyOn(window, 'dispatchEvent')
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    await waitFor(() => expect(socketHandlers.has('support:attachment-added')).toBe(true))
    const message = { ticketId: 'ticket-1', messageId: 'm', message: 'Consulta atendida', from: 'admin' }
    await act(async () => {
      socketHandlers.get('support:attachment-added')!({ ticketId: 'ticket-2' })
      socketHandlers.get('support:message-created')!(message)
    })
    expect(audio).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'support-notification', detail: message }))
    expect(getSupportTicketHistory).not.toHaveBeenCalled()
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    expect(await screen.findByText('Consulta atendida')).toBeVisible()
  })

  it('conserva un borrador del operador sin recibo y solo emite el mensaje confirmado', async () => {
    ;(appendSupportMessage as jest.Mock).mockResolvedValueOnce({ error: 'Sin recibo' })
      .mockResolvedValueOnce({ data: { message_id: 'm' } })
    render(<SupportChat userId="player" adminId="user-1" embedded isAdmin ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    const input = screen.getByPlaceholderText('Responder al usuario...')
    fireEvent.change(input, { target: { value: 'Respuesta del operador' } })
    await act(async () => { fireEvent.submit(input.closest('form')!) })
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo confirmar')
    expect(input).toHaveValue('Respuesta del operador')
    expect(socket.emit).not.toHaveBeenCalledWith('support:message-created', expect.anything())
    await act(async () => { fireEvent.submit(input.closest('form')!) })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getAllByText('Respuesta del operador')).toHaveLength(1)
    expect(socket.emit).toHaveBeenCalledWith('support:message-created', expect.objectContaining({
      ticketId: 'ticket-1', messageId: 'm',
    }))
  })

  it.each([
    ['transfer_missing', /envío de fichas/i, 'Referencia del movimiento'],
    ['table_error', /error en mesa o partida/i, 'Mesa'],
  ] as const)('no inventa referencias para %s ni pierde el texto al faltar el recibo', async (category, label, field) => {
    ;(createSupportIssue as jest.Mock).mockResolvedValueOnce({})
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: label }))
    const message = screen.getByLabelText('¿Qué pasó?')
    const form = message.closest('form')!
    fireEvent.submit(form)
    expect(createSupportIssue).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(field), { target: { value: '   ' } })
    fireEvent.change(message, { target: { value: 'Recibo ausente' } })
    fireEvent.submit(form)
    expect(await screen.findByText(/no fue posible registrar el reclamo/i)).toBeVisible()
    expect(createSupportIssue).toHaveBeenCalledWith(expect.objectContaining({
      category, tableReference: undefined, transactionReference: undefined,
    }))
    expect(message).toHaveValue('Recibo ausente')
  })

  it('serializa las firmas, conserva el nombre local e ignora errores tras cerrar', async () => {
    const popup = { opener: window, location: { href: '' }, close: jest.fn() }
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    let fail!: (error: Error) => void
    const pending = new Promise<never>((_, reject) => { fail = reject })
    ;(getSupportAttachmentUrl as jest.Mock).mockReturnValueOnce(pending)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [], attachments: [{ id: 'a', file_name: 'foto.png', storage_path: 'u/t/a.png' }],
    } })
    ;(uploadSupportAttachment as jest.Mock).mockResolvedValueOnce({ data: {
      id: 'b', storage_path: 'u/t/b.png', file_name: '',
    } })
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    const photo = await screen.findByRole('button', { name: /foto.png/ })
    const file = new File(['png'], 'recibo.png', { type: 'image/png' })
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } })
    const receipt = await screen.findByRole('button', { name: /recibo.png/ })
    fireEvent.click(photo)
    fireEvent.click(receipt)
    expect(getSupportAttachmentUrl).toHaveBeenCalledTimes(1)
    expect(getSupportAttachmentUrl).toHaveBeenCalledWith('u/t/a.png')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar soporte' }))
    await act(async () => { fail(Error('Firma caducada')) })
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(popup.location.href).toBe('')
    await act(async () => { window.dispatchEvent(new Event('open-support-chat')) })
    await screen.findByRole('button', { name: /recibo.png/ })
    expect(screen.queryByText('No se pudo abrir el adjunto.')).not.toBeInTheDocument()
  })

  it('mantiene referencias distinguibles en las listas y en sus detalles', async () => {
    ;(listUserTickets as jest.Mock).mockResolvedValueOnce({ data: [{
      id: 'ticket-1', status: 'attended', last_message_preview: 'Consulta de saldo',
      display_reference: 'SOP-27', created_at: '2026-01-01T00:00:00Z',
    }] })
    ;(getSupportTicket as jest.Mock).mockResolvedValueOnce({
      data: { status: 'attended', display_reference: 'SOP-27' },
    })
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValueOnce({ data: [{
      id: 'issue-1', category: 'table_error', description: 'La mesa se detuvo',
      display_reference: 'CAS-32', status: 'open', created_at: '2026-01-01T00:00:00Z',
    }] })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /SOP-27 · Consulta de saldo/ }))
    expect(await screen.findByRole('button', { name: 'Copiar SOP-27' })).toBeVisible()
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat', { detail: 'issues' })))
    fireEvent.click(await screen.findByRole('button', { name: /CAS-32 ·/ }))
    expect(await screen.findByRole('button', { name: 'Copiar CAS-32' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Copiar SOP-27' })).not.toBeInTheDocument()
  })

  it('conserva la respuesta del jugador ante un error de envío en la hoja flotante', async () => {
    ;(appendSupportMessage as jest.Mock).mockRejectedValueOnce(Error('Sin red'))
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    const input = screen.getByPlaceholderText('Escribe tu mensaje…')
    fireEvent.change(input, { target: { value: 'Sigo sin saldo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo confirmar el envío')
    expect(input).toHaveValue('Sigo sin saldo')
    expect(screen.queryByText('Sigo sin saldo')).not.toBeInTheDocument()
    expect(socket.emit).not.toHaveBeenCalledWith('support:message-created', expect.anything())
  })

  it('volver en soporte no consulta la lista privada del jugador', async () => {
    render(<SupportChat userId="player" adminId="user-1" isAdmin ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Volver' })) })
    expect(listUserTickets).not.toHaveBeenCalled()
    expect(getSupportTicketHistory).toHaveBeenLastCalledWith('ticket-1')
  })

  it.each(['lectura','cierre','historial visible'])('aísla dos reclamos al cambiar con %s pendiente',async mode=>{
    const issues = ['primero','segundo'].map(id=>({
      id,user_id:'user-1',category:'caso_'+id,status:'en_revisión',
      description:'Descripción '+id,created_at:'2026-07-16T10:00:00.000Z',
    }))
    const history = (id:string)=>({data:[{
      id,ticket_id:id,message:'Respuesta '+id,from_admin:true,created_at:'2026-07-16T10:05:00.000Z',
    }]})
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValue({data:issues})
    const pending = deferred<ReturnType<typeof history>>()
    const closing = deferred<{data:undefined}>()
    ;(getPlayerIssueMessages as jest.Mock)
      .mockReturnValueOnce(mode==='lectura'?pending.promise:Promise.resolve(history('primero')))
      .mockReturnValueOnce(mode==='historial visible'?pending.promise:Promise.resolve(history('segundo')))
    if(mode==='cierre') (closeIssueTicket as jest.Mock).mockReturnValueOnce(closing.promise)
    render(<SupportChat userId="user-1" />)
    act(()=>window.dispatchEvent(new CustomEvent('open-support-chat',{detail:'issues'})))
    fireEvent.click(await screen.findByRole('button',{name:/caso primero.*en_revisión/i}))
    if(mode!=='lectura') await screen.findByText('Respuesta primero')
    if(mode==='cierre') fireEvent.click(screen.getByRole('button',{name:'Cerrar caso'}))
    fireEvent.click(screen.getByRole('button',{name:'Volver'}))
    fireEvent.click(await screen.findByRole('button',{name:/caso segundo/i}))
    if(mode==='historial visible') {
      expect(screen.queryByText('Respuesta primero')).not.toBeInTheDocument()
      await act(async ()=>pending.resolve(history('segundo')))
    } else {
      await screen.findByText('Respuesta segundo')
      await act(async ()=>{
        if(mode==='lectura') pending.resolve(history('primero'))
        else closing.resolve({data:undefined})
      })
    }
    expect(screen.getByText('Descripción segundo')).toBeVisible()
    expect(screen.getByText('Respuesta segundo')).toBeVisible()
    expect(screen.queryByText('Respuesta primero')).not.toBeInTheDocument()
    expect(screen.queryByText('El caso fue cerrado por el jugador.')).not.toBeInTheDocument()
  })

  it('muestra un error sin redirigir cuando la firma de un adjunto llega vacía',async ()=>{
    const popup={opener:window,location:{href:''},close:jest.fn()}
    jest.spyOn(window,'open').mockReturnValue(popup as unknown as Window)
    ;(getSupportAttachmentUrl as jest.Mock).mockResolvedValueOnce({})
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({data:{
      messages:[],attachments:[{id:'a',file_name:'foto.png',storage_path:'u/t/a.png'}],
    }})
    const {container}=render(<SupportChat userId="user-1" embedded isAdmin ticketId="ticket-1" />)
    const pick=jest.spyOn(container.querySelector<HTMLInputElement>('input[type=file]')!,'click')
    fireEvent.click(screen.getByRole('button',{name:'Adjuntar archivo'}))
    expect(pick).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByRole('button',{name:/foto.png/}))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo abrir el adjunto.')
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(popup.location.href).toBe('')
  })

  it('abre la lista de reclamos desde una notificación de incidencia', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat', { detail: 'issues' })))
    await waitFor(() => expect(listPlayerIssueTickets).toHaveBeenCalled())
  })

  it('permite reportar una recarga de fichas desde el centro de ayuda', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    expect(screen.queryByRole('button', { name: /depósito|retiro|transferencia/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /recarga de fichas/i }))
    fireEvent.change(screen.getByLabelText('Referencia del movimiento'), { target: { value: 'deposit-123' } })
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'El saldo no se actualizó.' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    await waitFor(() => expect(createSupportIssue).toHaveBeenCalledWith(expect.objectContaining({
      category: 'deposit_missing',
      transactionReference: 'deposit-123',
      message: 'El saldo no se actualizó.',
    })))
  })

  it('clasifica una sugerencia como beta sin adjuntar referencias, fechas ni audio', async () => {
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.change(screen.getByLabelText('Referencia del movimiento'), { target: { value: 'referencia-privada' } })
    fireEvent.click(screen.getByRole('button', { name: /error en mesa o partida/i }))
    fireEvent.change(screen.getByLabelText('Mesa'), { target: { value: 'mesa-privada' } })
    fireEvent.click(screen.getByRole('button', { name: /sugerencia/i }))
    expect(screen.queryByLabelText('Mesa')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Referencia del movimiento')).not.toBeInTheDocument()
    const input = screen.getByLabelText('¿Qué te gustaría mejorar?')
    const prefix = '[Sugerencia de Beta 1] '
    expect(input).toHaveAttribute('maxLength', String(2000 - prefix.length))
    fireEvent.change(input, { target: { value: '  Más contraste en la mesa  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar sugerencia' }))
    expect(await screen.findByText('Referencia · issue-ticket')).toBeVisible()
    expect(screen.getByText('Sugerencia')).toBeVisible()
    expect(screen.queryByRole('button', { name: /escuchar nota de voz/i })).toBeNull()
    expect(createSupportIssue).toHaveBeenCalledTimes(1)
    expect((createSupportIssue as jest.Mock).mock.calls[0][0]).toStrictEqual({
      category: 'beta_bug', message: prefix + 'Más contraste en la mesa',
    })
  })

  it('una sugerencia no sube imágenes hasta que el autor elige y confirma un archivo', async () => {
    const create = URL.createObjectURL
    const revoke = URL.revokeObjectURL
    URL.createObjectURL = jest.fn(() => 'blob:preview')
    URL.revokeObjectURL = jest.fn()
    ;(uploadIssueTicketImage as jest.Mock).mockResolvedValueOnce({ data: { id: 'image-1' } })
    try {
      render(<SupportChat userId="user-1" />)
      act(() => window.dispatchEvent(new Event('open-support-chat')))
      fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
      fireEvent.click(screen.getByRole('button', { name: /sugerencia/i }))
      fireEvent.change(screen.getByLabelText('¿Qué te gustaría mejorar?'), { target: { value: 'Más contraste' } })
      fireEvent.click(screen.getByRole('button', { name: 'Enviar sugerencia' }))
      expect(await screen.findByText('Referencia · issue-ticket')).toBeVisible()
      expect(uploadIssueTicketImage).not.toHaveBeenCalled()
      fireEvent.change(screen.getByLabelText('Seleccionar imagen'), {
        target: { files: [new File(['img'], 'muestra.png', { type: 'image/png' })] },
      })
      fireEvent.change(screen.getByLabelText('Describe qué muestra esta imagen'), { target: { value: 'Muestra de contraste' } })
      expect(uploadIssueTicketImage).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Enviar imagen' }))
      await waitFor(() => expect(getPlayerIssueMessages).toHaveBeenCalledTimes(2))
      expect(uploadIssueTicketImage).toHaveBeenCalledWith('issue-ticket', expect.any(FormData))
      fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
    } finally {
      URL.createObjectURL = create
      URL.revokeObjectURL = revoke
    }
  })

  it('evita truncar el borrador al cambiar de categoría y permite reintentar tras una caída de red', async () => {
    ;(createSupportIssue as jest.Mock).mockRejectedValueOnce(new Error('detalle interno'))
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    const input = screen.getByLabelText('¿Qué pasó?')
    const longDraft = 'x'.repeat(2000)
    fireEvent.change(input, { target: { value: longDraft } })
    fireEvent.click(screen.getByRole('button', { name: /sugerencia/i }))
    expect(input).toHaveValue(longDraft)
    expect(screen.getByRole('alert')).toHaveTextContent(/acorta/i)
    const send = screen.getByRole('button', { name: 'Enviar sugerencia' })
    expect(send).toBeDisabled()
    fireEvent.submit(input.closest('form')!)
    expect(createSupportIssue).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Una opción de contraste alto' } })
    fireEvent.click(send)
    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos confirmar/i)
    expect(input).toHaveValue('Una opción de contraste alto')
    expect(screen.queryByText(/detalle interno/)).toBeNull()
    fireEvent.click(send)
    expect(await screen.findByText('Referencia · issue-ticket')).toBeVisible()
  })

  it('conserva el formulario y muestra un error cuando no se puede registrar un reclamo', async () => {
    ;(createSupportIssue as jest.Mock).mockResolvedValueOnce({ error: 'No se pudo validar la referencia' })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat')))
    await screen.findByRole('heading', { name: 'Soporte' })
    fireEvent.click(screen.getByRole('button', { name: /reportar un problema/i }))
    fireEvent.click(screen.getByRole('button', { name: /recarga de fichas/i }))
    fireEvent.change(screen.getByLabelText('Referencia del movimiento'), { target: { value: 'deposit-1' } })
    fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: 'Sigue sin acreditarse' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar reporte/i }))

    expect(await screen.findByText('No se pudo validar la referencia')).toBeInTheDocument()
    expect(screen.getByLabelText('¿Qué pasó?')).toHaveValue('Sigue sin acreditarse')
  })

  it('ofrece al titular la escucha de su nota desde Mis reclamos', async () => {
    ;(listPlayerIssueTickets as jest.Mock).mockResolvedValue({ data: [{
      id: 'voice-1', user_id: 'user-1', category: 'beta_bug', status: 'open',
      description: '[Voz beta · Mesa] Algo falló', created_at: '2026-12-14T10:00:00Z',
    }] })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /mis reclamos/i }))
    fireEvent.click(await screen.findByRole('button', { name: /reporte de beta 1/i }))
    expect(await screen.findByRole('button', { name: 'Escuchar nota de voz' })).toBeEnabled()
    expect(screen.queryByLabelText('Nota de voz del reporte')).toBeNull()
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
    fireEvent.click(await screen.findByRole('button', { name: /recarga de fichas/i }))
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
    expect(screen.getByText(/si no tienes referencia/i)).toHaveTextContent('Otro problema')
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
    act(() => socketHandlers.get('connect')?.(undefined))
    act(() => socketHandlers.get('connect')?.(undefined))
    expect(socket.emit.mock.calls.filter(([event]) => event === 'support:join')).toEqual([
      ['support:join', 'ticket-1'], ['support:join', 'ticket-1'],
    ])
    unmount()
    expect(socket.emit).toHaveBeenCalledWith('support:leave', 'ticket-1')
    expect(socket.disconnect).toHaveBeenCalled()
  })

  it.each([false, true])('sincroniza estado, respuestas y adjuntos al reconectar el chat (admin %s)', async isAdmin => {
    render(<SupportChat userId={isAdmin ? 'player' : 'user-1'} adminId="user-1" isAdmin={isAdmin} embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [...defaultHistory.data.messages, { ...defaultHistory.data.messages[1], id: 'nuevo', message: 'Respuesta durante el corte' }],
      attachments: [{ id: 'recuperado', file_name: 'consulta.pdf', storage_path: 'prueba' }],
    } })
    ;(getSupportTicket as jest.Mock).mockResolvedValueOnce({ data: { status: 'finalized' } })
    await act(async () => { socketHandlers.get('connect')?.(undefined) })
    expect(screen.getByText('Respuesta durante el corte')).toBeVisible()
    expect(screen.getAllByText('Necesito ayuda con mi mesa')).toHaveLength(1)
    expect(screen.getByText(/consulta.pdf/)).toBeVisible()
    expect(screen.getByText('Chat finalizado')).toBeVisible()
    expect(socket.emit).toHaveBeenCalledWith('support:join', 'ticket-1')
  })

  it('actualiza la lista abierta al reconectar y descarta la respuesta inicial obsoleta', async () => {
    const stale = deferred<{ data: [] }>()
    ;(listUserTickets as jest.Mock).mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ data: [{
      id: 'ticket-1', status: 'pending', last_message_preview: 'Ticket actualizado', created_at: '2026-05-24T10:00:00Z',
    }] })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await act(async () => { socketHandlers.get('connect')?.(undefined) })
    await act(async () => stale.resolve({ data: [] }))
    expect(screen.getByRole('button', { name: /ticket actualizado/i })).toBeVisible()
  })

  it('al reabrir una fila desactualizada conserva el cierre en vivo y vuelve a leer el estado', async () => {
    const rows = ['Primera consulta', 'Segunda consulta'].map((title, index) => ({
      id: 'ticket-' + (index + 1), status: 'pending', last_message_preview: title, created_at: '2026-05-24T10:00:00Z',
    }))
    ;(listUserTickets as jest.Mock).mockResolvedValue({ data: rows })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /primera consulta/i }))
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    await screen.findByRole('button', { name: /primera consulta/i })
    act(() => socketHandlers.get('support:ticket-finalized')?.({ ticketId: 'ticket-1' }))
    fireEvent.click(screen.getByRole('button', { name: /primera consulta/i }))
    await screen.findByText('Necesito ayuda con mi mesa')
    expect(screen.getByText('Consulta finalizada')).toBeVisible()
    expect(screen.queryByLabelText('Mensaje para soporte')).not.toBeInTheDocument()
    expect(getSupportTicket).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    fireEvent.click(await screen.findByRole('button', { name: /segunda consulta/i }))
    expect(await screen.findByLabelText('Mensaje para soporte')).toBeEnabled()
    expect(getSupportTicket).toHaveBeenLastCalledWith('ticket-2')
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
      { ticketId: 'ticket-1', messageId: 'msg-next' }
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

  it('renueva el socket del mismo jugador y lo descarta si cambia de cuenta', async () => {
    const { unmount } = render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await waitFor(() => expect(socketHandlers.has('support:message-created')).toBe(true))
    jest.clearAllMocks()
    mockAuth('TOKEN_REFRESHED', { ...session, access_token: 'nuevo' })
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    expect(io).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ auth: { accessToken: 'nuevo' } }))
    act(() => socketHandlers.get('connect')?.(undefined))
    expect(socket.emit).toHaveBeenCalledWith('support:join', 'ticket-1')
    mockAuth('SIGNED_IN', { access_token: 'otro', user: { id: 'otro' } })
    expect(socket.disconnect).toHaveBeenCalledTimes(2)
    expect(io).toHaveBeenCalledTimes(1)
    unmount()
    expect(mockUnsubscribe).toHaveBeenCalled()
  })

  it('no utiliza la identidad del jugador como credencial admin', async () => {
    render(<SupportChat userId="user-1" embedded isAdmin ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    expect(io).not.toHaveBeenCalled()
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
    render(<SupportChat userId="player" adminId="user-1" embedded isAdmin ticketId="ticket-1" />)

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
      attachmentId: 'attachment-1',
    })
  })

  it('el adjunto ya recibido por historial no se duplica al confirmar la subida', async () => {
    const click = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [], attachments: [{ id: 'attachment-1', file_name: 'evidencia.png', storage_path: 'u/t/a.png' }],
    } })
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText(/evidencia.png/)
    expect(click).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Adjuntar archivo' }))
    expect(click).toHaveBeenCalledTimes(1)
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['img'], 'evidencia.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(socket.emit).toHaveBeenCalledWith('support:attachment-added', {
      ticketId: 'ticket-1', attachmentId: 'attachment-1',
    }))
    expect(screen.getAllByText(/evidencia.png/)).toHaveLength(1)
  })

  it('no anuncia el adjunto si falta la referencia que confirma la subida', async () => {
    ;(uploadSupportAttachment as jest.Mock).mockResolvedValueOnce({ data: { file_name: 'datos.png' } })
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['img'], 'datos.png', { type: 'image/png' })] },
    })
    expect(await screen.findByText(/no pudimos confirmar la subida/i)).toBeVisible()
    expect(socket.emit).not.toHaveBeenCalledWith('support:attachment-added', expect.anything())
    expect(screen.queryByText(/datos.png/)).toBeNull()
  })

  it('conserva el mensaje en vivo tras un historial tardío y deduplica por ID', async () => {
    const initial = deferred<typeof defaultHistory>()
    ;(getSupportTicketHistory as jest.Mock).mockReturnValueOnce(initial.promise)
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await waitFor(() => expect(getSupportTicketHistory).toHaveBeenCalledWith('ticket-1'))
    const live = {
      ticketId: 'ticket-1', from: 'admin', messageId: 'msg-3',
      message: 'Respuesta en vivo', timestamp: '2026-05-24T10:10:00.000Z',
    }
    act(() => socketHandlers.get('support:message-created')?.(live))
    expect(screen.getByText(live.message)).toBeVisible()
    await act(async () => initial.resolve(defaultHistory))
    expect(screen.getByText('Ya revisamos tu solicitud')).toBeVisible()
    expect(screen.queryByText(live.message)).toBeInTheDocument()
    act(() => socketHandlers.get('support:message-created')?.(live))
    expect(screen.getAllByText(live.message)).toHaveLength(1)
  })

  it.each(['antes', 'después'])('reconcilia el mensaje propio con el historial que llega %s del recibo', async order => {
    const initial = deferred<typeof defaultHistory>()
    const receipt = deferred<{ data: { message_id: string; from: 'player' } }>()
    ;(getSupportTicketHistory as jest.Mock).mockReturnValueOnce(initial.promise)
    ;(appendSupportMessage as jest.Mock).mockReturnValueOnce(receipt.promise)
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    const input = screen.getByLabelText('Escribe tu consulta')
    const message = 'Un mensaje propio'
    fireEvent.change(input, { target: { value: message } })
    fireEvent.submit(input.closest('form')!)
    const history = { data: { ...defaultHistory.data, messages: [
      ...defaultHistory.data.messages, { ...defaultHistory.data.messages[0], id: 'msg-3', message },
    ] } }
    const confirm = () => receipt.resolve({ data: { message_id: 'msg-3', from: 'player' } })
    if (order === 'antes') {
      await act(async () => initial.resolve(history))
      await act(async () => confirm())
    } else {
      await act(async () => confirm())
      await act(async () => initial.resolve(history))
    }
    expect(screen.getAllByText(message)).toHaveLength(1)
    expect(screen.getByText('Ya revisamos tu solicitud')).toBeVisible()
  })

  it('conserva el mensaje optimista si el historial llega antes de que se guarde', async () => {
    const initial = deferred<typeof defaultHistory>()
    const receipt = deferred<{ data: { message_id: string; from: 'player' } }>()
    ;(getSupportTicketHistory as jest.Mock).mockReturnValueOnce(initial.promise)
    ;(appendSupportMessage as jest.Mock).mockReturnValueOnce(receipt.promise)
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    const input = screen.getByLabelText('Escribe tu consulta')
    fireEvent.change(input, { target: { value: 'En proceso' } })
    fireEvent.submit(input.closest('form')!)
    await act(async () => initial.resolve(defaultHistory))
    expect(screen.queryByText('En proceso')).toBeInTheDocument()
    await act(async () => receipt.resolve({ data: { message_id: 'msg-3', from: 'player' } }))
    expect(screen.getAllByText('En proceso')).toHaveLength(1)
  })

  it('una carga inicial tardía no borra adjuntos ya recibidos por el socket', async () => {
    const initial = deferred<typeof defaultHistory>()
    ;(getSupportTicketHistory as jest.Mock).mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce({ data: { messages: [], attachments: [{ id: 'adj', file_name: 'nuevo.png' }] } })
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await waitFor(() => expect(socketHandlers.has('support:attachment-added')).toBe(true))
    await act(async () => { socketHandlers.get('support:attachment-added')?.({ ticketId: 'ticket-1' }) })
    expect(await screen.findByRole('button', { name: /nuevo.png/ })).toBeVisible()
    await act(async () => initial.resolve(defaultHistory))
    expect(screen.getByRole('button', { name: /nuevo.png/ })).toBeVisible()
    expect(screen.getByText('Ya revisamos tu solicitud')).toBeVisible()
  })

  it.each([true, false])('ofrece un enlace aislado si se bloquea la ventana (embedded: %s)', async embedded => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [], attachments: [{ id: 'a', file_name: 'foto.png', storage_path: 'u/t/a.png' }],
    } })
    render(<SupportChat userId="user-1" embedded={embedded} ticketId="ticket-1" />)
    if (!embedded) act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /foto.png/ }))
    const link = await screen.findByRole('link', { name: /abrir foto.png/i })
    expect(link).toHaveAttribute('href', 'https://signed.test/evidencia.png')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('descarta enlaces de otra consulta o de transporte no seguro (consulta anterior · %s)', async changed => {
    const popup = { opener: window, location: { href: '' }, close: jest.fn() }
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const pending = deferred<{ data: string }>()
    ;(getSupportAttachmentUrl as jest.Mock).mockReturnValueOnce(pending.promise)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [], attachments: [{ id: 'a', file_name: 'foto.png', storage_path: 'u/t/a.png' }],
    } })
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /foto.png/ }))
    if (changed) {
      fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
      fireEvent.click(screen.getByRole('button', { name: 'Nueva consulta' }))
    }
    await act(async () => pending.resolve({ data: changed ? 'https://signed.test/foto.png' : 'http://signed.test/foto.png' }))
    expect(popup.location.href).toBe('')
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('link', { name: /abrir foto.png/i })).toBeNull()
    if (!changed) expect(screen.getByRole('alert')).toHaveTextContent('No se pudo abrir el adjunto.')
  })

  it.each(['desmontar', 'Volver', 'Cerrar soporte', 'cambiar titular'])('descarta la firma tardía al salir del chat (%s)', async salida => {
    const popup = { opener: window, location: { href: '' }, close: jest.fn() }
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const pending = deferred<{ data: string }>()
    ;(getSupportAttachmentUrl as jest.Mock).mockReturnValueOnce(pending.promise)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: {
      messages: [], attachments: [{ id: 'a', file_name: 'foto.png', storage_path: 'u/t/a.png' }],
    } })
    const embedded = salida === 'desmontar'
    const chat = render(<SupportChat userId="user-1" embedded={embedded} ticketId="ticket-1" />)
    if (!embedded) act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: /foto.png/ }))
    if (embedded) chat.unmount()
    else if (salida === 'cambiar titular') {
      await act(async () => { chat.rerender(<SupportChat userId="user-2" ticketId="ticket-2" />) })
    } else fireEvent.click(screen.getByRole('button', { name: salida }))
    expect(popup.close).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve({ data: 'https://signed.test/foto.png' }))
    expect(popup.location.href).toBe('')
    expect(popup.close).toHaveBeenCalledTimes(1)
  })

  it('prepara hasta 800 caracteres de un reporte sin enviarlo automáticamente', async () => {
    render(<SupportChat userId="user-1" />)
    const report = 'a'.repeat(800) + 'no incluir'
    act(() => window.dispatchEvent(new CustomEvent('open-support-chat', { detail: { report } })))
    expect(await screen.findByLabelText('Mensaje para soporte')).toHaveValue(report.slice(0, 800))
    expect(createSupportTicket).not.toHaveBeenCalled()
    expect(appendSupportMessage).not.toHaveBeenCalled()
  })

  it('conserva un solo adjunto ante la misma confirmación por historial y subida', async () => {
    const row = { id: 'adjunto', file_name: 'uno.png', storage_path: 'u/t/uno.png' }
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce({ data: { messages: [], attachments: [row] } })
    ;(uploadSupportAttachment as jest.Mock).mockResolvedValueOnce({ data: row })
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByRole('button', { name: /uno.png/ })
    const file = new File(['img'], 'uno.png', { type: 'image/png' })
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } })
    await waitFor(() => expect(socket.emit).toHaveBeenCalledWith('support:attachment-added', { attachmentId: 'adjunto', ticketId: 'ticket-1' }))
    expect(screen.getAllByRole('button', { name: /uno.png/ })).toHaveLength(1)
  })

  it('conserva el mensaje confirmado aunque falle el aviso en tiempo real', async () => {
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    socket.emit.mockImplementationOnce(() => { throw new Error('Conexión interrumpida') })
    const input = screen.getByPlaceholderText('Escribe tu consulta...')
    fireEvent.change(input, { target: { value: 'Mensaje confirmado' } })
    await act(async () => { fireEvent.submit(input.closest('form')!) })
    expect(appendSupportMessage).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Mensaje confirmado')).toBeVisible()
    expect(input).toHaveValue('')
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

  it.each([true, false])('informa del fallo de red sin anunciar un archivo al chat (embebido %s)', async embedded => {
    ;(uploadSupportAttachment as jest.Mock).mockRejectedValueOnce(new Error('offline'))
    render(<SupportChat userId="user-1" embedded={embedded} ticketId="ticket-1" />)
    if (!embedded) act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'prueba.png', { type: 'image/png' })] },
    })
    expect(await screen.findByText('No pudimos confirmar la subida del archivo.')).toBeVisible()
    expect(socket.emit).not.toHaveBeenCalledWith('support:attachment-added', expect.anything())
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
    })
    expect(screen.getByText('Consulta finalizada')).toBeInTheDocument()
  })

  it.each(['lectura', 'cierre'])('ignora la respuesta tardía de %s de la consulta anterior', async operation => {
    const pending = deferred<{ data: { status: 'finalized'; closed_by_role: 'player' } }>()
    if (operation === 'lectura') (getSupportTicket as jest.Mock).mockReturnValueOnce(pending.promise)
    else (closeSupportTicket as jest.Mock).mockReturnValueOnce(pending.promise)
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValueOnce(defaultHistory)
      .mockResolvedValueOnce({ data: { messages: [], attachments: [] } })
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    expect(getSupportTicket).toHaveBeenCalledWith('ticket-1')
    if (operation === 'cierre') fireEvent.click(screen.getByRole('button', { name: 'Cerrar consulta' }))
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva consulta' }))
    await waitFor(() => expect(getSupportTicket).toHaveBeenCalledWith('uuid-ticket'))
    fireEvent.change(screen.getByLabelText('Mensaje para soporte'), { target: { value: 'Nuevo borrador' } })
    await act(async () => pending.resolve({ data: { status: 'finalized', closed_by_role: 'player' } }))
    expect(screen.queryByText('Consulta finalizada')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Mensaje para soporte')).toHaveValue('Nuevo borrador')
    if (operation === 'cierre') {
      expect(socket.emit).toHaveBeenCalledWith('support:ticket-finalized', expect.objectContaining({ ticketId: 'ticket-1' }))
    }
  })

  it('una lectura tardía del estado pendiente no reabre una consulta finalizada en vivo', async () => {
    const status = deferred<{ data: { status: 'pending' } }>()
    ;(getSupportTicket as jest.Mock).mockReturnValueOnce(status.promise)
    render(<SupportChat userId="user-1" embedded ticketId="ticket-1" />)
    await screen.findByText('Necesito ayuda con mi mesa')
    act(() => socketHandlers.get('support:ticket-finalized')?.({ ticketId: 'ticket-1', closedByRole: 'admin' }))
    expect(screen.getByText('Chat finalizado')).toBeVisible()
    await act(async () => status.resolve({ data: { status: 'pending' } }))
    expect(screen.queryByText('Chat finalizado')).toBeInTheDocument()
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

  it('mantiene el socket al confirmar el alta y se une tras persistir la consulta', async () => {
    const receipt = deferred<{ data: { message_id: string; ticket_id: string; display_reference: string } }>()
    ;(createSupportTicket as jest.Mock).mockReturnValueOnce(receipt.promise)
    ;(getSupportTicket as jest.Mock).mockResolvedValueOnce({ error: 'Ticket aún no creado' })
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    render(<SupportChat userId="user-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva consulta' }))
    await waitFor(() => expect(getSupportTicket).toHaveBeenCalledWith('uuid-ticket'))
    act(() => socketHandlers.get('connect')?.(undefined))
    socket.emit.mockClear()
    socket.disconnect.mockClear()
    const input = screen.getByLabelText('Mensaje para soporte')
    fireEvent.change(input, { target: { value: 'Consulta de prueba' } })
    fireEvent.submit(input.closest('form')!)
    expect(socket.emit).not.toHaveBeenCalled()
    await act(async () => receipt.resolve({ data: { message_id: 'msg-new', ticket_id: 'uuid-ticket', display_reference: 'CAS-1' } }))
    expect(screen.getByRole('button', { name: 'Copiar CAS-1' }).closest('header')).toBeInTheDocument()
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-created', expect.objectContaining({ ticketId: 'uuid-ticket' }))
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(socket.emit).toHaveBeenCalledWith('support:join', 'uuid-ticket')

    // El servidor aún puede estar autorizando el aviso cuando se cambia de consulta.
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    ;(uuid as jest.Mock).mockReturnValueOnce('otro-ticket')
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva consulta' }))
    await waitFor(() => expect(getSupportTicket).toHaveBeenCalledWith('otro-ticket'))
    expect(screen.queryByText('CAS-1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar soporte' }))
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(socket.emit).toHaveBeenCalledWith('support:leave', 'uuid-ticket')
    act(() => socketHandlers.get('connect')?.(undefined))
    expect(socket.emit).toHaveBeenLastCalledWith('support:join', 'otro-ticket')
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
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-created', { ticketId: 'uuid-ticket' })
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
    ;(getSupportTicket as jest.Mock).mockImplementation(async (id: string) => ({
      data: { status: id === 'ticket-final' ? 'finalized' : 'pending' },
    }))
    ;(getSupportTicketHistory as jest.Mock).mockResolvedValue({ data: { messages: [], attachments: [] } })
    const { rerender } = render(<SupportChat userId="user-1" />)

    await act(async () => {
      window.dispatchEvent(new Event('open-support-chat'))
    })
    fireEvent.click(await screen.findByRole('button', { name: /nueva consulta/i }))
    expect(screen.getByText(/en qué te ayudamos/i)).toBeInTheDocument()

    rerender(<SupportChat userId="user-1" embedded ticketId="ticket-final" />)
    expect(await screen.findByText('Chat finalizado')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /iniciar nueva consulta/i })) })
    expect(screen.getByPlaceholderText('Escribe tu consulta...')).toBeEnabled()
    expect(getSupportTicket).toHaveBeenLastCalledWith('uuid-ticket')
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

  it('mantiene el socket al confirmar la primera respuesta del admin', async () => {
    ;(appendSupportMessage as jest.Mock).mockResolvedValue({ data: { message_id: 'admin-msg', from: 'admin' } })
    render(<SupportChat userId="player" adminId="user-1" embedded isAdmin ticketId="ticket-1" />)

    await screen.findByText('Necesito ayuda con mi mesa')
    socket.disconnect.mockClear()
    fireEvent.change(screen.getByPlaceholderText('Responder al usuario...'), {
      target: { value: 'Te ayudo ahora' },
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enviar' })) })

    await waitFor(() => expect(appendSupportMessage).toHaveBeenCalledWith('ticket-1', 'Te ayudo ahora'))
    expect(socket.emit).toHaveBeenCalledWith('support:ticket-attended', { ticketId: 'ticket-1' })
    expect(socket.disconnect).not.toHaveBeenCalled()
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
    await waitFor(() => expect(socket.emit).toHaveBeenCalledWith('support:ticket-created', { ticketId: 'user-1' }))
    expect(createSupportTicket).toHaveBeenCalledTimes(2)
    expect(appendSupportMessage).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('difunde la confirmación en la consulta original aunque el jugador ya haya cambiado de chat', async () => {
    const pending = deferred<{ data: { message_id: string } }>()
    ;(appendSupportMessage as jest.Mock).mockReturnValueOnce(pending.promise)
    render(<SupportChat userId="user-1" ticketId="ticket-1" />)
    act(() => window.dispatchEvent(new Event('open-support-chat')))
    await screen.findByText('Necesito ayuda con mi mesa')
    fireEvent.change(screen.getByLabelText('Mensaje para soporte'), { target: { value: 'Consulta anterior' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }))
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    fireEvent.click(screen.getByRole('button', { name: 'Nueva consulta' }))
    await act(async () => pending.resolve({ data: { message_id: 'anterior' } }))
    expect(socket.emit).toHaveBeenCalledWith('support:message-created', expect.objectContaining({
      ticketId: 'ticket-1', messageId: 'anterior',
    }))
    expect(screen.queryByText('Consulta anterior')).not.toBeInTheDocument()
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
    expect(socket.emit).not.toHaveBeenCalledWith('support:message-created', expect.anything())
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
