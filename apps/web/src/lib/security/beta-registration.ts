import crypto from 'crypto'

export type BetaRegistrationMode = 'open' | 'closed' | 'invite_only'

export type BetaRegistrationCheck =
  | { allowed: true }
  | { allowed: false; error: string }

export function getBetaRegistrationMode(): BetaRegistrationMode {
  const raw = (process.env.BETA_REGISTRATION_MODE ?? '').trim().toLowerCase()
  if (!raw) return process.env.NODE_ENV === 'production' ? 'closed' : 'open'
  if (raw === 'open') return 'open'
  if (raw === 'closed') return 'closed'
  if (raw === 'invite_only') return 'invite_only'
  // Fail-closed ante valores no reconocidos en configuración de producción.
  return 'closed'
}

function timingSafeMatch(candidate: string, allowed: string): boolean {
  const a = Buffer.from(candidate)
  const b = Buffer.from(allowed)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function checkBetaRegistrationAccess(inviteCode?: string | null): BetaRegistrationCheck {
  const mode = getBetaRegistrationMode()
  if (mode === 'open') return { allowed: true }
  if (mode === 'closed') {
    return {
      allowed: false,
      error: 'El registro de la Beta 1 está cerrado temporalmente. Inténtalo más tarde.',
    }
  }

  const configuredCodes = (process.env.BETA_INVITE_CODES ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean)
  const provided = (inviteCode ?? '').trim()

  if (!provided || configuredCodes.length === 0) {
    return {
      allowed: false,
      error: 'El registro requiere un código de invitación válido para la Beta 1.',
    }
  }

  const matched = configuredCodes.some((allowed) => timingSafeMatch(provided, allowed))
  if (!matched) {
    return {
      allowed: false,
      error: 'El código de invitación no es válido para la Beta 1.',
    }
  }

  return { allowed: true }
}
