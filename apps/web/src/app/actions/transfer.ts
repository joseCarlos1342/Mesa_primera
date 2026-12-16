'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { prepareBetaPlayer } from '@/lib/security/beta-campaign'
import { checkDistributedRateLimit, getClientIp } from '@/utils/redis'
import { betaTransferAmount } from '@/lib/beta-credits'

// El flujo real queda cerrado también para llamadas directas de clientes anteriores.
const unavailable = 'Las transferencias de dinero no están disponibles en Beta 1.'

export async function lookupUserByPhone(_phone: string) {
  return { error: unavailable }
}

export async function transferToPlayer(_operationId: string, _recipientId: string, _amountCents: number) {
  return { error: unavailable }
}

const aliasSchema = z.string().trim().regex(/^[\p{L}\p{N}_]{3,20}$/u)
const recipientSchema = z.object({ id: z.uuid(), username: aliasSchema })
const requestSchema = z.object({ operationId: z.uuid().toLowerCase(), recipientId: z.uuid().toLowerCase(), amountCents: betaTransferAmount })
const receiptSchema = z.object({
  success: z.literal(true), idempotent: z.boolean(), sender_id: z.uuid(), recipient_id: z.uuid(),
  display_reference: z.string().regex(/^TRF-[1-9]\d*$/).nullish(),
  operation_id: z.uuid(), amount_cents: betaTransferAmount, sender_balance_after: z.int().min(5_000_000),
})

async function checkAccess(action: 'lookup' | 'send' | 'status') {
  const access = await prepareBetaPlayer()
  if (!access.supabase) return { error: access.error }
  try {
    const ip = await getClientIp()
    const prefix = 'beta1:transfer:' + action
    const attempts = action === 'send' ? 5 : 15
    const limits = await Promise.all([
      checkDistributedRateLimit(prefix + ':ip:' + ip, attempts * 6, 60),
      checkDistributedRateLimit(prefix + ':player:' + access.userId, attempts, 60),
    ])
    if (limits.some(limit => !limit.success)) return { error: 'Espera un minuto antes de volver a intentarlo.' }
    return { supabase: access.supabase, userId: access.userId }
  } catch {
    return { error: 'Los envíos de fichas no están disponibles en este momento.' }
  }
}

const statusError = 'No pudimos comprobar tu cupo de envío. Vuelve a intentarlo.'

export async function getBetaTransferStatus(): Promise<{ used: boolean } | { error: string }> {
  const access = await checkAccess('status')
  if (!access.supabase) return { error: access.error }
  try {
    const { data, error } = await access.supabase.from('ledger').select('id')
      .eq('user_id', access.userId).eq('type', 'demo_transfer').eq('direction', 'debit').maybeSingle()
    if (error || (data !== null && !z.uuid().safeParse(data?.id).success)) return { error: statusError }
    return { used: data !== null }
  } catch {
    return { error: statusError }
  }
}

export async function lookupBetaRecipient(alias: string): Promise<
  { user: z.infer<typeof recipientSchema>; error?: never } | { error: string; user?: never }
> {
  const parsed = aliasSchema.safeParse(alias)
  if (!parsed.success) return { error: 'Revisa el apodo del jugador.' }
  const access = await checkAccess('lookup')
  if (!access.supabase) return { error: access.error }
  const missing = { error: 'No encontramos a otro jugador con ese apodo exacto.' }
  try {
    const { data, error } = await access.supabase.rpc('search_player_aliases', {
      p_query: parsed.data,
    }).abortSignal(AbortSignal.timeout(5_000))
    if (error || !Array.isArray(data)) return missing
    const match = recipientSchema.safeParse(data.find(row => row?.username === parsed.data))
    if (!match.success || match.data.id === access.userId) return missing
    return { user: match.data }
  } catch {
    return { error: 'No pudimos consultar el apodo. Vuelve a intentarlo.' }
  }
}

const rejections = new Map([
  ['Envío ya utilizado', 'Ya utilizaste tu único envío de Beta 1. Consulta el historial.'],
  ['Saldo insuficiente', 'Deben quedarte al menos 50.000 fichas para jugar.'],
  ['Envío no disponible', 'Ambos jugadores deben tener la cuenta habilitada y estar fuera de la mesa.'],
  ['Solicitud inválida', 'Revisa la cantidad y el destinatario.'],
  ['Operación en conflicto', 'La referencia ya existe con otros datos. Revisa el historial.'],
])

function rejected(error: string, retryable = false) {
  return { success: false as const, error, retryable }
}

export async function sendBetaTransfer(operation: string, recipient: string, amountCents: number) {
  const input = requestSchema.safeParse({ operationId: operation, recipientId: recipient, amountCents })
  if (!input.success) return rejected('Revisa el envío. Solo puedes enviar de 1.000 a 50.000 fichas en múltiplos de 1.000.')
  const { operationId, recipientId } = input.data
  const access = await checkAccess('send')
  if (!access.supabase) return rejected(access.error)
  if (access.userId === recipientId) return rejected('Elige a otro jugador.')
  const uncertain = rejected('No pudimos confirmar el envío. Consulta el historial o reintenta la misma solicitud.', true)
  try {
    const { data, error } = await access.supabase.rpc('transfer_beta_wallet', {
      p_operation_id: operationId, p_recipient_id: recipientId, p_amount_cents: amountCents,
    }).abortSignal(AbortSignal.timeout(8_000))
    if (error) {
      const message = rejections.get(error.message)
      return message ? rejected(message) : uncertain
    }
    const receipt = receiptSchema.safeParse(data)
    if (!receipt.success || receipt.data.operation_id !== operationId || receipt.data.sender_id !== access.userId
      || receipt.data.recipient_id !== recipientId || receipt.data.amount_cents !== amountCents) return uncertain

    revalidatePath('/wallet')
    revalidatePath('/wallet/history')
    revalidatePath('/dashboard')
    return { success: true as const, operationId, amountCents, display_reference: receipt.data.display_reference ?? undefined, senderBalanceAfter: receipt.data.sender_balance_after }
  } catch {
    return uncertain
  }
}
