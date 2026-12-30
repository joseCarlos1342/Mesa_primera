import 'server-only'

import { createHash } from 'node:crypto'
import { createClient } from '@/utils/supabase/server'
import { getClientIp, checkRateLimit } from '@/utils/redis'

/**
 * Registers an unknown device fingerprint into the database
 */
export async function registerDevice(fingerprint: string) {
  'use server'
  const supabase = await createClient()
  
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No user authenticated' }

  const { error } = await supabase
    .from('user_devices')
    .upsert({
      user_id: user.id,
      device_id: fingerprint, // Usamos el hash como ID único del dispositivo para este usuario
      fingerprint: { 
        hash: fingerprint,
        last_seen: new Date().toISOString()
      },
      last_login_at: new Date().toISOString()
    }, {
      onConflict: 'user_id, device_id'
    })

  if (error) {
    console.error('Error registering device:', error)
    return { error: error.message }
  }

  return { success: true }
}

// Solo los módulos de servidor eligen la acción, los topes y el titular.
// Antes de autenticar se usa el teléfono normalizado. Con sesión se usa su id.
export async function enforceRateLimiting(actionName: string, limit = 5, windowSecs = 60, subject?: string) {
  const scope = subject === undefined
    ? await getClientIp()
    : 'subject:' + createHash('sha256').update(subject).digest('hex')
  const key = `rate_limit:${actionName}:${scope}`
  const result = await checkRateLimit(key, limit, windowSecs)

  if (!result.success) {
    console.warn('[ANTI-FRAUD] Límite de intentos alcanzado', actionName)
    return { error: 'Demasiados intentos. Por favor espera antes de volver a intentar.' }
  }
  
  return { success: true }
}
