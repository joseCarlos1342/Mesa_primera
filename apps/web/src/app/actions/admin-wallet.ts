'use server'

import { ensureAdminWithAal2 } from './admin-guard'
import { redis } from '@/utils/redis'
import { findReference, normalizeReference, tracked } from '@/lib/tracking'
import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

const depositReceipt = z.object({ type: z.literal('deposit'), user_id: z.uuid() })
const walletNoticeTimeoutMs = 3_000

export async function processTransaction(requestId: string, status: 'completed' | 'failed') {
  const supabase = await createClient()

  try {
    await ensureAdminWithAal2(supabase)
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Acceso denegado' }
  }

  const { data, error } = await supabase.rpc('process_admin_transaction', {
    p_request_id: requestId,
    p_status: status
  });

  if (error) {
    return { error: error.message };
  }

  if (data && data.error) {
    return { error: data.error };
  }

  if (data?.success !== true) return { error: 'La base no confirmó la operación' }

  // La mesa obtiene el importe del ledger. El aviso nunca vuelve a procesar el abono.
  const deposit = depositReceipt.safeParse(data)
  if (status === 'completed' && deposit.success) {
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      // Redis puede dejar de responder incluso después de abrir la conexión.
      await Promise.race([
        redis.publish('wallet_credit', JSON.stringify({ userId: deposit.data.user_id })),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Redis no respondió a tiempo')), walletNoticeTimeoutMs)
        }),
      ])
    } catch {
      console.warn('[admin-wallet] Recarga aprobada. No se pudo avisar a la mesa.')
    } finally {
      clearTimeout(timeout)
    }
  }

  // El recibo de PostgreSQL ya incluye la auditoría de la decisión.
  revalidatePath('/admin/deposits');
  revalidatePath('/admin/withdrawals');
  revalidatePath('/wallet');
  
  return { success: true };
}

export async function getPendingDeposits(requestId?: string) {
  const supabase = await createClient()

  try {
    await ensureAdminWithAal2(supabase)
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Acceso denegado' }
  }

  const code = normalizeReference(requestId ?? '')
  if (code) {
    const hit = await findReference(supabase, code)
    if (hit?.kind !== 'deposit') return { deposits: [] }
    requestId = hit.id
  }
  const requestsResult = requestId
    ? await supabase
      .from('deposit_requests')
      .select('*')
      .eq('id', requestId)
      .eq('status', 'pending')
    : await supabase
    .from('deposit_requests')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })

  const { data: requests, error: requestsError } = requestsResult

  if (requestsError) return { error: requestsError.message }
  if (!requests || requests.length === 0) return { deposits: [] }

  const userIds = requests.map(r => r.user_id).filter(Boolean) as string[]

  // 2. Fetch profiles and wallets separately to avoid join issues
  const { data: profiles } = await supabase
    .from('profiles')
    .select('id, username')
    .in('id', userIds)

  const { data: wallets } = await supabase
    .from('wallets')
    .select('user_id, balance_cents')
    .in('user_id', userIds)

  // 3. Create maps for lookups
  const profileMap = new Map(profiles?.map(p => [p.id, p]))
  const walletMap = new Map(wallets?.map(w => [w.user_id, w.balance_cents]))

  const numbered = await tracked(supabase, 'deposit', requests, row => row.id)
  const adaptedData = numbered.map((d) => {
    const profile = profileMap.get(d.user_id)
    const rawUsername = profile?.username || 'Jugador'
    const cleanUsername = rawUsername.startsWith('@') ? rawUsername.substring(1) : rawUsername
    const userBalance = walletMap.get(d.user_id) || 0

    return {
      ...d,
      userName: cleanUsername,
      amount: d.amount_cents,
      userBalance: userBalance
    }
  });

  return { deposits: adaptedData }
}
