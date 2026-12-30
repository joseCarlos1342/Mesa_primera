'use server'

import { createClient } from '@/utils/supabase/server'
import { MAX_TRANSFER_CENTS, MIN_TRANSFER_CENTS } from '@/lib/transfer-amount'
import { normalizePhone } from '@/lib/phone'
import { redis } from '@/utils/redis'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'
import { z } from 'zod'

/** Canal Redis que el motor escucha para releer del ledger el saldo de un jugador sentado. */
const WALLET_CREDIT_CHANNEL = 'wallet_credit'

const phoneSchema = z.string().min(6).max(20).regex(/^\+?[0-9\s-]+$/, 'Número de teléfono inválido')

const transferSchema = z.object({
  operationId: z.string().uuid('Operación inválida'),
  recipientId: z.string().uuid('ID de destinatario inválido'),
  amountCents: z.number().int().min(MIN_TRANSFER_CENTS, 'El monto mínimo es $1.000')
    .max(MAX_TRANSFER_CENTS, 'El máximo por transferencia es $500.000')
    .refine(v => v % MIN_TRANSFER_CENTS === 0, 'El monto debe ser múltiplo de $1.000 COP'),
})

async function limitTransfer(action: 'transfer_lookup' | 'transfer_player', userId: string) {
  const network = await enforceRateLimiting(action, action === 'transfer_lookup' ? 30 : 10, 60)
  if (!network.success) return network
  return enforceRateLimiting(action, 10, 60, userId)
}

/** Solo lectura. La sesión y RLS delimitan los recibos que se pueden recuperar. */
export async function getTransferReceipt(expectedSender: string, operationId: string): Promise<number | null> {
  if (!transferSchema.shape.operationId.safeParse(operationId).success) return null
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user || user.id !== expectedSender) return null
  const { data, error } = await supabase.from('player_transfers')
    .select('amount_cents').eq('sender_id', user.id).eq('operation_id', operationId).maybeSingle()
  if (error) return null
  const amount = transferSchema.shape.amountCents.safeParse(data?.amount_cents)
  return amount.success ? amount.data : null
}

/**
 * Busca un usuario por número de teléfono para transferencia.
 * Usa RPC SECURITY DEFINER que accede a auth.users.phone.
 */
export async function lookupUserByPhone(phone: string) {
  const supabase = await createClient()

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No autenticado' }

  const parsed = phoneSchema.safeParse(phone)
  if (!parsed.success) return { error: 'Número de teléfono inválido' }

  const rl = await limitTransfer('transfer_lookup', user.id)
  if (!rl.success) return { error: rl.error }
  const normalizedPhone = normalizePhone(parsed.data)

  const { data, error } = await supabase.rpc('lookup_user_by_phone', {
    p_phone: normalizedPhone,
  })

  if (error) {
    console.error('[transfer] No se pudo consultar al destinatario.')
    return { error: 'Error al buscar usuario' }
  }

  if (!data?.found) {
    return { error: data?.error || 'Número no registrado en la plataforma' }
  }

  return {
    user: {
      id: data.user_id,
      username: data.username,
      avatar_url: data.avatar_url,
      level: data.level,
    }
  }
}

/**
 * Transferencia desde la Billetera (`transfer_from_wallet`). El emisor es siempre
 * la sesión. `operationId` lo genera el cliente al confirmar y se reutiliza en
 * cada reintento: la base devuelve el mismo recibo y nunca cobra dos veces.
 * `retryable` es true ante un fallo transitorio y false ante un rechazo de la base.
 * Si se interrumpió antes de la consulta, se omite para conservar el estado anterior.
 */
export async function transferToPlayer(operationId: string, recipientId: string, amountCents: number, expectedSender?: string) {
  const supabase = await createClient()

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No autenticado' }

  if (expectedSender !== undefined && expectedSender !== user.id) {
    return { error: 'La sesión cambió. Vuelve a abrir la billetera.' }
  }

  const parsed = transferSchema.safeParse({ operationId, recipientId, amountCents })
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message }
  }

  const rl = await limitTransfer('transfer_player', user.id)
  if (!rl.success) return { error: rl.error }

  const { data, error } = await supabase.rpc('transfer_from_wallet', {
    p_operation_id: parsed.data.operationId,
    p_recipient_id: parsed.data.recipientId,
    p_amount_cents: parsed.data.amountCents,
  })

  if (error) {
    console.error('[transfer] No se recibió confirmación de la billetera.')
    return { error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true }
  }

  if (data?.success !== true && typeof data?.error === 'string' && data.error.trim()) {
    return { error: data.error as string, retryable: false }
  }

  if (data?.success !== true || data.error != null ||
      data.operation_id !== parsed.data.operationId.toLowerCase() ||
      data.recipient_id !== parsed.data.recipientId.toLowerCase() ||
      data.amount_cents !== parsed.data.amountCents ||
      !Number.isSafeInteger(data.sender_balance_after) || data.sender_balance_after < 0) {
    return { error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true }
  }

  // Si el receptor está sentado, su mesa relee el ledger (solo se envía el userId).
  try {
    await redis.publish(WALLET_CREDIT_CHANNEL, JSON.stringify({ userId: data.recipient_id }))
  } catch {
    console.warn('[transfer] No se pudo avisar a la mesa del receptor.')
  }

  return {
    success: true,
    operationId: data.operation_id as string,
    ...(typeof data.display_reference === 'string' && /^TRF-[1-9]\d*$/.test(data.display_reference)
      ? { display_reference: data.display_reference } : {}),
    senderBalanceAfter: data.sender_balance_after as number,
    recipientName: data.recipient_name as string,
    amountCents: data.amount_cents as number,
  }
}
