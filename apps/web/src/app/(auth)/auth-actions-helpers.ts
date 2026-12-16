import { cookies } from 'next/headers'
import { createClient } from '@/utils/supabase/server'
import { redis } from '@/utils/redis'

/**
 * Genera un device ID seguro, lo guarda como cookie httpOnly,
 * actualiza profiles.last_device_id y publica un evento Redis
 * para forzar el logout de sesiones anteriores.
 */
export async function enforceSessionPolicy(userId: string) {
  const supabase = await createClient()
  let deviceId: string
  try {
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user || user.id !== userId) throw new Error('Sesión inválida')
    const { data, error } = await supabase.rpc('rotate_my_profile_device')
    if (error || !data) throw new Error('No se pudo registrar la sesión')
    deviceId = data
    const cookieStore = await cookies()
    cookieStore.set('session_device_id', deviceId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
  } catch {
    await supabase.auth.signOut({ scope: 'local' })
    throw new Error('No se pudo registrar la sesión')
  }

  try {
    await redis.publish('session_kick', JSON.stringify({ userId, deviceId }))
  } catch (e) {
    // Non-critical: if Redis is down the middleware check still protects HTTP routes
    console.warn('[SESSION_POLICY] Redis publish failed:', (e as Error).message)
  }
}
