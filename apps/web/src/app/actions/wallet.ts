'use server'

import { tracked } from '@/lib/tracking'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { BETA_CREDIT_CENTS, betaMovementTypes, betaTransferAmount } from '@/lib/beta-credits'
import { prepareBetaPlayer } from '@/lib/security/beta-campaign'
import { checkDistributedRateLimit, getClientIp } from '@/utils/redis'
import { createClient } from '@/utils/supabase/server'

const movement = z.object({
  id: z.uuid(),
  created_at: z.iso.datetime({ offset: true }),
})
const ledgerEntries = z.array(z.union([
  movement.extend({
    type: z.enum(['demo_welcome', 'demo_recharge']),
    amount_cents: z.literal(BETA_CREDIT_CENTS),
    direction: z.literal('credit'),
    balance_after_cents: z.int().min(BETA_CREDIT_CENTS),
  }),
  movement.extend({
    type: z.literal('demo_transfer'),
    amount_cents: betaTransferAmount,
    direction: z.enum(['credit', 'debit']),
    balance_after_cents: z.int().nonnegative(),
  }),
]))

async function readMovements(supabase: Awaited<ReturnType<typeof createClient>>, userId: string) {
  // Puede haber tantos ingresos como jugadores. Paginar por secuencia evita que
  // una llegada concurrente desplace los recibos de recarga o de envío.
  const pageSize = 100
  const transactions: (z.infer<typeof ledgerEntries>[number] & { status: string; display_reference?: string })[] = []
  const failed = { error: 'No pudimos confirmar tus movimientos de fichas.' }
  let before: number | undefined
  for (;;) {
    const query = supabase.from('ledger')
      .select('id,type,amount_cents,direction,balance_after_cents,created_at,sequence')
      .eq('user_id', userId)
      .in('type', betaMovementTypes)
      .order('sequence', { ascending: false })
    if (before !== undefined) query.lt('sequence', before)
    const { data, error } = await query.limit(pageSize)
    const entries = ledgerEntries.safeParse(data)
    if (error || !entries.success) return failed
    for (const entry of await tracked(supabase, 'ledger', entries.data, row => row.id)) transactions.push({ ...entry, status: 'completed' })
    if (entries.data.length < pageSize) return { transactions }
    const cursor = z.int().positive().safeParse(data?.at(-1)?.sequence)
    if (!cursor.success || (before !== undefined && cursor.data >= before)) return failed
    before = cursor.data
  }
}

export async function getWalletData() {
  const access = await prepareBetaPlayer()
  if ('error' in access) return { error: access.error, betaAccessDenied: true }
  const { supabase, userId } = access

  const readBalance = async () => {
    const { data, error } = await supabase
      .from('wallets')
      .select('currency,balance_cents,updated_at')
      .eq('user_id', userId)
      .maybeSingle()
    if (error || data?.currency !== 'DEMO' || !Number.isSafeInteger(data.balance_cents)
      || data.balance_cents < 0 || !data.updated_at) return null
    return data
  }

  // Cada RPC de fichas actualiza la billetera junto al ledger. Si la revisión
  // cambia mientras paginamos, descartar el conjunto y volver a leer una vez.
  const unavailable = 'No pudimos confirmar tu saldo de fichas.'
  let wallet = await readBalance()
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!wallet) return { error: unavailable }
    const movements = await readMovements(supabase, userId)
    if ('error' in movements) return { error: movements.error }
    const current = await readBalance()
    if (current && wallet.updated_at === current.updated_at && wallet.balance_cents === current.balance_cents) {
      return {
        wallet: { currency: wallet.currency, balance_cents: wallet.balance_cents },
        transactions: movements.transactions,
        sync: { userId, updatedAt: wallet.updated_at },
      }
    }
    wallet = current
  }
  return { error: unavailable }
}

export async function getWalletHistory() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: 'Inicia sesión para consultar tus movimientos.' }
  const result = await readMovements(supabase, user.id)
  if ('error' in result) return { error: result.error }
  return {
    transactions: result.transactions,
    sync: { userId: user.id, movementId: result.transactions[0]?.id ?? null },
  }
}

const rechargeReceipt = z.object({
  success: z.literal(true),
  ledger_id: z.uuid(),
  amount_cents: z.literal(BETA_CREDIT_CENTS),
  balance_after: z.int().min(BETA_CREDIT_CENTS),
  reference_id: z.string(),
  display_reference: z.string().regex(/^REC-[1-9]\d*$/).nullish(),
  operation_id: z.uuid(),
})

const uncertain = 'No pudimos confirmar la recarga. Revisa el historial o vuelve a intentarlo con la misma solicitud.'

export async function claimBetaRecharge(operationId: unknown) {
  const operation = z.uuid().toLowerCase().safeParse(operationId)
  if (!operation.success) return { error: 'La solicitud no es válida. Vuelve a abrir la billetera.' }

  // La bienvenida confirma que la sesión pertenece a un jugador habilitado.
  // La RPC vuelve a verificar la identidad, la campaña, el asiento y el cupo.
  const access = await prepareBetaPlayer()
  if ('error' in access) return { error: access.error }
  const { supabase, userId } = access
  try {
    const ip = await getClientIp()
    const limits = await Promise.all([
      checkDistributedRateLimit('beta1:recharge:ip:' + ip, 30, 60),
      checkDistributedRateLimit('beta1:recharge:player:' + userId, 5, 60),
    ])
    if (limits.some(limit => !limit.success)) return { error: 'Espera un minuto antes de volver a intentarlo.' }
  } catch {
    return { error: 'La recarga no está disponible en este momento. Inténtalo más tarde.' }
  }

  try {
    const { data, error } = await supabase.rpc('claim_beta_credit', {
      p_kind: 'recharge', p_operation_id: operation.data,
    }).abortSignal(AbortSignal.timeout(8_000))
    if (error) {
      if (error.message === 'Abono no disponible') {
        return { error: 'Sal de la mesa y espera a que termine la mano pendiente antes de recargar.' }
      }
      if (error.message === 'Ya utilizaste tu recarga de Beta 1') {
        return { error: 'Ya utilizaste tu recarga de Beta 1. Puedes ver el recibo en el historial.' }
      }
      if (error.code === '42501' || error.code === '55000') {
        return { error: 'Recarga no disponible. Si el problema continúa, contacta a soporte.' }
      }
      return { error: uncertain }
    }

    const parsed = rechargeReceipt.safeParse(data)
    if (!parsed.success || parsed.data.operation_id !== operation.data
      || parsed.data.reference_id !== 'beta1:recharge:' + userId) return { error: uncertain }

    revalidatePath('/wallet')
    revalidatePath('/wallet/history')
    revalidatePath('/dashboard')
    return { receipt: { id: parsed.data.ledger_id, ...(parsed.data.display_reference && { display_reference: parsed.data.display_reference }), balanceAfter: parsed.data.balance_after } }
  } catch {
    return { error: uncertain }
  }
}
