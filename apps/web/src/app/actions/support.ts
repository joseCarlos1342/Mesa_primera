'use server'

import { tracked, normalizeReference } from '@/lib/tracking'

import { createClient as createServiceClient } from '@supabase/supabase-js'
import { getAdminSupabaseEnv } from '@/utils/supabase/env'
import { createClient } from '@/utils/supabase/server'
import { z } from 'zod'
import { reportLimit } from '@/lib/beta-report'
import { checkDistributedRateLimit, getClientIp } from '@/utils/redis'
import { hasAal2 } from './admin-guard'

// ─── Types ───────────────────────────────────────────────────

export type SupportTicketStatus = 'pending' | 'attended' | 'finalized'
const supportIssueCategories = ['deposit_missing', 'transfer_missing', 'withdrawal_missing', 'table_error', 'other', 'beta_bug'] as const
const supportTicketStatusSchema = z.enum(['pending', 'attended', 'finalized'])
const ticketIdSchema = z.string().uuid()
const messageSchema = z.string().trim().min(1, 'El mensaje no puede estar vacío').max(5000, 'El mensaje es demasiado largo')
const attachmentExtensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['application/pdf', 'pdf'],
])
// Antes se usaba Date.now() y el último segmento del nombre (incluso el nombre entero sin punto).
const attachmentPath = z.string().max(1024).refine(path => {
  const [uploader, ticket, file, extra] = path.split('/')
  return extra === undefined && ticketIdSchema.safeParse(uploader).success && ticketIdSchema.safeParse(ticket).success &&
    (/^[a-f0-9-]{1,36}\.(jpg|png|webp|gif|pdf)$/.test(file) || /^\d{13}\.[a-zA-Z0-9_ ()-]+$/.test(file))
})
export type SupportIssueCategory = (typeof supportIssueCategories)[number]

const supportIssueSchema = z.object({
  category: z.enum(supportIssueCategories),
  message: z.string().trim().min(1, 'La descripción es obligatoria').max(5000, 'El mensaje es demasiado largo'),
  transactionReference: z.string().trim().max(128).optional(),
  tableReference: z.string().trim().max(128).optional(),
  occurredAt: z.string().datetime().optional(),
}).superRefine((issue, context) => {
  if (['deposit_missing', 'transfer_missing', 'withdrawal_missing'].includes(issue.category) && !issue.transactionReference) {
    context.addIssue({ code: 'custom', message: 'El ID de transacción es obligatorio para este reclamo', path: ['transactionReference'] })
  }
  if (issue.category === 'table_error' && !issue.tableReference) {
    context.addIssue({ code: 'custom', message: 'El ID de mesa es obligatorio para este reclamo', path: ['tableReference'] })
  }
  if (issue.category === 'beta_bug' && issue.message.length > 2000) {
    context.addIssue({ code: 'custom', message: 'El reporte no puede superar 2.000 caracteres', path: ['message'] })
  }
  if (issue.category === 'beta_bug' && (issue.transactionReference || issue.tableReference || issue.occurredAt)) {
    context.addIssue({ code: 'custom', message: 'Los reportes de beta no admiten referencias adicionales' })
  }
})

export interface SupportTicket {
  display_reference?: string
  id: string
  user_id: string
  status: SupportTicketStatus
  closed_at: string | null
  closed_by: string | null
  closed_by_role: 'player' | 'admin' | null
  last_message_at: string
  last_message_from: 'player' | 'admin'
  last_message_preview: string | null
  message_count: number
  attachment_count: number
  created_at: string
  updated_at: string
}

export interface SupportMessage {
  id: string
  user_id: string
  ticket_id: string
  message: string
  from_admin: boolean
  is_resolved: boolean
  created_at: string
  read_at: string | null
}

export interface SupportAttachment {
  id: string
  ticket_id: string
  message_id: string | null
  uploaded_by: string
  storage_path: string
  file_name: string
  mime_type: string
  size_bytes: number
  created_at: string
}

type ActionResult<T = void> = { data: T; error?: never } | { data?: never; error: string }

// ─── Helpers ─────────────────────────────────────────────────

async function getAuthenticatedUser() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { supabase: null, user: null, error: 'No autenticado' } as const
  return { supabase, user, error: null } as const
}

// Redis limita intentos. La base cuenta altas efectivas y devuelve el recibo
// del ticket o reporte ya creado aunque el jugador haya agotado sus tres altas.
const writeLimits = {
  ticket: { user: 9, ip: 60, seconds: 600, error: 'Límite de tickets alcanzado. Inténtalo en 10 minutos.' },
  issue: { user: 9, ip: 60, seconds: 600, error: reportLimit },
  message: { user: 30, ip: 180, seconds: 60, error: 'Límite de mensajes alcanzado. Inténtalo en un minuto.' },
  close: { user: 30, ip: 180, seconds: 60, error: 'Demasiados cierres de tickets. Inténtalo en un minuto.' },
  attachment: { user: 10, ip: 60, seconds: 600, error: 'Límite de adjuntos alcanzado. Inténtalo en 10 minutos.' },
}

async function checkWriteLimit(operation: keyof typeof writeLimits, userId: string) {
  const limit = writeLimits[operation]
  const prefix = 'beta1:support:' + operation
  try {
    const ip = await getClientIp()
    const results = await Promise.all([
      checkDistributedRateLimit(prefix + ':user:' + userId, limit.user, limit.seconds),
      checkDistributedRateLimit(prefix + ':ip:' + ip, limit.ip, limit.seconds),
    ])
    return results.every(result => result.success === true) ? null : limit.error
  } catch {
    return 'No pudimos comprobar el límite de soporte. Inténtalo más tarde.'
  }
}

async function supportAccess(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data, error } = await supabase.rpc('is_admin')
  if (error || typeof data !== 'boolean') return { error: 'Acceso denegado' } as const
  if (data && !await hasAal2(supabase)) return { error: 'Se requiere autenticación multifactor' } as const
  return { admin: data, error: null } as const
}

export async function createSupportIssue(input: z.input<typeof supportIssueSchema>): Promise<ActionResult<{ ticket_id: string; message_id: string; display_reference?: string }>> {
  const parsed = supportIssueSchema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'El reclamo es inválido' }

  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }
  const limited = await checkWriteLimit('issue', user.id)
  if (limited) return { error: limited }

  const issue = parsed.data
  const { data, error } = await supabase.rpc('create_support_issue', {
    p_category: issue.category,
    p_message: issue.message,
    p_transaction_reference: normalizeReference(issue.transactionReference ?? '') ?? (issue.transactionReference || null),
    p_table_reference: normalizeReference(issue.tableReference ?? '') ?? (issue.tableReference || null),
    p_occurred_at: issue.occurredAt || null,
  }) as { data: { success: boolean; code?: string; error?: string; ticket_id?: string; message_id?: string } | null; error: { message: string; code?: string } | null }

  if (error?.code === 'P0429') return { error: reportLimit }
  if (error) return { error: 'No fue posible registrar el reclamo' }
  if (data?.code === 'beta_limit') return { error: reportLimit }
  if (!data?.success || !data.ticket_id || !data.message_id) return { error: 'No fue posible registrar el reclamo' }
  return { data: (await tracked(supabase, 'issue', [{ ticket_id: data.ticket_id, message_id: data.message_id }], row => row.ticket_id))[0]! }
}

export async function resolveSupportIssueAdjustment(_input: {
  ticketId: string; deltaCents: number; reason: string
}) {
  return { error: 'Los ajustes de saldo están deshabilitados en Beta 1.' }
}

// ─── Create Ticket ──────────────────────────────────────────

export async function createSupportTicket(ticketId: string, message: string): Promise<ActionResult<{ ticket_id: string; message_id: string; display_reference?: string }>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const parsed = messageSchema.safeParse(message)
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const limited = await checkWriteLimit('ticket', user.id)
  if (limited) return { error: limited }
  const { data, error } = await supabase.rpc('create_support_ticket', {
    p_ticket_id: ticketId, p_message: parsed.data,
  })
  if (error?.code === 'P0429') return { error: writeLimits.ticket.error }
  if (error || data?.success !== true || data.ticket_id !== ticketId || !ticketIdSchema.safeParse(data.message_id).success) {
    return { error: 'No fue posible crear el ticket' }
  }
  return { data: { ticket_id: ticketId, message_id: data.message_id,
    ...(data.display_reference && { display_reference: data.display_reference }) } }
}

// ─── Append Message ─────────────────────────────────────────

export async function appendSupportMessage(
  ticketId: string,
  message: string
): Promise<ActionResult<{ message_id: string; from: 'player' | 'admin' }>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const parsed = messageSchema.safeParse(message)
  if (!parsed.success) return { error: parsed.error.issues[0].message }
  const limited = await checkWriteLimit('message', user.id)
  if (limited) return { error: limited }
  const { admin, error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }

  // Use RPC for atomic ticket validation + message insert
  const { data, error } = await supabase.rpc('append_support_message', {
    p_ticket_id: ticketId,
    p_message: parsed.data,
    p_from_admin: admin,
  }) as { data: { success: boolean; message_id?: string; from?: string } | null; error: { code?: string } | null }

  if (error?.code === 'P0429') return { error: writeLimits.message.error }
  if (error) return { error: 'No fue posible enviar el mensaje' }
  if (!data?.success || !data.message_id) return { error: 'No fue posible enviar el mensaje' }

  return {
    data: {
      message_id: data.message_id,
      from: (data.from as 'player' | 'admin') || (admin ? 'admin' : 'player'),
    },
  }
}

// ─── Close Ticket ───────────────────────────────────────────

export async function closeSupportTicket(
  ticketId: string
): Promise<ActionResult<{ closed_by_role: 'player' | 'admin' }>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const limited = await checkWriteLimit('close', user.id)
  if (limited) return { error: limited }
  const { admin, error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }

  const { data, error } = await supabase.rpc('close_support_ticket', {
    p_ticket_id: ticketId,
    p_role: admin ? 'admin' : 'player',
  }) as { data: { success: boolean; closed_by_role?: string } | null; error: unknown }

  if (error) return { error: 'No fue posible cerrar el ticket' }
  if (!data?.success) return { error: 'No fue posible cerrar el ticket' }

  return { data: { closed_by_role: (data.closed_by_role as 'player' | 'admin') || (admin ? 'admin' : 'player') } }
}

// ─── Get Ticket ─────────────────────────────────────────────

export async function getSupportTicket(ticketId: string): Promise<ActionResult<SupportTicket>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const { error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }
  const { data, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .single()

  if (error) return { error: 'No fue posible cargar el ticket' }
  return { data: (await tracked(supabase, 'ticket', [data as SupportTicket], row => row.id))[0]! }
}

// ─── Get Ticket History (messages + attachments) ────────────

export async function getSupportTicketHistory(ticketId: string): Promise<ActionResult<{
  messages: SupportMessage[]
  attachments: SupportAttachment[]
}>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const { error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }
  const [msgResult, attResult] = await Promise.allSettled([
    supabase
      .from('support_messages')
      .select('*')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true }),
    supabase
      .from('support_attachments')
      .select('*')
      .eq('ticket_id', ticketId)
      .order('created_at', { ascending: true }),
  ])

  if (msgResult.status === 'rejected' || msgResult.value.error) return { error: 'No fue posible cargar el historial' }
  const attachments = attResult.status === 'fulfilled' && !attResult.value.error ? attResult.value.data : []

  return {
    data: {
      messages: (msgResult.value.data || []) as SupportMessage[],
      attachments: (attachments || []) as SupportAttachment[],
    },
  }
}

// ─── List User Tickets ──────────────────────────────────────

export async function listUserTickets(): Promise<ActionResult<SupportTicket[]>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  const { data, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('user_id', user.id)
    .order('updated_at', { ascending: false })

  if (error) return { error: 'No fue posible cargar tus tickets' }
  return { data: await tracked(supabase, 'ticket', (data || []) as SupportTicket[], row => row.id) }
}

// ─── List All Tickets (admin) ───────────────────────────────

type AdminSupportTicket = SupportTicket & { user: { username: string; full_name: string; avatar_url: string | null } }

export async function listAllTickets(filter?: SupportTicketStatus, ticketId?: string): Promise<ActionResult<AdminSupportTicket[]>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }
  const { admin, error: denied } = await supportAccess(supabase)
  if (!admin) return { error: denied || 'Acceso denegado' }
  if (filter !== undefined && !supportTicketStatusSchema.safeParse(filter).success) {
    return { error: 'Filtro de tickets inválido' }
  }

  if (ticketId !== undefined && !ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }

  let query = supabase
    .from('support_tickets')
    .select('*, user:profiles(username, full_name, avatar_url)')
    .order('updated_at', { ascending: false })

  if (ticketId) query = query.eq('id', ticketId)
  if (filter) {
    query = query.eq('status', filter)
  }

  const { data, error } = await query

  if (error) return { error: 'No fue posible cargar los tickets' }
  return { data: await tracked(supabase, 'ticket', (data ?? []) as unknown as AdminSupportTicket[], row => row.id) }
}

// ─── Upload Attachment ──────────────────────────────────────

export async function uploadSupportAttachment(
  ticketId: string,
  formData: FormData
): Promise<ActionResult<SupportAttachment>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  if (!ticketIdSchema.safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  const file = formData instanceof FormData && formData.get('file')
  if (!(file instanceof File) || !file.size) return { error: 'No se proporcionó archivo' }

  // Validate file
  const ext = attachmentExtensions.get(file.type)
  const MAX_SIZE = 10 * 1024 * 1024 // 10 MB

  if (!ext) {
    return { error: 'Tipo de archivo no permitido. Solo imágenes (JPG, PNG, WebP, GIF) y PDF.' }
  }
  if (file.size > MAX_SIZE) {
    return { error: 'El archivo no puede superar 10 MB' }
  }

  const limited = await checkWriteLimit('attachment', user.id)
  if (limited) return { error: limited }
  const { admin, error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }
  const { data: ticket, error: tErr } = await supabase
    .from('support_tickets')
    .select('id, status, user_id')
    .eq('id', ticketId)
    .single()

  if (tErr || !ticket) return { error: 'Ticket no encontrado' }
  if (ticket.status === 'finalized') return { error: 'El ticket está finalizado' }

  if (ticket.user_id !== user.id && !admin) {
    return { error: 'No autorizado' }
  }

  // Upload to storage
  const storagePath = `${user.id}/${ticketId}/${crypto.randomUUID()}.${ext}`

  const { error: uploadError } = await supabase.storage
    .from('support-attachments')
    .upload(storagePath, file)

  if (uploadError) return { error: 'No fue posible subir el adjunto' }

  const register = async () => supabase.rpc('register_support_attachment', {
    p_ticket_id: ticketId,
    p_storage_path: storagePath,
    p_file_name: file.name.trim().slice(0, 255) || `adjunto.${ext}`,
  })
  const result = await register().catch(() => null)
  const attachment = result?.data
  if (!result || result.error || attachment?.storage_path !== storagePath || !attachment.id) {
    try {
      // Un cliente SSR con cookies podría verificar la ausencia bajo la RLS del usuario.
      const { url, serviceRoleKey } = getAdminSupabaseEnv()
      const adminClient = createServiceClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      })
      // Confirmar que la fila no se persistió antes de eliminar el objeto en Storage
      // (evita borrar un adjunto ya registrado si solo se perdió la respuesta de red).
      const { data: existing, error: verifyError } = await adminClient
        .from('support_attachments')
        .select('id,ticket_id,message_id,uploaded_by,storage_path,file_name,mime_type,size_bytes,created_at')
        .eq('storage_path', storagePath)
        .maybeSingle()
      if (verifyError === null && existing?.id && existing.storage_path === storagePath
        && existing.ticket_id === ticketId && existing.uploaded_by === user.id) {
        return { data: existing }
      }
      // Tras un corte, la transacción puede seguir abierta aunque todavía no se vea la fila.
      const rejected = ['P0001', 'P0429', '42501', '23505', '23514'].includes(result?.error?.code ?? '')
      if (rejected && verifyError === null && existing === null) {
        await adminClient.storage.from('support-attachments').remove([storagePath])
      }
    } catch {
      // Limpieza best-effort; no ocultar el error real de registro.
    }
    return { error: result?.error?.code === 'P0429' ? writeLimits.attachment.error : 'No fue posible registrar el adjunto' }
  }

  return { data: attachment as SupportAttachment }
}

// ─── Get Attachment URL (signed) ────────────────────────────

export async function getSupportAttachmentUrl(storagePath: string): Promise<ActionResult<string>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

  if (!attachmentPath.safeParse(storagePath).success) {
    return { error: 'Ruta de adjunto inválida' }
  }

  const { error: denied } = await supportAccess(supabase)
  if (denied) return { error: denied }
  const { data: attachment, error: lookupError } = await supabase
    .from('support_attachments')
    .select('storage_path')
    .eq('storage_path', storagePath)
    .single()
  if (lookupError || attachment?.storage_path !== storagePath) return { error: 'No se pudo generar la URL del adjunto' }

  const { data, error } = await supabase.storage
    .from('support-attachments')
    .createSignedUrl(storagePath, 300)

  if (error || !data?.signedUrl) return { error: 'No se pudo generar la URL del adjunto' }
  return { data: data.signedUrl }
}
