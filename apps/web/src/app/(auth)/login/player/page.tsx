"use client"

import { Suspense, useRef, useActionState, useEffect, useState, useTransition } from 'react'
import { useSearchParams } from 'next/navigation'
import { loginWithPin, loginWithPhone, checkPhoneHasPin } from '../../auth-actions'
import Link from 'next/link'
import { phoneSchema, pinSchema } from '@/lib/validations'
import { logoutOneSignalUser } from '@/components/OneSignalPushOptIn'
import { TurnstileWidget } from '@/components/auth/turnstile-widget'
import { usePinVisibility } from '@/components/auth/use-pin-visibility'
import { useFieldErrors } from '@/components/auth/use-field-errors'
import { AuthShell, BetaWelcome } from '@/components/auth/AuthShell'
import { AuthAlert, AuthButton, AuthField, pasteNationalPhone, AuthFooter, authTextLink } from '@/components/auth/AuthForm'

type LoginState = { error?: string; fieldErrors?: Record<string, string> } | null

// Cada vía conserva sus propios avisos. Una respuesta nueva puede traer
// el mismo mensaje y debe volver a mostrarse si falla el siguiente intento.
function useLoginFeedback(response: LoginState) {
  const [edited, setEdited] = useState<LoginState>(null)
  const { serverErrors, clearFieldErrors } = useFieldErrors(response?.fieldErrors)

  function edit(...fields: string[]) {
    setEdited(response)
    clearFieldErrors(...fields)
  }

  return { error: edited === response ? null : response?.error, serverErrors, edit }
}

function PlayerLoginContent() {
  const [pinState, pinFormAction, isPinPending] = useActionState(loginWithPin, null)
  const [otpState, otpFormAction, isOtpPending] = useActionState(loginWithPhone, null)
  const [phoneError, setPhoneError] = useState<string | null>(null)
  const [pinError, setPinError] = useState<string | null>(null)
  const [phoneTouched, setPhoneTouched] = useState(false)
  const [pinTouched, setPinTouched] = useState(false)
  const [phoneValue, setPhoneValue] = useState('')
  const lookup = useRef(0)
  const [pinValue, setPinValue] = useState('')
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [isCheckingPin, startCheckingPin] = useTransition()
  const searchParams = useSearchParams()
  const wasKicked = searchParams.get('kicked') === 'true'

  useEffect(() => {
    // Desvincular push ante cierre forzado por sesión única (middleware o ForceLogout).
    if (wasKicked) void logoutOneSignalUser()
  }, [wasKicked])

  const isPending = isPinPending || isOtpPending
  const visibility = usePinVisibility('login-pin', 'clave', isPending)

  function validatePhone(value: string) {
    const result = phoneSchema.safeParse(value.trim())
    setPhoneError(result.success ? null : result.error.issues[0].message)
    return result.success
  }

  function validatePin(value: string) {
    const result = pinSchema.safeParse(value.trim())
    setPinError(result.success ? null : result.error.issues[0].message)
  }

  const pinFeedback = useLoginFeedback(pinState)
  const otpFeedback = useLoginFeedback(otpState)
  const feedback = hasPin === false ? otpFeedback : pinFeedback

  function updatePhone(digits: string) {
    if (digits === phoneValue) return
    lookup.current++
    feedback.edit('phone', 'pin')
    setHasPin(null)
    setPinValue('')
    setPinTouched(false)
    setPinError(null)
    visibility.hide()
    setPhoneValue(digits)
    if (phoneTouched) validatePhone(digits)
  }

  async function handlePhoneBlur(value: string) {
    setPhoneTouched(true)
    const isValid = validatePhone(value)

    if (isValid && value.length === 10) {
      // Check if user has a PIN configured. `null` significa "desconocido"
      // (p.ej. RPC caído): la UI trata ese caso como si tuviera PIN para no
      // mostrar el mensaje engañoso "tu cuenta no tiene clave".
      const request = ++lookup.current
      startCheckingPin(async () => {
        const result = await checkPhoneHasPin(value).catch(() => null)
        if (lookup.current === request) setHasPin(result)
      })
    }
  }

  const { serverErrors } = feedback
  const displayPhoneError = serverErrors.phone ?? phoneError
  const displayPinError = serverErrors.pin ?? pinError
  const phoneIsValid = phoneTouched && !displayPhoneError
  const pinIsValid = pinTouched && !displayPinError

  return (
    <AuthShell
      deal
      nav={{ href: '/register/player', label: 'Crear cuenta', quiet: true }}
      title={
        <>
          Inicia <span className="italic text-brand-gold-light">sesión</span>
        </>
      }
      lead={<BetaWelcome>Escribe tu celular y tu clave de 6 dígitos.</BetaWelcome>}
    >
      <div className="space-y-4">
        {wasKicked && (
          <AuthAlert tone="notice">Se ha iniciado sesión en otro dispositivo. Tu sesión anterior ha expirado.</AuthAlert>
        )}
        {feedback.error && <AuthAlert>{feedback.error}</AuthAlert>}
      </div>

      <form action={hasPin === false ? otpFormAction : pinFormAction} className="mt-2 space-y-7">
        <AuthField
          label="Tu número de celular"
          name="phone"
          type="tel"
          inputMode="numeric"
          autoComplete="username"
          maxLength={10}
          required
          placeholder="3001234567"
          prefix="+57"
          mono
          disabled={isPending}
          value={phoneValue}
          onChange={e => updatePhone(e.target.value.replace(/\D/g, ''))}
          onPaste={event => pasteNationalPhone(event, updatePhone)}
          onBlur={e => handlePhoneBlur(e.target.value)}
          error={displayPhoneError}
          valid={phoneIsValid && !isCheckingPin}
          hint={isCheckingPin ? 'Comprobando tu cuenta…' : undefined}
        />

        {/* Clave: visible salvo que la cuenta confirme que aún no tiene PIN */}
        {hasPin !== false && (
          <AuthField
            name="pin"
            label="Tu clave de 6 dígitos"
            id="login-pin"
            labelAside={visibility.toggle}
            type={visibility.type}
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={6}
            required
            mono
            disabled={isPending}
            value={pinValue}
            onChange={event => {
              const digits = event.target.value.replace(/\D/g, '').slice(0, 6)
              feedback.edit('pin')
              setPinValue(digits)
              if (pinTouched) validatePin(digits)
            }}
            onBlur={() => {
              if (!pinValue) return
              setPinTouched(true)
              validatePin(pinValue)
            }}
            error={displayPinError}
            valid={pinIsValid}
          />
        )}

        {hasPin === false && (
          <AuthAlert tone="notice">
            Tu cuenta aún no tiene clave. Te enviaremos un código SMS para configurarla.
          </AuthAlert>
        )}

        {!isPending && <TurnstileWidget action={hasPin === false ? 'login_phone' : 'login_pin'} />}

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Autenticando…' : hasPin === false ? 'Enviar código SMS' : 'Entrar a jugar'}
        </AuthButton>
      </form>

      <AuthFooter>
        {hasPin !== false && (
          <p>
            ¿Olvidaste tu clave?{' '}
            <Link href="/recovery" className={authTextLink}>
              Recupérala aquí
            </Link>
          </p>
        )}
        <p>
          ¿Aún no tienes cuenta?{' '}
          <Link href="/register/player" className={authTextLink}>
            Regístrate aquí
          </Link>
        </p>
      </AuthFooter>
    </AuthShell>
  )
}

export default function PlayerLoginPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#0a0a0a]" />}>
      <PlayerLoginContent />
    </Suspense>
  )
}
