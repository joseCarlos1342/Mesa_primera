const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const TURNSTILE_TIMEOUT_MS = 8_000

type TurnstileResult = { success: true } | { success: false; error: string }

export async function verifyTurnstile(formData: FormData): Promise<TurnstileResult> {
  const secretKey = (process.env.TURNSTILE_SECRET_KEY ?? '').trim()

  if (!secretKey) {
    // En producción fallar cerrado: nunca omitir la verificación anti-bot sin secreto.
    if (process.env.NODE_ENV === 'production') {
      console.error('[TURNSTILE] Missing TURNSTILE_SECRET_KEY in production')
      return {
        success: false,
        error: 'Verificación de seguridad no disponible temporalmente. Inténtalo más tarde.',
      }
    }
    return { success: true }
  }

  const token = formData.get('cf-turnstile-response')
  const normalizedToken = typeof token === 'string' ? token.trim() : ''

  if (!normalizedToken) {
    return { success: false, error: 'Verificación de seguridad requerida. Recarga la página e intenta de nuevo.' }
  }

  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: secretKey,
        response: normalizedToken,
      }),
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    })

    if (res.ok === false) {
      console.warn('[TURNSTILE] Siteverify HTTP error:', res.status)
      return { success: false, error: 'No se pudo completar la verificación de seguridad. Intenta de nuevo.' }
    }

    const outcome = await res.json() as { success?: boolean; 'error-codes'?: string[] }

    if (!outcome?.success) {
      console.warn('[TURNSTILE] Verification failed:', outcome?.['error-codes'])
      return { success: false, error: 'Verificación de seguridad fallida. Recarga la página e intenta de nuevo.' }
    }

    return { success: true }
  } catch {
    console.error('[TURNSTILE] Siteverify request failed')
    return { success: false, error: 'No se pudo completar la verificación de seguridad. Intenta de nuevo.' }
  }
}
