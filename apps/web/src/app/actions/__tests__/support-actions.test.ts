import {
  appendSupportMessage,
  closeSupportTicket,
  createSupportIssue,
  resolveSupportIssueAdjustment,
  createSupportTicket,
  getSupportAttachmentUrl,
  getSupportTicket,
  getSupportTicketHistory,
  listAllTickets,
  listUserTickets,
  uploadSupportAttachment,
  type SupportTicketStatus,
} from '../support'
import { createClient } from '@/utils/supabase/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/supabase/env', () => ({
  getAdminSupabaseEnv: () => ({ url: 'https://storage.test', serviceRoleKey: 'test-only' }),
}))
jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

const user = { id: '60000000-0000-4000-8000-000000000001' }
const ticketId = '60000000-0000-4000-8000-000000000002'
const path = `${user.id}/${ticketId}/1700000000000.png`

function buildAuth(authUser: { id: string } | null = user) {
  return {
    getUser: jest.fn().mockResolvedValue({ data: { user: authUser } }),
    mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) },
  }
}

function queuedSupabase(options: {
  tables?: Record<string, unknown[]>
  rpc?: jest.Mock
  storage?: unknown
  authUser?: { id: string } | null
} = {}) {
  const authUser = Object.prototype.hasOwnProperty.call(options, 'authUser') ? options.authUser! : user

  return {
    auth: buildAuth(authUser),
    rpc: options.rpc ?? jest.fn().mockResolvedValue({ data: false, error: null }),
    storage: options.storage,
    from: jest.fn((table: string) => {
      const query = options.tables?.[table]?.shift()
      if (!query) throw new Error(`Unexpected support query: ${table}`)
      return query
    }),
  }
}

describe('support actions', () => {
  it('rechaza descripciones en blanco antes de acceder a la sesión', async () => {
    await expect(createSupportIssue({ category: 'other', message: '  ' })).resolves.toEqual({
      error: 'La descripción es obligatoria',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('rechaza crear tickets sin usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(createSupportTicket(ticketId, 'Hola soporte')).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('valida mensajes vacíos antes de crear el ticket', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(createSupportTicket(ticketId, '   ')).resolves.toEqual({ error: 'El mensaje no puede estar vacío' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('crea un reclamo financiero estructurado de forma atómica', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: { success: true, ticket_id: 'ticket-issue-1', message_id: 'message-issue-1' },
      error: null,
    })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(createSupportIssue({
      category: 'deposit_missing',
      message: 'El depósito no se acreditó.',
      transactionReference: 'dep-123',
      occurredAt: '2026-07-12T12:30:00.000Z',
    })).resolves.toEqual({ data: { ticket_id: 'ticket-issue-1', message_id: 'message-issue-1' } })

    expect(rpc).toHaveBeenCalledWith('create_support_issue', {
      p_category: 'deposit_missing',
      p_message: 'El depósito no se acreditó.',
      p_transaction_reference: 'dep-123',
      p_table_reference: null,
      p_occurred_at: '2026-07-12T12:30:00.000Z',
    })
  })

  it('rechaza categorías ajenas al centro de ayuda antes de usar la RPC', async () => {
    const rpc = jest.fn()
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    const report = { category: 'beta_bug', message: 'Sin mesas' } as unknown as Parameters<typeof createSupportIssue>[0]
    await expect(createSupportIssue(report)).resolves.toHaveProperty('error')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rechaza un reclamo financiero sin referencia antes de llamar la RPC', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(createSupportIssue({
      category: 'transfer_missing',
      message: 'No recibí la transferencia.',
    })).resolves.toEqual({ error: 'El ID de transacción es obligatorio para este reclamo' })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it.each([
    { data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null },
    { data: null, error: new Error('MFA no disponible') },
  ])('no ejecuta el ajuste sin AAL2 confirmado: %o', async (result) => {
    const rpc = jest.fn().mockResolvedValue({ data: true, error: null })
    const supabase = queuedSupabase({ rpc })
    supabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce(result)
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(resolveSupportIssueAdjustment({
      ticketId: '123e4567-e89b-12d3-a456-426614174000',
      deltaCents: 500000,
      reason: 'Depósito confirmado no acreditado',
    })).resolves.toEqual({ error: 'Se requiere autenticación multifactor' })
    expect(rpc).toHaveBeenCalledWith('is_admin')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('crea un único ajuste financiero ligado al ticket', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: { success: true, ledger_id: 'ledger-adjustment-1', balance_after: 500000 }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(resolveSupportIssueAdjustment({
      ticketId: '123e4567-e89b-12d3-a456-426614174000',
      deltaCents: 500000,
      reason: 'Depósito confirmado no acreditado',
    })).resolves.toEqual({ data: { ledger_id: 'ledger-adjustment-1', balance_after: 500000 } })

    expect(rpc).toHaveBeenNthCalledWith(2, 'resolve_support_issue_adjustment', {
      p_ticket_id: '123e4567-e89b-12d3-a456-426614174000',
      p_delta_cents: 500000,
      p_reason: 'Depósito confirmado no acreditado',
    })
  })

  it('rechaza un ajuste financiero cuando el caller no es admin', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: false, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(resolveSupportIssueAdjustment({
      ticketId: '123e4567-e89b-12d3-a456-426614174000',
      deltaCents: 500000,
      reason: 'Depósito confirmado no acreditado',
    })).resolves.toEqual({ error: 'Acceso denegado' })

    expect(rpc).toHaveBeenCalledWith('is_admin')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('rechaza crear tickets con mensajes demasiado largos', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(createSupportTicket(ticketId, 'x'.repeat(5001))).resolves.toEqual({
      error: 'El mensaje es demasiado largo',
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('crea el ticket y su primer mensaje en una sola operación', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: { success: true, ticket_id: ticketId, message_id: user.id } })
    const supabase = queuedSupabase({ rpc })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    await expect(createSupportTicket(ticketId, ' Hola ')).resolves.toEqual({ data: { ticket_id: ticketId, message_id: user.id } })
    expect(rpc).toHaveBeenCalledWith('create_support_ticket', { p_ticket_id: ticketId, p_message: 'Hola' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it.each([{ error: { message: 'DB' } }, { data: { success: true, ticket_id: ticketId } }])(
    'rechaza un alta fallida o incompleta: %o', async response => {
      const rpc = jest.fn().mockResolvedValue(response)
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
      await expect(createSupportTicket(ticketId, 'Hola')).resolves.toEqual({ error: 'No fue posible crear el ticket' })
    },
  )

  it('rechaza UUID inválido antes del alta', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    await expect(createSupportTicket('../', 'Hola')).resolves.toEqual({ error: 'El ticket es inválido' })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('agrega mensajes usando la RPC atomica y conserva el rol devuelto', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: { success: true, message_id: 'message-2', from: 'admin' }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, ' Respuesta admin ')).resolves.toEqual({
      data: { message_id: 'message-2', from: 'admin' },
    })
    expect(rpc).toHaveBeenNthCalledWith(1, 'is_admin')
    expect(rpc).toHaveBeenNthCalledWith(2, 'append_support_message', {
      p_ticket_id: ticketId,
      p_message: 'Respuesta admin',
      p_from_admin: true,
    })
  })

  it('propaga errores funcionales de append_support_message', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: { success: false, error: 'Ticket cerrado' }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, 'Mensaje')).resolves.toEqual({ error: 'No fue posible enviar el mensaje' })
  })

  it('rechaza agregar mensajes vacios antes de consultar permisos', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(appendSupportMessage(ticketId, '   ')).resolves.toEqual({
      error: 'El mensaje no puede estar vacío',
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('propaga errores tecnicos de append_support_message', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'RPC caida' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, 'Mensaje')).resolves.toEqual({ error: 'No fue posible enviar el mensaje' })
  })

  it('usa error desconocido cuando append_support_message no devuelve payload util', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, 'Mensaje')).resolves.toEqual({ error: 'No fue posible enviar el mensaje' })
  })

  it('usa rol admin por defecto cuando append_support_message omite from', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: { success: true, message_id: 'message-3' }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, 'Mensaje')).resolves.toEqual({
      data: { message_id: 'message-3', from: 'admin' },
    })
  })

  it('rechaza agregar mensajes demasiado largos antes de llamar la RPC', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(appendSupportMessage(ticketId, 'x'.repeat(5001))).resolves.toEqual({
      error: 'El mensaje es demasiado largo',
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('cierra ticket y usa player como rol por defecto si la RPC no devuelve rol', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ data: { closed_by_role: 'player' } })
    expect(rpc).toHaveBeenNthCalledWith(2, 'close_support_ticket', {
      p_ticket_id: ticketId,
      p_role: 'player',
    })
  })

  it('cierra ticket como admin cuando el caller tiene permisos y la RPC omite rol', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ data: { closed_by_role: 'admin' } })
    expect(rpc).toHaveBeenNthCalledWith(2, 'close_support_ticket', {
      p_ticket_id: ticketId,
      p_role: 'admin',
    })
  })

  it('propaga errores tecnicos al cerrar tickets', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'No se pudo cerrar' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ error: 'No fue posible cerrar el ticket' })
  })

  it('usa error desconocido cuando close_support_ticket no devuelve payload util', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ error: 'No fue posible cerrar el ticket' })
  })

  it('obtiene un ticket por id', async () => {
    const ticket = { id: ticketId, user_id: user.id, status: 'pending' }
    const single = jest.fn().mockResolvedValue({ data: ticket, error: null })
    const eq = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
    }))

    await expect(getSupportTicket(ticketId)).resolves.toEqual({ data: ticket })
    expect(eq).toHaveBeenCalledWith('id', ticketId)
  })

  it('propaga errores al obtener un ticket por id', async () => {
    const single = jest.fn().mockResolvedValue({ data: null, error: { message: 'Ticket no visible' } })
    const eq = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
    }))

    await expect(getSupportTicket(ticketId)).resolves.toEqual({ error: 'No fue posible cargar el ticket' })
  })

  it('obtiene historial de mensajes y adjuntos de un ticket', async () => {
    const messages = [{ id: 'message-1', ticket_id: ticketId, message: 'Hola' }]
    const attachments = [{ id: 'attachment-1', ticket_id: ticketId, file_name: 'proof.png' }]
    const messageOrder = jest.fn().mockResolvedValue({ data: messages, error: null })
    const messageEq = jest.fn().mockReturnValue({ order: messageOrder })
    const messageSelect = jest.fn().mockReturnValue({ eq: messageEq })
    const attachmentOrder = jest.fn().mockResolvedValue({ data: attachments, error: null })
    const attachmentEq = jest.fn().mockReturnValue({ order: attachmentOrder })
    const attachmentSelect = jest.fn().mockReturnValue({ eq: attachmentEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: {
        support_messages: [{ select: messageSelect }],
        support_attachments: [{ select: attachmentSelect }],
      },
    }))

    await expect(getSupportTicketHistory(ticketId)).resolves.toEqual({
      data: { messages, attachments },
    })
    expect(messageEq).toHaveBeenCalledWith('ticket_id', ticketId)
    expect(attachmentEq).toHaveBeenCalledWith('ticket_id', ticketId)
  })

  it('devuelve listas vacias cuando el historial no tiene mensajes ni adjuntos', async () => {
    const messageOrder = jest.fn().mockResolvedValue({ data: null, error: null })
    const messageEq = jest.fn().mockReturnValue({ order: messageOrder })
    const messageSelect = jest.fn().mockReturnValue({ eq: messageEq })
    const attachmentOrder = jest.fn().mockResolvedValue({ data: null, error: null })
    const attachmentEq = jest.fn().mockReturnValue({ order: attachmentOrder })
    const attachmentSelect = jest.fn().mockReturnValue({ eq: attachmentEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: {
        support_messages: [{ select: messageSelect }],
        support_attachments: [{ select: attachmentSelect }],
      },
    }))

    await expect(getSupportTicketHistory(ticketId)).resolves.toEqual({
      data: { messages: [], attachments: [] },
    })
  })

  it.each([true, false])('conserva mensajes si fallan los adjuntos (rechazo: %s)', async reject => {
    const messages = [{ id: 'msg' }]
    const query = (order: jest.Mock) => ({ select: () => ({ eq: () => ({ order }) }) })
    const order = reject ? jest.fn().mockRejectedValue(new Error('red')) : jest.fn().mockResolvedValue({ error: {} })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ tables: {
      support_messages: [query(jest.fn().mockResolvedValue({ data: messages }))],
      support_attachments: [query(order)],
    } }))
    await expect(getSupportTicketHistory(ticketId)).resolves.toEqual({ data: { messages, attachments: [] } })
  })

  it('propaga errores de mensajes al obtener historial', async () => {
    const messageOrder = jest.fn().mockResolvedValue({ data: null, error: { message: 'Historial no disponible' } })
    const messageEq = jest.fn().mockReturnValue({ order: messageOrder })
    const messageSelect = jest.fn().mockReturnValue({ eq: messageEq })
    const attachmentOrder = jest.fn().mockResolvedValue({ data: [], error: null })
    const attachmentEq = jest.fn().mockReturnValue({ order: attachmentOrder })
    const attachmentSelect = jest.fn().mockReturnValue({ eq: attachmentEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: {
        support_messages: [{ select: messageSelect }],
        support_attachments: [{ select: attachmentSelect }],
      },
    }))

    await expect(getSupportTicketHistory(ticketId)).resolves.toEqual({ error: 'No fue posible cargar el historial' })
  })

  it('lista tickets del usuario autenticado por updated_at descendente', async () => {
    const tickets = [{ id: ticketId, user_id: user.id, status: 'pending' }]
    const order = jest.fn().mockResolvedValue({ data: tickets, error: null })
    const eq = jest.fn().mockReturnValue({ order })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
    }))

    await expect(listUserTickets()).resolves.toEqual({ data: tickets })
    expect(eq).toHaveBeenCalledWith('user_id', user.id)
    expect(order).toHaveBeenCalledWith('updated_at', { ascending: false })
  })

  it('devuelve lista vacia cuando el usuario no tiene tickets', async () => {
    const order = jest.fn().mockResolvedValue({ data: null, error: null })
    const eq = jest.fn().mockReturnValue({ order })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
    }))

    await expect(listUserTickets()).resolves.toEqual({ data: [] })
  })

  it('propaga errores al listar tickets del usuario', async () => {
    const order = jest.fn().mockResolvedValue({ data: null, error: { message: 'No se pudo listar' } })
    const eq = jest.fn().mockReturnValue({ order })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
    }))

    await expect(listUserTickets()).resolves.toEqual({ error: 'No fue posible cargar tus tickets' })
  })

  it('lista tickets admin filtrando por estado cuando se solicita', async () => {
    const tickets = [{ id: ticketId, status: 'pending', user: { username: 'rivera' } }]
    const eq = jest.fn().mockResolvedValue({ data: tickets, error: null })
    const order = jest.fn().mockReturnValue({ eq })
    const select = jest.fn().mockReturnValue({ order })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
      rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
    }))

    await expect(listAllTickets('pending')).resolves.toEqual({ data: tickets })
    expect(select).toHaveBeenCalledWith('*, user:profiles(username, full_name, avatar_url)')
    expect(order).toHaveBeenCalledWith('updated_at', { ascending: false })
    expect(eq).toHaveBeenCalledWith('status', 'pending')
  })

  it('lista todos los tickets admin sin filtro de estado', async () => {
    const tickets = [{ id: ticketId, status: 'attended', user: { username: 'ana' } }]
    const order = jest.fn().mockResolvedValue({ data: tickets, error: null })
    const select = jest.fn().mockReturnValue({ order })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
      rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
    }))

    await expect(listAllTickets()).resolves.toEqual({ data: tickets })
    expect(order).toHaveBeenCalledWith('updated_at', { ascending: false })
  })

  it('rechaza filtros de tickets admin inválidos antes de consultar la base', async () => {
    const supabase = queuedSupabase({
      rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(listAllTickets('unknown' as SupportTicketStatus)).resolves.toEqual({
      error: 'Filtro de tickets inválido',
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza listar tickets admin para un usuario autenticado sin rol admin', async () => {
    const supabase = queuedSupabase({
      rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(listAllTickets()).resolves.toEqual({ error: 'Acceso denegado' })
    expect(supabase.rpc).toHaveBeenCalledWith('is_admin')
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('propaga errores al listar tickets admin', async () => {
    const order = jest.fn().mockResolvedValue({ data: null, error: { message: 'Vista no disponible' } })
    const select = jest.fn().mockReturnValue({ order })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select }] },
      rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
    }))

    await expect(listAllTickets()).resolves.toEqual({ error: 'No fue posible cargar los tickets' })
  })

  it('rechaza adjuntos con tipo de archivo no permitido', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase())
    const formData = new FormData()
    formData.append('file', new File(['x'], 'proof.txt', { type: 'text/plain' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({
      error: 'Tipo de archivo no permitido. Solo imágenes (JPG, PNG, WebP, GIF) y PDF.',
    })
  })

  it('rechaza subida de adjuntos sin archivo', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase())

    await expect(uploadSupportAttachment(ticketId, new FormData())).resolves.toEqual({
      error: 'No se proporcionó archivo',
    })
  })

  it('rechaza adjuntos cuando el ticket no existe', async () => {
    const ticketSingle = jest.fn().mockResolvedValue({ data: null, error: { message: 'missing' } })
    const ticketEq = jest.fn().mockReturnValue({ single: ticketSingle })
    const ticketSelect = jest.fn().mockReturnValue({ eq: ticketEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select: ticketSelect }] },
    }))
    const formData = new FormData()
    formData.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({ error: 'Ticket no encontrado' })
  })

  it('rechaza adjuntos permitidos que superan 10 MB', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase())
    const formData = new FormData()
    const largeFile = new File(['x'], 'large.png', { type: 'image/png' })
    Object.defineProperty(largeFile, 'size', { value: 10 * 1024 * 1024 + 1 })
    formData.append('file', largeFile)

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({
      error: 'El archivo no puede superar 10 MB',
    })
  })

  it('rechaza adjuntos cuando el ticket pertenece a otro usuario y no es admin', async () => {
    const ticketSingle = jest.fn().mockResolvedValue({
      data: { id: ticketId, status: 'pending', user_id: 'other-user', attachment_count: 0 },
      error: null,
    })
    const ticketEq = jest.fn().mockReturnValue({ single: ticketSingle })
    const ticketSelect = jest.fn().mockReturnValue({ eq: ticketEq })
    const rpc = jest.fn().mockResolvedValue({ data: false, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      rpc,
      tables: { support_tickets: [{ select: ticketSelect }] },
    }))
    const formData = new FormData()
    formData.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({ error: 'No autorizado' })
  })

  it('rechaza adjuntos para tickets finalizados', async () => {
    const ticketSingle = jest.fn().mockResolvedValue({
      data: { id: ticketId, status: 'finalized', user_id: user.id, attachment_count: 0 },
      error: null,
    })
    const ticketEq = jest.fn().mockReturnValue({ single: ticketSingle })
    const ticketSelect = jest.fn().mockReturnValue({ eq: ticketEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      tables: { support_tickets: [{ select: ticketSelect }] },
    }))
    const formData = new FormData()
    formData.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({
      error: 'El ticket está finalizado',
    })
  })

  it('propaga errores de storage al subir adjuntos', async () => {
    const ticketSingle = jest.fn().mockResolvedValue({
      data: { id: ticketId, status: 'pending', user_id: user.id, attachment_count: 0 },
      error: null,
    })
    const ticketEq = jest.fn().mockReturnValue({ single: ticketSingle })
    const ticketSelect = jest.fn().mockReturnValue({ eq: ticketEq })
    const upload = jest.fn().mockResolvedValue({ error: { message: 'Storage caído' } })
    const storageFrom = jest.fn().mockReturnValue({ upload })
    const rpc = jest.fn().mockResolvedValue({ data: false, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      rpc,
      storage: { from: storageFrom },
      tables: { support_tickets: [{ select: ticketSelect }] },
    }))
    const formData = new FormData()
    formData.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({ error: 'No fue posible subir el adjunto' })
  })

  it.each([
    [false, 'proof.html', 'proof.html'],
    [true, '    ', 'adjunto.png'],
  ] as const)('registra el adjunto por RPC con extensión derivada del MIME (admin: %s)', async (admin, name, expected) => {
    const ticket = { id: ticketId, status: 'pending', user_id: admin ? 'other' : user.id }
    const upload = jest.fn().mockResolvedValue({ error: null })
    const rpc = jest.fn().mockImplementation(async (name, args) => ({
      data: name === 'is_admin' ? admin : { id: 'attachment', storage_path: args.p_storage_path },
    }))
    const supabase = queuedSupabase({ rpc, storage: { from: () => ({ upload }) }, tables: {
      support_tickets: [{ select: () => ({ eq: () => ({ single: async () => ({ data: ticket }) }) }) }],
    } })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const form = new FormData()
    form.append('file', new File(['image'], name, { type: 'image/png' }))
    const result = await uploadSupportAttachment(ticketId, form)
    const uploaded = upload.mock.calls[0][0]
    expect(uploaded.split('/')).toEqual([user.id, ticketId, expect.stringMatching(/^[a-f0-9-]+\.png$/)])
    expect(result.data?.storage_path).toBe(uploaded)
    expect(rpc).toHaveBeenCalledWith('register_support_attachment', {
      p_ticket_id: ticketId, p_storage_path: uploaded, p_file_name: expected,
    })
    expect(supabase.from).toHaveBeenCalledTimes(1)
  })

  it.each(['confirmado', 'ajeno', 'pendiente', 'excepción', 'verificación fallida'])('reconcilia un registro sin respuesta (%s)', async caso => {
    const ticket = { id: ticketId, status: 'pending', user_id: user.id }
    const rpc = jest.fn().mockResolvedValueOnce({ data: false })
    if (caso === 'excepción') rpc.mockRejectedValueOnce(new Error('red'))
    else rpc.mockResolvedValueOnce({ error: { message: 'timeout' } })
    const upload = jest.fn().mockResolvedValue({ error: null })
    const remove = jest.fn()
    const row = {
      id: 'att-committed', ticket_id: ticketId, uploaded_by: caso === 'ajeno' ? 'otro' : user.id,
      storage_path: '', file_name: 'proof.png', mime_type: 'image/png', size_bytes: 5,
      message_id: null, created_at: '2026-12-15T00:00:00Z',
    }
    const eq = jest.fn((_field, path) => {
      row.storage_path = path
      if (caso === 'verificación fallida') throw new Error('verificación interrumpida')
      return { maybeSingle: async () => ({ data: caso === 'pendiente' ? null : row, error: null }) }
    })
    ;(createServiceClient as jest.Mock).mockReturnValue({
      from: () => ({ select: () => ({ eq }) }), storage: { from: () => ({ remove }) },
    })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc,
      storage: { from: () => ({ upload }) },
      tables: { support_tickets: [{ select: () => ({ eq: () => ({ single: async () => ({ data: ticket }) }) }) }] },
    }))
    const form = new FormData()
    form.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))
    const result = await uploadSupportAttachment(ticketId, form)
    expect(eq).toHaveBeenCalledWith('storage_path', upload.mock.calls[0][0])
    if (caso === 'ajeno' || caso === 'pendiente' || caso === 'verificación fallida') {
      expect(result).toEqual({ error: 'No fue posible registrar el adjunto' })
    }
    else expect(result).toEqual({ data: row })
    expect(remove).not.toHaveBeenCalled()
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it.each([
    { data: { id: 'att-committed' }, error: null },
    { data: null, error: { message: 'timeout' } },
    {},
  ])('limpia solo si confirma que no se registró y conserva ante %j', async verification => {
    const ticket = { id: ticketId, status: 'pending', user_id: user.id }
    const rpc = jest.fn().mockResolvedValueOnce({ data: false }).mockResolvedValue({ error: { code: 'P0001', message: 'cerrado' } })
    const upload = jest.fn().mockResolvedValue({ error: null })
    const remove = jest.fn().mockResolvedValue({ data: [], error: null })
    const maybeSingle = jest.fn().mockResolvedValue({ data: null, error: null })
    const eq = jest.fn(() => ({ maybeSingle }))
    ;(createServiceClient as jest.Mock).mockReturnValue({
      from: () => ({ select: () => ({ eq }) }),
      storage: { from: () => ({ remove }) },
    })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc,
      storage: { from: () => ({ upload }) },
      tables: { support_tickets: [{ select: () => ({ eq: () => ({ single: async () => ({ data: ticket }) }) }) }] },
    }))
    const form = new FormData()
    form.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))
    await expect(uploadSupportAttachment(ticketId, form)).resolves.toEqual({ error: 'No fue posible registrar el adjunto' })
    const uploadedPath = upload.mock.calls[0][0]
    expect(createServiceClient).toHaveBeenCalledWith('https://storage.test', 'test-only', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    expect(eq).toHaveBeenCalledWith('storage_path', uploadedPath)
    expect(remove).toHaveBeenCalledWith([uploadedPath])

    // Si la fila existía o la verificación no es concluyente, conserva el objeto.
    remove.mockClear()
    maybeSingle.mockResolvedValueOnce(verification)
    rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ error: { message: 'timeout' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc,
      storage: { from: () => ({ upload }) },
      tables: { support_tickets: [{ select: () => ({ eq: () => ({ single: async () => ({ data: ticket }) }) }) }] },
    }))
    await expect(uploadSupportAttachment(ticketId, form)).resolves.toEqual({ error: 'No fue posible registrar el adjunto' })
    expect(remove).not.toHaveBeenCalled()
  })

  it.each(['1700000000000.Captura de pantalla_1 (2)', '1700000000000.JPEG', `${ticketId}.pdf`])('firma la ruta registrada sin alterar %s', async name => {
    const stored = `${user.id}/${ticketId}/${name}`
    const createSignedUrl = jest.fn().mockResolvedValue({ data: { signedUrl: 'https://signed.test/file' } })
    const single = async () => ({ data: { storage_path: stored } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      storage: { from: () => ({ createSignedUrl }) }, tables: { support_attachments: [{ select: () => ({ eq: () => ({ single }) }) }] },
    }))
    await getSupportAttachmentUrl(stored)
    expect(createSignedUrl).toHaveBeenCalledWith(stored, 300)
    expect(createServiceClient).not.toHaveBeenCalled()
  })

  it.each(['../otro', '%2f', 'a?b', 'a#b', 'a\\b', 'a\n', 'a/b'])('rechaza sufijo histórico inseguro %j', async suffix => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    expect(await getSupportAttachmentUrl(`${user.id}/${ticketId}/1700000000000.${suffix}`)).toEqual({ error: 'Ruta de adjunto inválida' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it.each([true, false])('solo firma metadatos visibles por RLS (visible: %s)', async visible => {
    const createSignedUrl = jest.fn().mockResolvedValue({ data: { signedUrl: 'https://signed.test/file' } })
    const eq = jest.fn().mockReturnValue({ single: async () => ({ data: visible ? { storage_path: path } : null }) })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      storage: { from: () => ({ createSignedUrl }) }, tables: { support_attachments: [{ select: () => ({ eq }) }] },
    }))
    const result = await getSupportAttachmentUrl(path)
    expect(eq).toHaveBeenCalledWith('storage_path', path)
    if (visible) {
      expect(result.data).toBe('https://signed.test/file')
      expect(createSignedUrl).toHaveBeenCalledWith(path, 300)
    } else {
      expect(result.error).toBeDefined()
      expect(createSignedUrl).not.toHaveBeenCalled()
    }
  })

  it('oculta errores de Storage si falla la firma', async () => {
    const createSignedUrl = jest.fn().mockResolvedValue({ error: { message: 'interno' } })
    const single = async () => ({ data: { storage_path: path } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      storage: { from: () => ({ createSignedUrl }) },
      tables: { support_attachments: [{ select: () => ({ eq: () => ({ single }) }) }] },
    }))
    await expect(getSupportAttachmentUrl(path)).resolves.toEqual({ error: 'No se pudo generar la URL del adjunto' })
    expect(createSignedUrl).toHaveBeenCalledTimes(1)
  })

  it('no intenta cerrar como jugador cuando falla la consulta de rol', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: null, error: { message: 'interno' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ error: 'Acceso denegado' })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('rechaza rutas con path traversal antes de llamar a storage', async () => {
    const createSignedUrl = jest.fn()
    const storageFrom = jest.fn().mockReturnValue({ createSignedUrl })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      storage: { from: storageFrom },
    }))

    await expect(getSupportAttachmentUrl('../../etc/passwd')).resolves.toEqual({
      error: 'Ruta de adjunto inválida',
    })
    expect(createSignedUrl).not.toHaveBeenCalled()
  })

  it('rechaza una ruta de adjunto no textual sin lanzar una excepción', async () => {
    const storageFrom = jest.fn()
    const supabase = queuedSupabase({ storage: { from: storageFrom } })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getSupportAttachmentUrl(null as unknown as string)).resolves.toEqual({
      error: 'Ruta de adjunto inválida',
    })
    expect(storageFrom).not.toHaveBeenCalled()
  })

  it('rechaza appendSupportMessage cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(appendSupportMessage(ticketId, 'Hola soporte')).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('rechaza closeSupportTicket cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(closeSupportTicket(ticketId)).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('rechaza getSupportTicket cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getSupportTicket(ticketId)).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza getSupportTicketHistory cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getSupportTicketHistory(ticketId)).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza listUserTickets cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(listUserTickets()).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza listAllTickets cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(listAllTickets('pending')).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza uploadSupportAttachment cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const formData = new FormData()
    formData.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))

    await expect(uploadSupportAttachment(ticketId, formData)).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.from).not.toHaveBeenCalled()
    expect(supabase.storage).toBeUndefined()
  })

  it('rechaza getSupportAttachmentUrl cuando no hay usuario autenticado', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getSupportAttachmentUrl(path)).resolves.toEqual({ error: 'No autenticado' })
    expect(supabase.storage).toBeUndefined()
  })

  it('asigna rol player por defecto cuando appendSupportMessage omite from y el caller no es admin', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: { success: true, message_id: 'message-player' }, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(appendSupportMessage(ticketId, 'Mensaje del jugador')).resolves.toEqual({
      data: { message_id: 'message-player', from: 'player' },
    })
    expect(rpc).toHaveBeenNthCalledWith(2, 'append_support_message', {
      p_ticket_id: ticketId,
      p_message: 'Mensaje del jugador',
      p_from_admin: false,
    })
  })

  it('exige AAL2 antes del acceso administrativo a soporte', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: true })
    const supabase = queuedSupabase({ rpc })
    supabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1' } })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const form = new FormData()
    form.append('file', new File(['image'], 'proof.png', { type: 'image/png' }))
    for (const result of await Promise.all([
      listAllTickets(), getSupportTicket(ticketId), getSupportTicketHistory(ticketId),
      appendSupportMessage(ticketId, 'Hola'), closeSupportTicket(ticketId),
      uploadSupportAttachment(ticketId, form), getSupportAttachmentUrl(path),
    ])) expect(result.error).toBe('Se requiere autenticación multifactor')
    expect(supabase.from).not.toHaveBeenCalled()
    expect(rpc.mock.calls.every(([name]) => name === 'is_admin')).toBe(true)
  })

  it.each([
    ['añadir mensajes', () => appendSupportMessage('inválido', 'Consulta')],
    ['cerrar tickets', () => closeSupportTicket('inválido')],
    ['abrir detalles', () => getSupportTicket('inválido')],
    ['leer historial', () => getSupportTicketHistory('inválido')],
    ['subir adjuntos', () => uploadSupportAttachment('inválido', new FormData())],
  ] as const)('rechaza identificadores inválidos antes de %s', async (_, action) => {
    const client = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(action()).resolves.toEqual({ error: 'El ticket es inválido' })
    expect(client.rpc).not.toHaveBeenCalled()
    expect(client.from).not.toHaveBeenCalled()
  })

  it('rechaza una mesa en blanco sin abrir un reclamo', async () => {
    await expect(createSupportIssue({
      category: 'table_error', message: 'Desconexión', tableReference: '   ',
    })).resolves.toEqual({ error: 'El ID de mesa es obligatorio para este reclamo' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('un reclamo sin sesión no llega a la base', async () => {
    const client = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(createSupportIssue({ category: 'other', message: 'Consulta' }))
      .resolves.toEqual({ error: 'No autenticado' })
    expect(client.rpc).not.toHaveBeenCalled()
  })

  it.each([
    { error: { message: 'detalle privado' } },
    { data: null },
    { data: { success: true, message_id: 'mensaje' } },
    { data: { success: true, ticket_id: ticketId } },
  ])('no confirma un reclamo con recibo incompleto o fallido %j', async receipt => {
    const rpc = jest.fn().mockResolvedValue(receipt)
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    await expect(createSupportIssue({ category: 'table_error', message: 'Desconexión', tableReference: ' mesa 7 ' }))
      .resolves.toEqual({ error: 'No fue posible registrar el reclamo' })
    expect(rpc).toHaveBeenCalledWith('create_support_issue', {
      p_category: 'table_error', p_message: 'Desconexión', p_table_reference: 'mesa 7',
      p_transaction_reference: null, p_occurred_at: null,
    })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('distingue lista vacía autorizada de acceso denegado', async () => {
    const order = jest.fn().mockResolvedValue({ data: null, error: null })
    const client = queuedSupabase({
      tables: { support_tickets: [{ select: () => ({ order }) }] },
      rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(listAllTickets()).resolves.toEqual({ data: [] })
    expect(order).toHaveBeenCalledTimes(1)
    client.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } })
    await expect(listAllTickets()).resolves.toEqual({ error: 'Acceso denegado' })
    expect(client.from).toHaveBeenCalledTimes(1)
  })

  const adjustment = { ticketId, deltaCents: -100000, reason: 'Corrección del reclamo' }

  it.each([0, -1, 99_999, -100_001])('rechaza ajustes de %i centavos antes de contactar al servidor', async deltaCents => {
    await expect(resolveSupportIssueAdjustment({ ...adjustment, deltaCents })).resolves.toEqual({
      error: 'El ajuste debe ser múltiplo de $1.000 COP',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('no permite ajustar con sesión vencida', async () => {
    const client = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(resolveSupportIssueAdjustment(adjustment)).resolves.toEqual({ error: 'No autenticado' })
    expect(client.rpc).not.toHaveBeenCalled()
  })

  it.each([
    { error: { message: 'detalle privado' } },
    { data: null },
    { data: { success: true, balance_after: 0 } },
    { data: { success: true, ledger_id: 'asiento' } },
    ...[null, -1, '100000', 0.5, Number.MAX_SAFE_INTEGER + 1].map(balance_after => ({
      data: { success: true, ledger_id: 'asiento', balance_after },
    })),
    { data: { success: 'true', ledger_id: 'asiento', balance_after: 0 } },
    { data: { success: true, ledger_id: 71, balance_after: 0 } },
    { data: { success: true, ledger_id: '    ', balance_after: 0 } },
  ])('no confirma ni reintenta un ajuste sin recibo completo %j', async receipt => {
    const rpc = jest.fn().mockResolvedValueOnce({ data: true }).mockResolvedValueOnce(receipt)
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    await expect(resolveSupportIssueAdjustment(adjustment)).resolves.toEqual({ error: 'No fue posible aplicar el ajuste' })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('acepta saldo cero con recibo confirmado', async () => {
    const rpc = jest.fn().mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({
      data: { success: true, ledger_id: 'asiento', balance_after: 0 },
    })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    await expect(resolveSupportIssueAdjustment(adjustment)).resolves.toEqual({ data: { ledger_id: 'asiento', balance_after: 0 } })
  })
})

it('no escribe en soporte si Auth devuelve un error junto a un usuario residual',async ()=>{
  const supabase = queuedSupabase()
  supabase.auth.getUser.mockResolvedValueOnce({ data:{user}, error:{message:'sesión revocada'} })
  ;(createClient as jest.Mock).mockResolvedValueOnce(supabase)
  await expect(createSupportTicket(ticketId,'Consulta')).resolves.toEqual({error:'No autenticado'})
  expect(supabase.rpc).not.toHaveBeenCalled()
  expect(supabase.from).not.toHaveBeenCalled()
})
