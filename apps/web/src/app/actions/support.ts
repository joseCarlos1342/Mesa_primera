'use server'

import { tracked, normalizeReference } from '@/lib/tracking'

import { createClient } from '@/utils/supabase/server'
import { z } from 'zod'

// ─── Types ───────────────────────────────────────────────────

export type SupportTicketStatus = 'pending' | 'attended' | 'finalized'
const supportIssueCategories = ['deposit_missing', 'transfer_missing', 'withdrawal_missing', 'table_error', 'other'] as const
const supportTicketStatusSchema = z.enum(['pending', 'attended', 'finalized'])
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
})

const supportIssueAdjustmentSchema = z.object({
  ticketId: z.string().uuid('El ticket es inválido'),
  deltaCents: z.number().int().refine((amount) => amount !== 0 && amount % 100000 === 0, 'El ajuste debe ser múltiplo de $1.000 COP'),
  reason: z.string().trim().min(10, 'La justificación debe tener al menos 10 caracteres').max(500, 'La justificación es demasiado larga'),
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
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { supabase: null, user: null, error: 'No autenticado' } as const
  return { supabase, user, error: null } as const
}

async function isCallerAdmin(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data } = await supabase.rpc('is_admin' as never) as { data: boolean | null }
  return data === true
}

export async function createSupportIssue(input: z.input<typeof supportIssueSchema>): Promise<ActionResult<{ ticket_id: string; message_id: string; display_reference?: string }>> {
  const parsed = supportIssueSchema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'El reclamo es inválido' }

  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

  const issue = parsed.data
  const { data, error } = await supabase.rpc('create_support_issue', {
    p_category: issue.category,
    p_message: issue.message,
    p_transaction_reference: normalizeReference(issue.transactionReference ?? '') ?? (issue.transactionReference || null),
    p_table_reference: normalizeReference(issue.tableReference ?? '') ?? (issue.tableReference || null),
    p_occurred_at: issue.occurredAt || null,
  }) as { data: { success: boolean; error?: string; ticket_id?: string; message_id?: string } | null; error: { message: string } | null }

  if (error) return { error: 'No fue posible registrar el reclamo' }
  if (!data?.success || !data.ticket_id || !data.message_id) return { error: 'No fue posible registrar el reclamo' }
  return { data: (await tracked(supabase, 'issue', [{ ticket_id: data.ticket_id, message_id: data.message_id }], row => row.ticket_id))[0]! }
}

export async function resolveSupportIssueAdjustment(input: z.input<typeof supportIssueAdjustmentSchema>): Promise<ActionResult<{ ledger_id: string; balance_after: number }>> {
  const parsed = supportIssueAdjustmentSchema.safeParse(input)
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || 'El ajuste es inválido' }

  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }
  if (!await isCallerAdmin(supabase)) return { error: 'Acceso denegado' }

  const adjustment = parsed.data
  const { data, error } = await supabase.rpc('resolve_support_issue_adjustment', {
    p_ticket_id: adjustment.ticketId,
    p_delta_cents: adjustment.deltaCents,
    p_reason: adjustment.reason,
  }) as { data: { success: boolean; error?: string; ledger_id?: string; balance_after?: number } | null; error: { message: string } | null }

  if (error) return { error: 'No fue posible aplicar el ajuste' }
  if (!data?.success || !data.ledger_id || data.balance_after === undefined) return { error: 'No fue posible aplicar el ajuste' }
  return { data: { ledger_id: data.ledger_id, balance_after: data.balance_after } }
}

// ─── Create Ticket ──────────────────────────────────────────

export async function createSupportTicket(ticketId: string, message: string): Promise<ActionResult<{ ticket_id: string; message_id: string; display_reference?: string }>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  const trimmed = message.trim()
  if (!trimmed) return { error: 'El mensaje no puede estar vacío' }
  if (trimmed.length > 5000) return { error: 'El mensaje es demasiado largo' }

  // Create ticket
  const { error: tError } = await supabase
    .from('support_tickets')
    .insert({
      id: ticketId,
      user_id: user.id,
      status: 'pending',
      last_message_from: 'player',
      last_message_preview: trimmed.slice(0, 100),
      message_count: 1,
    })

  if (tError) return { error: 'No fue posible crear el ticket' }

  // Insert first message
  const { data: msg, error: mError } = await supabase
    .from('support_messages')
    .insert({
      user_id: user.id,
      message: trimmed,
      from_admin: false,
      ticket_id: ticketId,
      is_resolved: false,
    })
    .select('id')
    .single()

  if (mError) return { error: 'No fue posible guardar el mensaje' }

  return { data: (await tracked(supabase, 'ticket', [{ ticket_id: ticketId, message_id: msg.id }], row => row.ticket_id))[0]! }
}

// ─── Append Message ─────────────────────────────────────────

export async function appendSupportMessage(
  ticketId: string,
  message: string
): Promise<ActionResult<{ message_id: string; from: 'player' | 'admin' }>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  const trimmed = message.trim()
  if (!trimmed) return { error: 'El mensaje no puede estar vacío' }
  if (trimmed.length > 5000) return { error: 'El mensaje es demasiado largo' }

  const admin = await isCallerAdmin(supabase)

  // Use RPC for atomic ticket validation + message insert
  const { data, error } = await supabase.rpc('append_support_message', {
    p_ticket_id: ticketId,
    p_message: trimmed,
    p_from_admin: admin,
  }) as { data: { success: boolean; error?: string; message_id?: string; from?: string } | null; error: any }

  if (error) return { error: 'No fue posible enviar el mensaje' }
  if (!data?.success) return { error: 'No fue posible enviar el mensaje' }

  return {
    data: {
      message_id: data.message_id!,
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

  const admin = await isCallerAdmin(supabase)

  const { data, error } = await supabase.rpc('close_support_ticket', {
    p_ticket_id: ticketId,
    p_role: admin ? 'admin' : 'player',
  }) as { data: { success: boolean; error?: string; closed_by_role?: string } | null; error: any }

  if (error) return { error: 'No fue posible cerrar el ticket' }
  if (!data?.success) return { error: 'No fue posible cerrar el ticket' }

  return { data: { closed_by_role: (data.closed_by_role as 'player' | 'admin') || (admin ? 'admin' : 'player') } }
}

// ─── Get Ticket ─────────────────────────────────────────────

export async function getSupportTicket(ticketId: string): Promise<ActionResult<SupportTicket>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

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

  const [msgResult, attResult] = await Promise.all([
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

  if (msgResult.error) return { error: 'No fue posible cargar el historial' }

  return {
    data: {
      messages: (msgResult.data || []) as SupportMessage[],
      attachments: (attResult.data || []) as SupportAttachment[],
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

export async function listAllTickets(filter?: SupportTicketStatus, ticketId?: string): Promise<ActionResult<Array<SupportTicket & { user: { username: string; full_name: string; avatar_url: string | null } }>>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }
  if (!await isCallerAdmin(supabase)) return { error: 'Acceso denegado' }
  if (filter !== undefined && !supportTicketStatusSchema.safeParse(filter).success) {
    return { error: 'Filtro de tickets inválido' }
  }

  let query = supabase
    .from('support_tickets')
    .select('*, user:profiles(username, full_name, avatar_url)')
    .order('updated_at', { ascending: false })

  if (ticketId && !z.uuid().safeParse(ticketId).success) return { error: 'El ticket es inválido' }
  if (ticketId) query = query.eq('id', ticketId)
  if (filter) {
    query = query.eq('status', filter)
  }

  const { data, error } = await query

  if (error) return { error: 'No fue posible cargar los tickets' }
  const rows = (data ?? []) as unknown as Array<SupportTicket & { user: { username: string; full_name: string; avatar_url: string | null } }>
  return { data: await tracked(supabase, 'ticket', rows, row => row.id) }
}

// ─── Upload Attachment ──────────────────────────────────────

export async function uploadSupportAttachment(
  ticketId: string,
  formData: FormData
): Promise<ActionResult<SupportAttachment>> {
  const { supabase, user, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase || !user) return { error: authError || 'No autenticado' }

  const file = formData.get('file') as File | null
  if (!file) return { error: 'No se proporcionó archivo' }

  // Validate file
  const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']
  const MAX_SIZE = 10 * 1024 * 1024 // 10 MB

  if (!ALLOWED_TYPES.includes(file.type)) {
    return { error: 'Tipo de archivo no permitido. Solo imágenes (JPG, PNG, WebP, GIF) y PDF.' }
  }
  if (file.size > MAX_SIZE) {
    return { error: 'El archivo no puede superar 10 MB' }
  }

  // Check ticket exists and is open
  const { data: ticket, error: tErr } = await supabase
    .from('support_tickets')
    .select('id, status, user_id')
    .eq('id', ticketId)
    .single()

  if (tErr || !ticket) return { error: 'Ticket no encontrado' }
  if (ticket.status === 'finalized') return { error: 'El ticket está finalizado' }

  const admin = await isCallerAdmin(supabase)
  if (ticket.user_id !== user.id && !admin) {
    return { error: 'No autorizado' }
  }

  // Upload to storage
  const ext = file.name.split('.').pop() || 'bin'
  const storagePath = `${user.id}/${ticketId}/${Date.now()}.${ext}`

  const { error: uploadError } = await supabase.storage
    .from('support-attachments')
    .upload(storagePath, file)

  if (uploadError) return { error: 'No fue posible subir el adjunto' }

  // Record metadata
  const { data: attachment, error: insertError } = await supabase
    .from('support_attachments')
    .insert({
      ticket_id: ticketId,
      uploaded_by: user.id,
      storage_path: storagePath,
      file_name: file.name.slice(0, 255),
      mime_type: file.type,
      size_bytes: file.size,
    })
    .select()
    .single()

  if (insertError) return { error: 'No fue posible registrar el adjunto' }

  // Update counter
  await supabase
    .from('support_tickets')
    .update({ attachment_count: (ticket as any).attachment_count + 1, updated_at: new Date().toISOString() })
    .eq('id', ticketId)

  return { data: attachment as SupportAttachment }
}

// ─── Get Attachment URL (signed) ────────────────────────────

export async function getSupportAttachmentUrl(storagePath: string): Promise<ActionResult<string>> {
  const { supabase, error: authError } = await getAuthenticatedUser()
  if (authError || !supabase) return { error: authError || 'No autenticado' }

  if (!storagePath || typeof storagePath !== 'string' || storagePath.includes('..')) {
    return { error: 'Ruta de adjunto inválida' }
  }

  const hasControlChars = Array.from(storagePath).some((c) => {
    const codePoint = c.codePointAt(0) ?? 0;
    return codePoint <= 31;
  });

  if (hasControlChars) return { error: 'Ruta de adjunto inválida' }

  const { data, error } = await supabase.storage
    .from('support-attachments')
    .createSignedUrl(storagePath, 3600)

  if (error || !data?.signedUrl) return { error: 'No se pudo generar la URL del adjunto' }
  return { data: data.signedUrl }
}
