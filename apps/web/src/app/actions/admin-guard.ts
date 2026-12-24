import type { createClient } from '@/utils/supabase/server'

type ServerClient = Awaited<ReturnType<typeof createClient>>

export async function hasAal2(supabase: ServerClient): Promise<boolean> {
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    return !error && data?.currentLevel === 'aal2'
  } catch {
    return false
  }
}

export async function verifyAdmin(supabase: ServerClient) {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data?.user?.id) return { adminId: null, error: 'No autenticado' } as const

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', data.user.id)
    .single()

  if (profileError || profile?.role !== 'admin') return { adminId: null, error: 'Acceso denegado' } as const
  if (!await hasAal2(supabase)) return { adminId: null, error: 'Se requiere autenticación multifactor' } as const
  return { adminId: data.user.id, error: null } as const
}

export async function ensureAdminWithAal2(supabase: ServerClient): Promise<string> {
  const { adminId, error } = await verifyAdmin(supabase)
  if (error) throw new Error(error)
  return adminId
}
