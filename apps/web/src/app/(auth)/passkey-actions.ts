'use server'

import { cookies } from 'next/headers'
import { createClient, createAdminClient } from '@/utils/supabase/server'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'
import { enforceSessionPolicy } from './auth-actions-helpers'
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from '@simplewebauthn/server'
import { normalizePhone } from '@/lib/phone'
import { randomUUID } from 'node:crypto'
import { redis } from '@/utils/redis'

// ─── Constants ──────────────────────────────────────────────────────────────

const RP_NAME = 'Mesa Primera'
const CHALLENGE_COOKIE = 'webauthn_challenge'
const CHALLENGE_MAX_AGE = 120 // 2 minutes

function getRpId(): string {
  return (process.env.WEBAUTHN_RP_ID ?? 'localhost').trim()
}

function getExpectedOrigins(): string[] {
  const origins = process.env.WEBAUTHN_ORIGINS
  if (origins) return origins.split(',').map(o => o.trim()).filter(Boolean)
  return ['http://localhost:3000', 'https://localhost:3000']
}

// PostgREST entrega las columnas bytea con el prefijo hexadecimal de PostgreSQL.
// Los primeros registros guardaron el texto base64 dentro de la columna binaria.
function readCredentialKey(stored: string) {
  if (!stored.startsWith('\\x')) {
    const bytes = Buffer.from(stored, 'base64')
    if (bytes.toString('base64') !== stored) throw new Error('Formato de credencial no válido')
    return bytes
  }
  const hex = stored.slice(2)
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) throw new Error('Formato de credencial no válido')
  const bytes = Buffer.from(hex, 'hex')
  const text = bytes.toString('latin1')
  return /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : bytes
}

type ChallengePurpose = 'registration' | 'authentication'

// La cookie solo lleva una referencia opaca. El titular se determina en el servidor.
async function storeChallenge(challenge: string, purpose: ChallengePurpose, userId: string) {
  const reference = randomUUID()
  const stored = await redis.setex(
    `webauthn:challenge:${reference}`,
    CHALLENGE_MAX_AGE,
    JSON.stringify({ challenge, purpose, userId }),
  )
  if (stored === null) throw new Error('Redis is required for passkey challenges')
  const cookieStore = await cookies()
  cookieStore.set(CHALLENGE_COOKIE, reference, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: CHALLENGE_MAX_AGE,
  })
}

/** Retrieve and atomically consume a challenge for its intended operation. */
async function consumeChallenge(purpose: ChallengePurpose) {
  const cookieStore = await cookies()
  const value = cookieStore.get(CHALLENGE_COOKIE)?.value ?? null
  if (value) {
    cookieStore.delete(CHALLENGE_COOKIE)
  }
  if (!value) return null

  const raw = await redis.consume(`webauthn:challenge:${value}`)
  if (!raw) return null

  try {
    const stored = JSON.parse(raw) as { challenge?: unknown; purpose?: unknown; userId?: unknown }
    if (stored.purpose !== purpose || typeof stored.challenge !== 'string' || !stored.challenge ||
        typeof stored.userId !== 'string' || !stored.userId) return null
    return { challenge: stored.challenge, userId: stored.userId }
  } catch {
    return null
  }
}

// ─── 1. Registration: generate options ─────────────────────────────────────

export async function getPasskeyRegistrationOptions() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: 'No autenticado' }

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: getRpId(),
    userName: user.user_metadata?.username ?? user.phone ?? user.id,
    userDisplayName: user.user_metadata?.full_name ?? 'Jugador',
    userID: new TextEncoder().encode(user.id),
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      userVerification: 'required',
      residentKey: 'discouraged',
    },
    timeout: 60000,
  })

  try {
    await storeChallenge(options.challenge, 'registration', user.id)
  } catch {
    return { error: 'No se pudo preparar la verificación biométrica.' }
  }

  return { options }
}

// ─── 2. Registration: verify response ──────────────────────────────────────

export async function verifyPasskeyRegistration(response: RegistrationResponseJSON) {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: 'No autenticado' }

  let request
  try {
    request = await consumeChallenge('registration')
  } catch {
    return { error: 'No se pudo comprobar la solicitud. Intenta de nuevo.' }
  }
  if (!request || request.userId !== user.id) return { error: 'La verificación venció. Intenta de nuevo.' }

  let verification
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: request.challenge,
      expectedOrigin: getExpectedOrigins(),
      expectedRPID: getRpId(),
      requireUserVerification: true,
    })
  } catch {
    console.error('[PASSKEY] Falló la verificación de registro.')
    return { error: 'La verificación biométrica falló.' }
  }

  if (!verification.verified || !verification.registrationInfo) {
    return { error: 'La verificación biométrica falló.' }
  }

  const { credential, credentialBackedUp } = verification.registrationInfo

  const adminSupabase = await createAdminClient({ isolated: true })
  // La passkey es independiente de los 30 días de confianza del PIN. El navegador
  // no elige el registro de destino ni puede reemplazar otra credencial al activarla.
  const { error: dbError } = await adminSupabase.from('user_devices').insert({
    user_id: user.id,
    device_id: randomUUID(),
    credential_id: credential.id,
    public_key: '\\x' + Buffer.from(credential.publicKey).toString('hex'),
    sign_count: credential.counter,
    transports: credential.transports ?? ['internal'],
    is_trusted: true,
    fingerprint: { backed_up: credentialBackedUp, registered_at: new Date().toISOString() },
  })

  if (dbError) {
    console.error('[PASSKEY] Falló el guardado de la credencial.')
    return { error: 'No se pudo guardar la credencial.' }
  }

  return { ok: true, credentialId: credential.id }
}

// ─── 3. Authentication (Fast Login): generate options ──────────────────────

export async function getPasskeyLoginOptions(phone: string) {
  const rl = await enforceRateLimiting('passkey_login_options', 10, 60)
  if (!rl.success) return { error: rl.error }

  const normalized = normalizePhone(phone)

  const adminSupabase = await createAdminClient({ isolated: true })

  // Find user by phone
  const { data: profile } = await adminSupabase
    .from('profiles')
    .select('id')
    .eq('phone', normalized)
    .maybeSingle()

  if (!profile) return { available: false }

  // Find trusted passkey devices for this user
  const { data: devices, error } = await adminSupabase
    .from('user_devices')
    .select('credential_id, transports')
    .eq('user_id', profile.id)
    .eq('is_trusted', true)
    .not('credential_id', 'is', null)
    .not('public_key', 'is', null)

  if (error || !devices?.length) {
    return { available: false }
  }

  const options = await generateAuthenticationOptions({
    rpID: getRpId(),
    allowCredentials: devices.map(d => ({
      id: d.credential_id!,
      transports: (d.transports as AuthenticatorTransport[] | undefined) ?? ['internal'],
    })),
    userVerification: 'required',
    timeout: 60000,
  })

  try {
    await storeChallenge(options.challenge, 'authentication', profile.id)
  } catch {
    return { error: 'No se pudo preparar el acceso biométrico.' }
  }

  return { available: true, options }
}

// ─── 4. Authentication (Fast Login): verify assertion ──────────────────────

export async function verifyPasskeyLogin(
  phone: string,
  response: AuthenticationResponseJSON,
) {
  const rl = await enforceRateLimiting('passkey_login_verify', 5, 60)
  if (!rl.success) return { error: rl.error }

  let request
  try {
    request = await consumeChallenge('authentication')
  } catch {
    return { error: 'No se pudo comprobar la solicitud. Intenta de nuevo.' }
  }
  if (!request) return { error: 'La verificación venció. Intenta de nuevo.' }

  const normalized = normalizePhone(phone)
  const adminSupabase = await createAdminClient({ isolated: true })

  // Find the specific credential used
  const { data: device } = await adminSupabase
    .from('user_devices')
    .select('user_id, credential_id, public_key, sign_count')
    .eq('credential_id', response.id)
    .eq('user_id', request.userId)
    .eq('is_trusted', true)
    .maybeSingle()

  if (!device?.public_key || device.user_id !== request.userId) {
    return { error: 'Dispositivo no reconocido.' }
  }

  // Verify the user matches the phone
  const { data: profile } = await adminSupabase
    .from('profiles')
    .select('id, phone')
    .eq('id', device.user_id)
    .eq('phone', normalized)
    .maybeSingle()

  if (!profile) {
    return { error: 'Dispositivo no coincide con el teléfono.' }
  }

  const account = await enforceRateLimiting('passkey_login_verify', 5, 300, device.user_id)
  if (!account.success) return { error: account.error }

  let verification
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: request.challenge,
      expectedOrigin: getExpectedOrigins(),
      expectedRPID: getRpId(),
      requireUserVerification: true,
      credential: {
        id: device.credential_id!,
        publicKey: readCredentialKey(device.public_key),
        counter: Number(device.sign_count ?? 0),
        transports: ['internal'],
      },
    })
  } catch {
    console.error('[PASSKEY] Falló la verificación de acceso.')
    return { error: 'La verificación biométrica falló.' }
  }

  if (!verification.verified) {
    return { error: 'La verificación biométrica falló.' }
  }

  // Persiste el contador y detecta carreras o retrocesos del autenticador.
  const signCountUpdate = adminSupabase
    .from('user_devices')
    .update({
      sign_count: verification.authenticationInfo.newCounter,
      last_login_at: new Date().toISOString(),
    })
    .eq('credential_id', device.credential_id!)
    .eq('user_id', device.user_id)
    .eq('is_trusted', true)
  const signCountQuery = device.sign_count === null
    ? signCountUpdate.is('sign_count', null)
    : signCountUpdate.eq('sign_count', Number(device.sign_count ?? 0))
  const { data: updatedDevice, error: signCountError } = await signCountQuery
    .select('credential_id')
    .maybeSingle()

  if (signCountError || !updatedDevice) {
    console.error('[PASSKEY] No se pudo confirmar el contador de la credencial.')
    return { error: 'No se pudo actualizar la credencial. Intenta de nuevo.' }
  }

  // Conserva el correo confirmado al entrar con una cuenta de Google. Solo
  // las altas por celular sin correo necesitan el alias interno de Auth.
  const adminAuth = adminSupabase.auth.admin
  const { data: owner, error: ownerError } = await adminAuth.getUserById(device.user_id)
  if (ownerError || owner.user?.id !== device.user_id || (owner.user.email && !owner.user.email_confirmed_at)) {
    return { error: 'Error al preparar la sesión. Intenta de nuevo.' }
  }
  let email = owner.user.email
  if (!email) {
    email = 'player-' + device.user_id + '@passkey.mesa-primera.internal'
    const { error: updateUserError } = await adminAuth.updateUserById(device.user_id, {
      email,
      email_confirm: true,
    })
    if (updateUserError) {
      console.error('[PASSKEY] No se pudo preparar la sesión.')
      return { error: 'Error al preparar la sesión. Intenta de nuevo.' }
    }
  }

  const { data: linkData, error: linkError } = await adminAuth.generateLink({ type: 'magiclink', email })
  if (linkError || !linkData?.properties?.hashed_token || linkData.user.id !== device.user_id) {
    console.error('[PASSKEY] Falló la creación del enlace de sesión.')
    return { error: 'Error al crear sesión. Intenta con SMS.' }
  }

  // Exchange the hashed token for a real session (sets cookies via SSR client)
  const supabase = await createClient()
  const { error: verifyError } = await supabase.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: 'magiclink',
  })

  if (verifyError) {
    console.error('[PASSKEY] Falló el inicio de sesión.')
    return { error: 'Error al crear sesión. Intenta con SMS.' }
  }

  const { data: sessionUserData, error: sessionUserError } = await supabase.auth.getUser()
  if (sessionUserError || sessionUserData.user?.id !== device.user_id) {
    await supabase.auth.signOut()
    return { error: 'La sesión biométrica no coincide con la cuenta.' }
  }

  await enforceSessionPolicy(device.user_id)

  return { ok: true }
}
