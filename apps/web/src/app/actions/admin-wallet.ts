'use server'

import { findReference, normalizeReference, tracked } from '@/lib/tracking'
import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { logAdminAction } from './admin-audit'

export async function processTransaction(requestId: string, status: 'completed' | 'failed') {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  try {
    const { data: aalData, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    if (aalError || aalData?.currentLevel !== 'aal2') {
      return { error: 'Se requiere autenticación multifactor' }
    }
  } catch {
    return { error: 'Se requiere autenticación multifactor' }
  }

  const { data, error } = await supabase.rpc('process_admin_transaction', {
    p_request_id: requestId,
    p_status: status
  });

  if (error) {
    console.error('RPC Error:', error);
    return { error: error.message };
  }

  if (data && data.error) {
    return { error: data.error };
  }

  // Registrar en audit log
  const actionType = status === 'completed' ? 'transaction_approved' : 'transaction_rejected'
  await logAdminAction(user.id, actionType, 'transaction_request', requestId, {
    status,
    result: data,
  })

  revalidatePath('/admin/deposits');
  revalidatePath('/admin/withdrawals');
  revalidatePath('/wallet');
  
  return { success: true };
}

export async function getPendingDeposits(requestId?: string) {
  const supabase = await createClient()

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
