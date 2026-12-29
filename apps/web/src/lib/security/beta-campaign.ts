import 'server-only'

import { cache } from 'react'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { getAdminSupabaseEnv } from '@/utils/supabase/env'
import { createClient } from '@/utils/supabase/server'

const unavailable = 'No pudimos confirmar el estado de la Beta 1. Inténtalo de nuevo en unos momentos.'
const creditError = 'No pudimos confirmar tus fichas de bienvenida. Vuelve a intentarlo.'

function campaignClient() {
  // Las cookies de sesión no deben sustituir al rol del servicio.
  const { url, serviceRoleKey } = getAdminSupabaseEnv()
  return createServiceClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
}

export type BetaClock =
  | { phase: 'open' | 'paused' | 'upcoming'; nextMs: number }
  | { phase: 'ended' | 'unavailable' | 'preview' }

// Estado de presentación. Las operaciones siguen comprobando el acceso en la
// base al ejecutarse. Compartir la lectura solo dentro de la petición de React.
export const betaCampaignClock = cache(async (): Promise<BetaClock> => {
  const target = process.env.MESA_BETA_TARGET ?? 'local'
  let service: ReturnType<typeof campaignClient>
  try {
    service = campaignClient()
  } catch {
    // La vista local de la portada funciona también sin credenciales de servidor.
    return { phase: target === 'local' && !process.env.VERCEL ? 'preview' : 'unavailable' }
  }
  try {
    const { data, error } = await service.rpc('beta_campaign_clock', { p_target: target })
      .abortSignal(AbortSignal.timeout(2500))
    if (!error && data) {
      const { phase, next_ms: nextMs } = data
      if (phase === 'ended') return { phase }
      if ((phase === 'open' || phase === 'upcoming' || phase === 'paused')
        && Number.isSafeInteger(nextMs) && nextMs > 0) return { phase, nextMs }
    }
  } catch {
    return { phase: 'unavailable' }
  }
  return { phase: 'unavailable' }
})

type SmsPurpose = 'register' | 'login' | 'recovery' | 'resend' | 'phone_change'

export async function reserveBetaSms(phone: string, purpose: SmsPurpose): Promise<string | null> {
  if (!/^\+573[0-9]{9}$/.test(phone)) return null
  try {
    const { data, error } = await campaignClient().rpc('beta_reserve_sms', {
      p_target: process.env.MESA_BETA_TARGET ?? 'local', p_phone: phone, p_purpose: purpose,
    }).abortSignal(AbortSignal.timeout(5_000))
    if (error || typeof data !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data)) return null
    return data
  } catch {
    return null
  }
}

export async function betaCampaignError(): Promise<string | null> {
  try {
    const service = campaignClient()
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
