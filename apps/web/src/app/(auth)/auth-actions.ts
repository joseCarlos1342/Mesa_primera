'use server'

import { createClient } from '@/utils/supabase/server'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'
import {
  allowPin, beginSms, consumePin, currentSms, expired, limitAttempts, type ResendOtpFlow,
} from './player-challenges'
import {
  registerPlayerSchema,
  loginPlayerSchema,
  loginPlayerWithPinSchema,
  loginAdminSchema,
  registerAdminSchema,
  adminRecoveryCodeSchema,
  otpTokenSchema,
  setPinSchema,
  flattenZodErrors,
} from '@/lib/validations'
import { hashAdminRecoveryCode } from '@/lib/admin-recovery-codes'
import crypto from 'crypto'
import { enforceSessionPolicy } from './auth-actions-helpers'
import { normalizePhone } from '@/lib/phone'
import { verifyTurnstile } from '@/lib/security/turnstile'
import { betaCampaignError, reserveBetaSms } from '@/lib/security/beta-campaign'
import { checkBetaRegistrationAccess, getBetaRegistrationMode } from '@/lib/security/beta-registration'

export type { ResendOtpFlow } from './player-challenges'

const DEVICE_COOKIE_NAME = 'device_trusted_id'
const DEVICE_TRUST_DAYS = 30
const DEVICE_COOKIE_MAX_AGE = 60 * 60 * 24 * DEVICE_TRUST_DAYS
const AUTH_BYPASS_COOKIE = 'mesa_primera_auth_bypass'

/**
 * Set a short-lived JS-readable cookie so the AppLockProvider on the client
 * knows this navigation comes right after a successful auth and should skip
 * the biometric prompt. The cookie lives 60 seconds — just enough for the
 * redirect + client hydration.
 */
async function setAppLockBypassCookie() {
  const cookieStore = await cookies()
  cookieStore.set(AUTH_BYPASS_COOKIE, '1', {
    httpOnly: false, // must be JS-readable
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60,
  })
}

type AuthClient = Awaited<ReturnType<typeof createClient>>

async function rejectSession(supabase: AuthClient, error: string) {
  await supabase.auth.signOut({ scope: 'local' })
  return { error }
}

// Usar solo la cookie anterior tras confirmar el dispositivo nuevo y la sesión.
// El jugador puede entrar sin esperar a que se compruebe la coincidencia.
async function notePreviousDevice(userId: string, previous: string) {
  try {
    const { after } = await import('next/server')
    after(async () => {
      try {
        const { createAdminClient } = await import('@/utils/supabase/server')
        const admin = await createAdminClient({ isolated: true })
        const { error } = await admin.rpc('note_previous_device', {
          p_user_id: userId,
          p_previous_device: previous,
        }).abortSignal(AbortSignal.timeout(2500))
        if (error) throw new Error('Señal sin confirmar')
      } catch {
        console.error('[Integridad] No se pudo comprobar el dispositivo anterior.')
      }
    })
  } catch {
    console.error('[Integridad] No se pudo programar la comprobación del dispositivo anterior.')
  }
}

// El dispositivo solo queda marcado si la base acepta la operación.
async function finishPlayerLogin(supabase: AuthClient, userId: string, trustDevice: boolean) {
  const deviceId = trustDevice ? crypto.randomUUID() : null
  if (deviceId) {
    const { error } = await supabase.rpc('register_trusted_device', {
      p_device_id: deviceId,
      p_trust_days: DEVICE_TRUST_DAYS,
    })
    if (error) return rejectSession(supabase, 'No se pudo confirmar el dispositivo. Inicia sesión de nuevo.')
  }
  try {
    await enforceSessionPolicy(userId)
  } catch {
    // El helper ya intenta cerrar la sesión local cuando falla la rotación.
    return { error: 'No se pudo registrar la sesión. Inicia sesión de nuevo.' }
  }
  if (deviceId) {
    const jar = await cookies()
    const previous = jar.get(DEVICE_COOKIE_NAME)?.value
    jar.set(DEVICE_COOKIE_NAME, deviceId, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/', maxAge: DEVICE_COOKIE_MAX_AGE,
    })
    if (previous && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(previous)) {
      await notePreviousDevice(userId, previous)
    }
  }
  await setAppLockBypassCookie()
  redirect('/dashboard')
}

/**
 * Lee el device_trusted_id actual de la cookie.
 */
async function getDeviceCookie(): Promise<string | null> {
  const cookieStore = await cookies()
  return cookieStore.get(DEVICE_COOKIE_NAME)?.value ?? null
}

/**
 * Detecta fallos de configuración de claves de Supabase: `Legacy API keys are
 * disabled` aparece cuando el proyecto deshabilitó las claves antiguas y el
 * deploy sigue usando `anon`/`service_role`. `Invalid API key` aparece cuando
 * la clave configurada no pertenece al proyecto. En ambos casos el usuario no
 * puede hacer nada: es un error de infraestructura que debemos mostrar con un
 * mensaje en español y registrar técnicamente para soporte.
 */
function isSupabaseLegacyKeyDisabled(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase()
  return (
    normalized.includes('legacy api keys are disabled') ||
    normalized.includes('invalid api key') ||
    normalized.includes('no api key found')
  )
}

const SUPABASE_KEY_OUTAGE_MESSAGE =
  'No pudimos contactar al servidor de autenticación. Inténtalo de nuevo en unos minutos o contacta soporte si el problema persiste.'

function isOtpProviderDisabled(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase()

  return normalized.includes('signups not allowed for otp') || normalized.includes('otp_disabled')
}

/**
 * Checks if a user has an active account-level sanction (full_suspension or permanent_ban).
 * If blocked, signs out the user and returns a Spanish error message.
 * Fail-closed: if the RPC call fails, login cannot complete until eligibility
 * is verified successfully.
 */
async function checkAccountSanction(
  supabase: AuthClient,
  userId: string
): Promise<{ blocked: boolean; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('check_account_eligibility', {
      p_user_id: userId,
    })
    if (error) throw error
    // La RPC es un SELECT ... LIMIT 1: sin sanción activa no devuelve fila (`null`).
    // Un error sigue cerrando el acceso; solo una respuesta exitosa vacía lo permite.
    if (data === null) return { blocked: false }
    if (typeof data?.blocked !== 'boolean') throw new Error('Respuesta inválida de check_account_eligibility')
    if (data && data.blocked) {
      await supabase.auth.signOut({ scope: 'local' })
      const expiresAt = data.expires_at
        ? new Date(data.expires_at).toLocaleDateString('es-CO', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          })
        : null
      const msg = expiresAt
        ? `Tu cuenta está suspendida hasta ${expiresAt}. Motivo: ${data.reason || 'sanción administrativa'}`
        : `Tu cuenta ha sido suspendida permanentemente. Motivo: ${data.reason || 'sanción administrativa'}`
      return { blocked: true, error: msg }
    }
    return { blocked: false }
  } catch {
    await supabase.auth.signOut({ scope: 'local' })
    return { blocked: true, error: SUPABASE_KEY_OUTAGE_MESSAGE }
  }
}

function smsError(message: string) {
  if (isSupabaseLegacyKeyDisabled(message)) return SUPABASE_KEY_OUTAGE_MESSAGE
  if (isOtpProviderDisabled(message)) {
    return 'El servicio de SMS no está disponible en este momento. Inténtalo más tarde.'
  }
  return 'No pudimos enviar el código de verificación. Inténtalo de nuevo.'
}

const smsUnavailable = 'El envío de códigos está en pausa. Inténtalo más tarde o contacta con soporte.'

async function sendExistingPlayerSms(supabase: AuthClient, flow: ResendOtpFlow, phone: string) {
  const challenge = await beginSms(flow, phone)
  if (!challenge.confirm) return { error: challenge.error }
  if (!await reserveBetaSms(phone, flow === 'recovery' ? 'recovery' : 'login')) return { error: smsUnavailable }
  const { error } = await supabase.auth.signInWithOtp({ phone, options: { shouldCreateUser: false } })
  if (error) return { error: smsError(error.message) }
  await challenge.confirm()
  if (flow === 'recovery') redirect('/recovery/verify')
  if (flow === 'device-verify') redirect('/login/player/device-verify')
  redirect('/login/player/verify')
}

/**
 * Inicia el proceso de REGISTRO para un nuevo jugador.
 */
export async function registerPlayer(prevState: unknown, formData: FormData) {
  const turnstile = await verifyTurnstile(formData, 'register')
  if (!turnstile.success) return { error: turnstile.error }

  const limitError = await limitAttempts('register_player', 3, 300)
  if (limitError) return { error: limitError }

  const betaAccess = checkBetaRegistrationAccess(formData.get('inviteCode') as string | null)
  if (!betaAccess.allowed) {
    return getBetaRegistrationMode() === 'invite_only'
      ? { fieldErrors: { inviteCode: betaAccess.error } }
      : { error: betaAccess.error }
  }

  const rawPhone = (formData.get('phone') as string ?? '').trim()
  const fullName = (formData.get('fullName') as string ?? '').trim()
  const nickname = (formData.get('nickname') as string ?? '').trim()
  const photoRef = formData.get('photoRef')
  const avatarId = ((formData.get('avatarId') as string | null) ?? '').trim() || 'as-oros'

  const parsed = registerPlayerSchema.safeParse({ phone: rawPhone, fullName, nickname })
  const fieldErrors = parsed.success ? {} : flattenZodErrors(parsed.error)
  if (formData.get('adult') !== 'on') fieldErrors.adult = 'Confirma que tienes al menos 18 años.'
  if (formData.get('terms') !== 'on') fieldErrors.terms = 'Acepta los términos de la Beta 1 para participar.'
  if (!parsed.success || Object.keys(fieldErrors).length) return { fieldErrors }

  const campaignError = await betaCampaignError()
  if (campaignError) return { error: campaignError }

  const supabase = await createClient()
  const phone = normalizePhone(parsed.data.phone)

  // Verificar si el teléfono ya está registrado antes de enviar OTP
  const { data: phoneExists, error: lookupError } = await supabase.rpc('check_phone_exists', { p_phone: phone })
  if (lookupError || typeof phoneExists !== 'boolean') return { error: SUPABASE_KEY_OUTAGE_MESSAGE }
  if (phoneExists) {
    return { fieldErrors: { phone: 'Este número ya está registrado. Por favor, inicia sesión.' } }
  }

  const challenge = await beginSms('register', phone)
  if (!challenge.confirm) return { error: challenge.error }
  const ticket = await reserveBetaSms(phone, 'register')
  if (!ticket) return { error: smsUnavailable }
  const { error } = await supabase.auth.signInWithOtp({
    phone,
    options: {
      shouldCreateUser: true,
      data: {
        full_name: parsed.data.fullName,
        username: parsed.data.nickname,
        avatar_url: avatarId,
        ...(typeof photoRef === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(photoRef) ? { beta_photo_ref: photoRef } : {}),
        role: 'player',
        beta1_ticket: ticket,
        beta1_adult_confirmed: true,
        beta1_terms_accepted_at: new Date().toISOString(),
      }
    },
  })

  if (error) {
    if (error.message.includes('saving new user')) {
      return { error: 'Error al crear el perfil. Es posible que el apodo o el teléfono ya estén registrados.' }
    }
    return { error: smsError(error.message) }
  }

  await challenge.confirm()
  redirect('/register/player/verify')
}

/**
 * Inicia el proceso de LOGIN para un jugador existente (modelo híbrido PIN + dispositivo).
 *
 * 1. Valida teléfono + PIN con signInWithPassword.
 * 2. Si el dispositivo es conocido (cookie válida en BD), completa el login.
 * 3. Si el dispositivo es desconocido, cierra la sesión parcial y envía OTP para 2FA.
 */
export async function loginWithPin(prevState: unknown, formData: FormData) {
  const turnstile = await verifyTurnstile(formData, 'login_pin')
  if (!turnstile.success) return { error: turnstile.error }

  const limitError = await limitAttempts('login_player', 5, 60)
  if (limitError) return { error: limitError }

  const rawPhone = (formData.get('phone') as string ?? '').trim()
  const rawPin = (formData.get('pin') as string ?? '').trim()

  const parsed = loginPlayerWithPinSchema.safeParse({ phone: rawPhone, pin: rawPin })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()
  const phone = normalizePhone(parsed.data.phone)

  const pinLimit = await limitAttempts('pin_phone', 5, 300, phone)
  if (pinLimit) return { error: pinLimit }

  const { data, error } = await supabase.auth.signInWithPassword({
    phone,
    password: parsed.data.pin,
  })

  if (error) {
    if (isSupabaseLegacyKeyDisabled(error.message)) return { error: SUPABASE_KEY_OUTAGE_MESSAGE }
    return { error: 'Número o clave incorrectos. Verifica tus datos.' }
  }

  if (!data.user) {
    return { error: 'Error al iniciar sesión. Intenta de nuevo.' }
  }

  const sanction = await checkAccountSanction(supabase, data.user.id)
  if (sanction.blocked) return { error: sanction.error }

  const deviceCookie = await getDeviceCookie()
  if (deviceCookie) {
    const { data: isTrusted, error: deviceError } = await supabase.rpc('is_device_trusted', {
      p_phone: phone, p_device_id: deviceCookie,
    })
    if (deviceError || typeof isTrusted !== 'boolean') return rejectSession(supabase, SUPABASE_KEY_OUTAGE_MESSAGE)
    if (isTrusted) {
      await supabase.from('user_devices')
        .update({ last_login_at: new Date().toISOString() })
        .eq('user_id', data.user.id)
        .eq('device_id', deviceCookie)
      return finishPlayerLogin(supabase, data.user.id, false)
    }
  }

  const { error: logoutError } = await supabase.auth.signOut({ scope: 'local' })
  if (logoutError) return { error: SUPABASE_KEY_OUTAGE_MESSAGE }
  return sendExistingPlayerSms(supabase, 'device-verify', phone)
}

/**
 * Login legacy con solo teléfono (para usuarios que aún no tienen PIN configurado).
 * Envía un OTP para autenticarse y después lo redirige a configurar su PIN.
 */
export async function loginWithPhone(prevState: unknown, formData: FormData) {
  const turnstile = await verifyTurnstile(formData, 'login_phone')
  if (!turnstile.success) return { error: turnstile.error }

  const limitError = await limitAttempts('login_player', 5, 60)
  if (limitError) return { error: limitError }

  const rawPhone = (formData.get('phone') as string ?? '').trim()
  const parsed = loginPlayerSchema.safeParse({ phone: rawPhone })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()
  const phone = normalizePhone(parsed.data.phone)

  // El formulario no decide si se omite la clave. Tampoco se crean usuarios
  // desde este acceso ni desde la recuperación de una clave.
  const { data: hasPin, error } = await supabase.rpc('user_has_pin', { p_phone: phone })
  if (error || hasPin !== false) return { error: 'Ingresa con tu clave o solicita recuperarla.' }
  // user_has_pin también devuelve false si el teléfono aún no existe.
  const { data: exists, error: lookupError } = await supabase.rpc('check_phone_exists', { p_phone: phone })
  if (lookupError || exists !== true) return { error: 'No pudimos confirmar la cuenta. Revisa el número o regístrate.' }
  return sendExistingPlayerSms(supabase, 'login-set-pin', phone)
}

async function registrationError(flow: string) {
  if (flow !== 'register') return null
  if (getBetaRegistrationMode() === 'closed') return 'El registro de la Beta 1 está cerrado temporalmente. Inténtalo más tarde.'
  return betaCampaignError()
}

export async function verifyOtp(prevState: unknown, formData: FormData) {
  const limitError = await limitAttempts('verify_otp', 5, 60)
  if (limitError) return { error: limitError }
  const token = otpTokenSchema.safeParse(formData.get('token'))
  if (!token.success) {
    return { fieldErrors: { token: token.error.issues[0].message } }
  }

  const flow = String(formData.get('flow'))
  const challenge = await currentSms(flow)
  if (!challenge) return { error: expired }
  const blocked = await registrationError(flow) ?? await limitAttempts('verify_phone', 5, 300, challenge.phone)
  if (blocked) return { error: blocked }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.verifyOtp({
    phone: challenge.phone,
    token: token.data,
    type: 'sms',
  })
  if (error?.code === 'otp_expired' || error?.message === 'Token has expired or is invalid') {
    return { fieldErrors: { token: 'El código es incorrecto o ha vencido. Solicita otro si lo necesitas.' } }
  }
  if (error) return { error: 'No pudimos verificar el código. Intenta de nuevo en unos minutos.' }
  if (!data.user) return { error: 'Error de verificación. Intenta de nuevo.' }
  if (!(await challenge.consume())) return rejectSession(supabase, expired)

  const sanction = await checkAccountSanction(supabase, data.user.id)
  if (sanction.blocked) return { error: sanction.error }
  if (flow === 'device-verify') return finishPlayerLogin(supabase, data.user.id, true)
  if (flow === 'register') {
    const { error: phoneErr } = await supabase.rpc('sync_my_auth_profile')
    if (phoneErr) return rejectSession(supabase, 'No se pudo guardar el teléfono confirmado. Intenta de nuevo.')
  }
  const pinFlow = flow === 'recovery' ? 'recovery' : 'register'
  if (!(await allowPin(pinFlow, data.user.id))) return rejectSession(supabase, expired)
  redirect(pinFlow === 'recovery' ? '/recovery/pin' : '/register/player/pin')
}

export async function resendOtp(flow: ResendOtpFlow, formData: FormData): Promise<{ ok: true } | { error: string }> {
  const turnstile = await verifyTurnstile(formData, 'resend')
  if (!turnstile.success) return { error: turnstile.error }
  const limitError = await limitAttempts('resend_otp', 3, 300)
  if (limitError) return { error: limitError }
  const challenge = await currentSms(flow)
  if (!challenge) return { error: expired }
  const blocked = await registrationError(flow) ?? await limitAttempts('sms', 1, 60, challenge.phone)
  if (blocked) return { error: blocked }

  const supabase = await createClient()
  if (!await reserveBetaSms(challenge.phone, 'resend')) return { error: smsUnavailable }
  const { error } = await supabase.auth.signInWithOtp({
    phone: challenge.phone, options: { shouldCreateUser: false },
  })
  if (error) return { error: smsError(error.message) }
  return await challenge.renew() ? { ok: true } : { error: expired }
}

/**
 * Login para administradores existentes.
 */
export async function loginAdmin(prevState: unknown, formData: FormData) {
  const rl = await enforceRateLimiting('login_admin', 5, 300)
  if (!rl.success) return { error: rl.error }

  const email = (formData.get('email') as string ?? '').trim()
  const password = (formData.get('password') as string ?? '')

  const parsed = loginAdminSchema.safeParse({ email, password })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  })

  if (error) {
    if (isSupabaseLegacyKeyDisabled(error.message)) {
      return { error: SUPABASE_KEY_OUTAGE_MESSAGE }
    }
    return { error: 'Correo o contraseña incorrectos.' }
  }

  // Verificar que sea admin ANTES de decidir MFA/setup
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', data.user.id)
    .single()

  if (profileError || profile?.role !== 'admin') {
    await supabase.auth.signOut()
    return { error: 'Acceso denegado: Se requiere rol de administrador' }
  }

  // Verificar MFA TOTP
  const { data: factors } = await supabase.auth.mfa.listFactors()
  const totpFactor = factors?.totp?.find((f) => f.status === 'verified') ?? factors?.totp?.[0]

  if (totpFactor) {
    // Do NOT enforceSessionPolicy here — defer until MFA is verified
    redirect('/login/admin/mfa')
  }

  // Admin sin TOTP configurado → forzar configuración de 2FA
  // Do NOT enforceSessionPolicy here — defer until setup is verified
  redirect('/login/admin/mfa/setup')
}

/**
 * Registro para nuevos administradores (opcional para el flujo actual).
 */
export async function registerAdmin(prevState: unknown, formData: FormData) {
  const inviteToken = (formData.get('inviteToken') as string ?? '').trim()
  const expectedToken = process.env.ADMIN_INVITE_TOKEN

  if (!expectedToken || inviteToken !== expectedToken) {
    return { error: 'Token de invitación inválido o no configurado.' }
  }

  const email = (formData.get('email') as string ?? '').trim()
  const password = formData.get('password') as string ?? ''
  const fullName = (formData.get('fullName') as string ?? '').trim()

  const parsed = registerAdminSchema.safeParse({ email, password, fullName })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()

  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: {
        full_name: parsed.data.fullName
      }
    }
  })

  if (error) return { error: error.message }
  
  // El alta asistida nunca concede el rol. Auth local puede abrir una sesión de jugador.
  if (data?.session) await supabase.auth.signOut({ scope: 'local' })
  redirect('/login/admin?alta=pendiente')
}

export async function verifyAdminTotp(prevState: unknown, formData: FormData) {
  const supabase = await createClient()
  // Hydrate session from cookies before MFA calls
  const { data: { user }, error: userError } = await supabase.auth.getUser()
  const code = formData.get('code') as string

  if (userError || !user) {
    return { error: 'Sesión inválida. Inicia sesión de nuevo.' }
  }

  const { data: factors } = await supabase.auth.mfa.listFactors()
  const totpFactor = factors?.totp?.find((f) => f.status === 'verified') ?? factors?.totp?.[0]

  if (!totpFactor) return { error: 'No hay factor TOTP configurado' }

  const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({
    factorId: totpFactor.id,
  })

  if (challengeError) return { error: challengeError.message }

  const { error: verifyError } = await supabase.auth.mfa.verify({
    factorId: totpFactor.id,
    challengeId: challenge.id,
    code,
  })

  if (verifyError) return { error: verifyError.message }

  // Enforce single-session policy after successful MFA
  await enforceSessionPolicy(user.id)

  redirect('/admin')
}

export async function redeemAdminRecoveryCode(prevState: unknown, formData: FormData) {
  const rl = await enforceRateLimiting('admin_recovery_code', 5, 300)
  if (!rl.success) return { error: rl.error }

  const code = (formData.get('code') as string ?? '').trim()
  const parsed = adminRecoveryCodeSchema.safeParse(code)

  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()

  const { data: { user }, error: userError } = await supabase.auth.getUser()
  if (userError || !user) {
    return { error: 'Sesión inválida. Inicia sesión de nuevo para usar un código de recuperación.' }
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single()

  if (profileError || profile?.role !== 'admin') {
    return { error: 'Acceso denegado.' }
  }

  const { data: factors, error: factorsError } = await supabase.auth.mfa.listFactors()
  if (factorsError || !factors) return { error: 'No se pudo verificar el segundo factor.' }
  const totpFactor = factors.totp?.find(factor => factor.status === 'verified')
  // El usuario todavía está en AAL1. Solo el servidor puede canjear un código
  // y retirar el factor verificado de la misma identidad autenticada.
  const { createAdminClient } = await import('@/utils/supabase/server')
  const admin = await createAdminClient({ isolated: true })
  const attempt = { p_admin: user.id, p_hash: hashAdminRecoveryCode(parsed.data), p_attempt: crypto.randomUUID() }
  const consume = async () => {
    try {
      const result = await admin.rpc('admin_consume_recovery_code', attempt)
      return result.error ? null : result.data === true
    } catch {
      return null
    }
  }
  const consumed = (await consume()) ?? await consume()
  if (consumed === null) return { error: 'No se pudo consumir el código de recuperación.' }
  if (!consumed) return { error: 'Código de recuperación inválido o ya utilizado.' }

  if (totpFactor) {
    const { error: removalError } = await admin.auth.admin.mfa.deleteFactor({ userId: user.id, id: totpFactor.id })
    if (removalError) return { error: 'Código consumido. No se pudo retirar el factor. Usa otro código o solicita asistencia.' }
  }

  redirect('/login/admin/mfa/setup?recovery=1')
}

export async function enrollAdminTotp() {
  const supabase = await createClient()
  const { data: { user }, error: userError } = await supabase.auth.getUser()

  if (userError || !user) {
    return { error: 'Sesión expirada. Inicia sesión de nuevo.', sessionExpired: true }
  }

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'Mesa Primera',
    friendlyName: 'Mesa Primera Admin',
  })

  if (error) return { error: error.message }

  return {
    factorId: data.id,
    qrCode: data.totp.qr_code,
    secret: data.totp.secret,
  }
}

/**
 * Completa la configuración inicial de TOTP para un administrador.
 * Recibe el factorId y el código generado por la app autenticadora.
 */
export async function verifyAdminTotpSetup(prevState: unknown, formData: FormData) {
  const supabase = await createClient()
  const { data: { user }, error: userError } = await supabase.auth.getUser()

  if (userError || !user) {
    return { error: 'Sesión expirada. Inicia sesión de nuevo.' }
  }

  const factorId = formData.get('factorId') as string
  const code = formData.get('code') as string

  if (!factorId || !code) {
    return { error: 'Factor ID y código son requeridos.' }
  }

  const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({
    factorId,
  })

  if (challengeError) return { error: challengeError.message }

  const { error: verifyError } = await supabase.auth.mfa.verify({
    factorId,
    challengeId: challenge.id,
    code,
  })

  if (verifyError) return { error: 'Código inválido. Asegúrate de ingresar el código actual de tu app.' }

  // Enforce single-session policy after successful MFA setup
  await enforceSessionPolicy(user.id)

  redirect('/admin')
}

export async function signOut(redirectTo: string = '/login/player') {
  const supabase = await createClient()
  await supabase.auth.signOut()

  redirect(redirectTo === '/login/admin' ? '/login/admin' : '/login/player')
}

// ─── PIN Setup & Recovery ────────────────────────────────────────────────────

/**
 * Establece o actualiza el PIN de 6 dígitos para el jugador autenticado.
 * Se usa tanto en el registro como en la recuperación de PIN.
 */
export async function setPlayerPin(prevState: unknown, formData: FormData) {
  const limitError = await limitAttempts('set_pin', 5, 300)
  if (limitError) return { error: limitError }

  const pin = (formData.get('pin') as string ?? '').trim()
  const pinConfirm = (formData.get('pinConfirm') as string ?? '').trim()
  const flow = (formData.get('flow') as string ?? 'register').trim()

  const parsed = setPinSchema.safeParse({ pin, pinConfirm })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()

  // Ensure user is authenticated
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    redirect('/login/player')
  }

  const sanction = await checkAccountSanction(supabase, user.id)
  if (sanction.blocked) return { error: sanction.error }
  if (!(await consumePin(flow, user.id))) return { error: expired }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.pin })
  // Auth puede haber guardado la clave antes de un fallo de sincronización.
  // Solo el código exacto same_password permite confirmar el perfil al reintentar.
  if (error && error.code !== 'same_password') {
    if (!(await allowPin(flow, user.id))) return rejectSession(supabase, expired)
    return { error: 'No se pudo configurar la clave. Intenta de nuevo.' }
  }
  const { error: profileError } = await supabase.rpc('sync_my_auth_profile', { p_confirm_pin: true })
  if (profileError) {
    if (!(await allowPin(flow, user.id))) return rejectSession(supabase, expired)
    return { error: 'La clave se guardó, pero no se pudo sincronizar el perfil.' }
  }
  return finishPlayerLogin(supabase, user.id, true)
}

/**
 * Inicia la recuperación de PIN: valida que el teléfono exista y envía OTP.
 */
export async function startPinRecovery(prevState: unknown, formData: FormData) {
  const turnstile = await verifyTurnstile(formData, 'recovery')
  if (!turnstile.success) return { error: turnstile.error }

  const limitError = await limitAttempts('pin_recovery', 3, 300)
  if (limitError) return { error: limitError }

  const rawPhone = (formData.get('phone') as string ?? '').trim()
  const parsed = loginPlayerSchema.safeParse({ phone: rawPhone })
  if (!parsed.success) {
    return { fieldErrors: flattenZodErrors(parsed.error) }
  }

  const supabase = await createClient()
  const phone = normalizePhone(parsed.data.phone)

  const { data: phoneExists, error } = await supabase.rpc('check_phone_exists', { p_phone: phone })
  if (error || typeof phoneExists !== 'boolean') return { error: SUPABASE_KEY_OUTAGE_MESSAGE }
  if (!phoneExists) return { error: 'No encontramos una cuenta con este número. ¿Deseas registrarte?' }
  return sendExistingPlayerSms(supabase, 'recovery', phone)
}

/**
 * Comprueba si un teléfono tiene PIN configurado (usado por el UI de login).
 *
 * Devuelve:
 *  - `true`  → la cuenta tiene PIN y debe mostrarse el formulario de clave.
 *  - `false` → la cuenta existe pero aún no tiene PIN (flujo legacy por SMS).
 *  - `null`  → no fue posible determinarlo (RPC falló o backend caído). La UI
 *              debe tratar este caso como "desconocido" y mostrar el flujo de
 *              PIN por defecto, nunca afirmar que la cuenta no tiene clave.
 */
export async function checkPhoneHasPin(phone: string): Promise<boolean | null> {
  if (!loginPlayerSchema.safeParse({ phone }).success || await limitAttempts('check_pin', 10, 60)) return null
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('user_has_pin', { p_phone: normalizePhone(phone) })
    return error || typeof data !== 'boolean' ? null : data
  } catch {
    return null
  }
}
