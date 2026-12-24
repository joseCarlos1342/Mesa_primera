'use server'

import { createClient } from '@/utils/supabase/server'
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
  amountCents: z.number().int().min(100000, 'El monto mínimo es $1.000')
    .max(50000000, 'El máximo por transferencia es $500.000')
    .refine(v => v % 100000 === 0, 'El monto debe ser múltiplo de $1.000 COP'),
})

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

  const normalizedPhone = normalizePhone(parsed.data)

  const { data, error } = await supabase.rpc('lookup_user_by_phone', {
    p_phone: normalizedPhone,
  })

  if (error) {
    console.error('[transfer] lookupUserByPhone error:', error)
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
 * `retryable` indica un fallo transitorio que se puede reintentar.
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

  const rl = await enforceRateLimiting('transfer_player', 10, 60)
  if (!rl.success) return { error: rl.error }

  const { data, error } = await supabase.rpc('transfer_from_wallet', {
    p_operation_id: parsed.data.operationId,
    p_recipient_id: parsed.data.recipientId,
    p_amount_cents: parsed.data.amountCents,
  })

  if (error) {
    console.error('[transfer] transfer_from_wallet error:', error.message)
    return { error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true }
  }

  if (data?.error) {
    return { error: data.error as string }
  }

  if (data?.success !== true ||
      data.operation_id !== parsed.data.operationId.toLowerCase() ||
      data.recipient_id !== parsed.data.recipientId.toLowerCase() ||
      data.amount_cents !== parsed.data.amountCents ||
      !Number.isSafeInteger(data.sender_balance_after) || data.sender_balance_after < 0) {
    return { error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true }
  }

  // Si el receptor está sentado, su mesa relee el ledger (solo se envía el userId).
  try {
    await redis.publish(WALLET_CREDIT_CHANNEL, JSON.stringify({ userId: data.recipient_id }))
  } catch (publishError) {
    console.warn('[transfer] No se pudo avisar a la mesa del receptor:', (publishError as Error)?.message)
  }

  return {
    success: true,
    operationId: data.operation_id as string,
    senderBalanceAfter: data.sender_balance_after as number,
    recipientName: data.recipient_name as string,
    amountCents: data.amount_cents as number,
  }
}
