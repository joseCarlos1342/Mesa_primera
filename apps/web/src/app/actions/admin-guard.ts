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

export async function ensureAdminWithAal2(supabase: ServerClient): Promise<string> {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data?.user) throw new Error('No autenticado')

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', data.user.id)
    .single()

  if (profileError || profile?.role !== 'admin') throw new Error('Acceso denegado')
  if (!await hasAal2(supabase)) throw new Error('Se requiere autenticación multifactor')
  return data.user.id
}
