'use server'

import { labels, tracked } from '@/lib/tracking'
import { createClient } from '@/utils/supabase/server'
import { depositAmountSchema, observationsSchema } from '@/lib/validations'

export async function getWalletData() {
  const supabase = await createClient()

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No authenticated' }

  // 1. Get Wallet Balance
  const { data: wallet, error: walletError } = await supabase
    .from('wallets')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle()

  if (walletError) return { error: walletError.message }
  if (!wallet) {
    // Should be created by trigger, but handle as fallback
    const { data: newWallet, error: createError } = await supabase
      .from('wallets')
      .insert({ user_id: user.id, balance_cents: 0, currency: 'COP' })
      .select()
      .single()
    if (createError || !newWallet) return { error: 'No pudimos confirmar la billetera.' }
    return { wallet: newWallet, transactions: [] }
  }

  const result = await readActivity(supabase, user.id, 20)
  if (result.error) return { error: result.error }
  return { wallet, transactions: result.transactions?.slice(0, 20) ?? [] }
}

export async function getWalletHistory() {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No authenticated' }

  return readActivity(supabase, user.id, 100)
}

async function readActivity(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, limit: 20 | 100) {
  // Solo movimientos de la billetera, sin exponer apuestas ni información de la mano.
  const { data: ledger, error: ledgerError } = await supabase
    .from('ledger')
    .select('*')
    .eq('user_id', userId)
    .in('type', ['deposit', 'withdrawal', 'refund', 'adjustment', 'admin_adjustment', 'transfer', 'bonus'])
    .order('sequence', { ascending: false })
    .limit(limit)

  // 3. Get Pending/Rejected Deposit Requests
  const { data: depositRequests, error: depositError } = await supabase
    .from('deposit_requests')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit / 2)

  // 4. Get Withdrawal Requests
  const { data: withdrawalRequests, error: withdrawalError } = await supabase
    .from('withdrawal_requests')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit / 2)

  // 5. Merge and Normalize Activity (solo bóveda para el jugador)
  const activityError = ledgerError || depositError || withdrawalError
  if (activityError) return { error: activityError.message }

  const [entries, deposits, withdrawals] = await Promise.all([
    tracked(supabase, 'ledger', ledger ?? [], row => row.id),
    tracked(supabase, 'deposit', depositRequests ?? [], row => row.id),
    tracked(supabase, 'withdrawal', withdrawalRequests ?? [], row => row.id),
  ])
  const activities = [
    ...entries.map(tx => ({
      display_reference: tx.display_reference,
      id: tx.id,
      type: tx.type,
      amount_cents: tx.amount_cents,
      direction: tx.direction,
      balance_after_cents: tx.balance_after_cents,
      status: 'completed',
      created_at: tx.created_at,
      description: tx.description || null
    })),
    ...deposits.filter(dr => !['completed', 'approved'].includes(dr.status)).map(dr => ({
      display_reference: dr.display_reference,
      id: dr.id,
      type: 'deposit',
      amount_cents: dr.amount_cents,
      status: dr.status,
      created_at: dr.created_at,
      proof_url: dr.proof_url,
      observations: dr.observations
    })),
    ...withdrawals.filter(wr => !['completed', 'approved'].includes(wr.status)).map(wr => ({
      display_reference: wr.display_reference,
      id: wr.id,
      type: 'withdrawal',
      amount_cents: wr.amount_cents,
      status: wr.status,
      created_at: wr.created_at,
      observations: wr.observations
    }))
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return { transactions: activities }
}

export async function createDepositRequest(amount: number, proofUrl: string, observations?: string) {
  const amountParsed = depositAmountSchema.safeParse(amount)
  if (!amountParsed.success) {
    return { error: amountParsed.error.issues?.[0]?.message ?? 'Monto inválido' }
  }

  const obsParsed = observationsSchema.safeParse(observations)
  const cleanObservations = obsParsed.success ? obsParsed.data : ''

  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { error: 'No authenticated' }

  // Storage guarda cada comprobante directamente bajo el ID de su propietario.
  const prefix = user.id + '/'
  if (typeof proofUrl !== 'string' || !proofUrl.startsWith(prefix) ||
      !/^[^./\\%][^/\\%]*$/.test(proofUrl.slice(prefix.length))) {
    return { error: 'Comprobante inválido' }
  }

  const { data: wallet, error: lookupError } = await supabase
    .from('wallets')
    .select('id')
    .eq('user_id', user.id)
    .single()

  if (lookupError || !wallet) return { error: 'Wallet not found' }

  const id = crypto.randomUUID()
  const { error } = await supabase
    .from('deposit_requests')
    .insert({
      id,
      user_id: user.id,
      amount_cents: amountParsed.data * 100,
      status: 'pending',
      proof_url: proofUrl,
      observations: cleanObservations || null,
    })

  if (error) return { error: error.message }

  const code = (await labels(supabase, 'deposit', [id])).get(id)
  return { success: true, proofUrl, ...(code && { display_reference: code }) }
}
