import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { getAdminSupabaseEnv, getPublicSupabaseEnv } from './env'

export async function createClient() {
  const cookieStore = await cookies()
  const { url, anonKey } = getPublicSupabaseEnv()

  const supabase = createServerClient(
    url,
    anonKey,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, {
                ...options,
                maxAge: 604800, // 7 days – match Supabase inactivity_timeout
              })
            )
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing
            // user sessions.
          }
        },
      },
    }
  )
 
  return supabase
}

// Las RPC reservadas al servidor no deben heredar el JWT de la petición ni
// cambiar las cookies del jugador que solicitó la operación.
export async function createAdminClient({ isolated = false } = {}) {
  if (isolated) {
    const { url, serviceRoleKey } = getAdminSupabaseEnv()
    return createServerClient(url, serviceRoleKey, { cookies: { getAll: () => [], setAll: () => {} } })
  }
  const cookieStore = await cookies()
  const { url, serviceRoleKey } = getAdminSupabaseEnv()

  return createServerClient(
    url,
    serviceRoleKey,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Ignore if called from Server Component during render
          }
        },
      },
    }
  )
}
