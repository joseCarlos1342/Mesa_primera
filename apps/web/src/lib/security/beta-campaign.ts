import 'server-only'

import { createClient as createServiceClient } from '@supabase/supabase-js'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { getAdminSupabaseEnv } from '@/utils/supabase/env'
import { createClient } from '@/utils/supabase/server'

const unavailable = 'No pudimos confirmar el estado de la Beta 1. Inténtalo de nuevo en unos momentos.'
const creditError = 'No pudimos confirmar tus fichas de bienvenida. Vuelve a intentarlo.'

export async function betaCampaignError(): Promise<string | null> {
  try {
    // La sesión de las cookies no debe sustituir el rol de servicio de esta consulta.
    const { url, serviceRoleKey } = getAdminSupabaseEnv()
    const service = createServiceClient(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    })
    const { data, error } = await service.rpc('beta_campaign_active', {
      p_target: process.env.MESA_BETA_TARGET ?? 'local',
    }).abortSignal(AbortSignal.timeout(5_000))
    if (error || typeof data !== 'boolean') return unavailable
    return data ? null : 'La Beta 1 no está activa en este momento.'
  } catch {
    return unavailable
  }
}

export async function prepareBetaPlayer() {
  try {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) return { error: 'Vuelve a iniciar sesión para acceder a la Beta 1.' }

    const campaignError = await betaCampaignError()
    if (campaignError) return { error: campaignError }

    // Solo el JWT del jugador puede solicitar la bienvenida. El reintento devuelve
    // el recibo original, cuyo saldo histórico no representa el saldo disponible.
    const { data, error: claimError } = await supabase.rpc('claim_beta_credit', {
      p_kind: 'welcome',
    }).abortSignal(AbortSignal.timeout(5_000))
    if (claimError || data?.success !== true || data.amount_cents !== BETA_CREDIT_CENTS
      || typeof data.ledger_id !== 'string' || !data.ledger_id
      || data.reference_id !== 'beta1:welcome:' + user.id || data.operation_id !== null) {
      return { error: creditError }
    }
    return { supabase, userId: user.id }
  } catch {
    return { error: creditError }
  }
}
