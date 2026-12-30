'use server'

import { ensureAdminWithAal2 } from './admin-guard'
import { findReference, normalizeReference, tracked, labels } from '@/lib/tracking'
import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'

export async function requestWithdrawal(amount: number, bankDetails: string) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No authenticated' }

  const amount_cents = amount * 100
  if (!Number.isSafeInteger(amount_cents) || amount_cents <= 0 || amount_cents % 100000 !== 0) return { error: 'El monto debe ser múltiplo de $1.000 COP' }

  const trimmedBankDetails = typeof bankDetails === 'string' ? bankDetails.trim() : ''
  if (!trimmedBankDetails) return { error: 'Los detalles bancarios son obligatorios' }
  if (trimmedBankDetails.length > 1000) return { error: 'Los detalles bancarios son demasiado largos' }

  const { data: wallet, error: walletError } = await supabase
    .from('wallets')
    .select('id, balance_cents')
    .eq('user_id', user.id)
    .single()

  if (walletError || !wallet || !Number.isSafeInteger(wallet.balance_cents)) return { error: 'Wallet not found' }
  if (Number(wallet.balance_cents) < amount_cents) return { error: 'Saldo insuficiente' }

  // 1. Create PENDING withdrawal request
  const id = crypto.randomUUID()
  const { error } = await supabase
    .from('withdrawal_requests')
    .insert({
      id,
      user_id: user.id,
      amount_cents: amount_cents,
      bank_info: trimmedBankDetails,
      status: 'pending'
    })

  if (error) return { error: error.message }

  
  revalidatePath('/wallet')
  const code = (await labels(supabase, 'withdrawal', [id])).get(id)
  return { success: true, ...(code && { display_reference: code }) }
}

export async function getPendingWithdrawals(requestId?: string) {
  const supabase = await createClient()

  try {
    await ensureAdminWithAal2(supabase)
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Acceso denegado' }
  }

  const code = normalizeReference(requestId ?? '')
  if (code) {
    const hit = await findReference(supabase, code)
    if (hit?.kind !== 'withdrawal') return { withdrawals: [] }
    requestId = hit.id
  }
  const requestsResult = requestId
    ? await supabase
      .from('withdrawal_requests')
      .select('*')
      .eq('id', requestId)
      .eq('status', 'pending')
    : await supabase
    .from('withdrawal_requests')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })

  const { data: requests, error: requestsError } = requestsResult

  if (requestsError) return { error: requestsError.message }
  if (!requests || requests.length === 0) return { withdrawals: [] }

  const userIds = requests.map(r => r.user_id).filter(Boolean) as string[]

  // 2. Fetch profiles and wallets separately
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

  const numbered = await tracked(supabase, 'withdrawal', requests, row => row.id)
  const adaptedData = numbered.map((w) => {
    const profile = profileMap.get(w.user_id)
    const rawUsername = profile?.username || 'Jugador'
    const cleanUsername = rawUsername.startsWith('@') ? rawUsername.substring(1) : rawUsername
    const userBalance = walletMap.get(w.user_id) || 0

    return {
      ...w,
      userName: cleanUsername,
      amount: w.amount_cents,
      userBalance: userBalance
    }
  });

  return { withdrawals: adaptedData }
}
