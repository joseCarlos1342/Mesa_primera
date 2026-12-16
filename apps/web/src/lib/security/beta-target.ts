export const BETA_WEB_HOST = 'primerariveradalos4ases.com'
export const BETA_SUPABASE_ORIGIN = 'https://bhwchdzfvhhhuxovrqio.supabase.co'
const incompatible = 'Destino Supabase incompatible con Beta 1'

export function isLocalSupabase(url: string | null | undefined) {
  return url === 'http://127.0.0.1:54321' || url === 'http://localhost:54321'
}

export function betaTargetError(url: string | null | undefined): string | null {
  const local = isLocalSupabase(url)
  if (typeof window !== 'undefined') {
    const injected = window.__MESA_PRIMERA_RUNTIME_ENV__?.NEXT_PUBLIC_SUPABASE_URL
    const compiled = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (injected !== undefined && injected !== url) return incompatible
    if (compiled !== undefined && compiled !== url) return incompatible
    return local || url === BETA_SUPABASE_ORIGIN ? null : incompatible
  }
  const target = process.env.MESA_BETA_TARGET
  const serverUrl = process.env.SUPABASE_URL
  if (serverUrl !== undefined && serverUrl !== url) return incompatible
  const allowed = target === 'beta1-demo'
    ? url === BETA_SUPABASE_ORIGIN
    : local && (target === 'local' || (target === undefined && process.env.NODE_ENV !== 'production'))
  return allowed ? null : incompatible
}
