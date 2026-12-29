"use client"

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { getPasskeyRegistrationOptions, verifyPasskeyRegistration } from '../../../passkey-actions'
import { Fingerprint, ShieldCheck, ArrowRight, Loader2 } from 'lucide-react'
import { startRegistration } from '@simplewebauthn/browser'
import { setAuthBypass } from '@/lib/app-lock-session'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { AuthAlert, AuthButton, AuthFooter } from '@/components/auth/AuthForm'

async function supportsBiometrics() {
  try {
    return !!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.())
  } catch {
    return false
  }
}

function cancelled(reason: unknown) {
  return reason instanceof Error &&
    /cancelled|canceled|AbortError|NotAllowedError/i.test(reason.name + ' ' + reason.message)
}

export default function BiometricSetupPage() {
  const router = useRouter()
  const [supported, setSupported] = useState<boolean | null>(null)
  const leaving = useRef(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  useEffect(() => {
    let active = true
    supportsBiometrics().then(supported => {
      if (!active || leaving.current) return
      setSupported(supported)
      if (!supported) router.replace('/')
    })
    return () => { active = false }
  }, [router])

  useEffect(() => {
    if (!success) return
    const timer = setTimeout(() => router.replace('/'), 1500)
    return () => clearTimeout(timer)
  }, [success, router])

  async function handleEnableBiometric() {
    setError(null)
    setIsLoading(true)
    try {
      const { options, error: optError } = await getPasskeyRegistrationOptions()
      if (optError || !options) {
        setError(optError ?? 'No se pudieron obtener las opciones de registro.')
        return
      }

      const registration = await startRegistration({ optionsJSON: options })

      const result = await verifyPasskeyRegistration(registration)

      if (result.error) {
        setError(result.error)
        return
      }

      setSuccess(true)
      setAuthBypass()
    } catch (e) {
      if (cancelled(e)) {
        setError('Verificación cancelada. Tu clave ya está guardada. Puedes volver a intentarlo o continuar sin huella.')
      } else {
        setError('Error al configurar la biometría. Puedes intentar de nuevo.')
      }
    } finally {
      setIsLoading(false)
    }
  }

  function handleSkip() {
    leaving.current = true
    setSupported(false)
    setAuthBypass()
    router.replace('/')
  }

  if (supported === false) {
    return (
      <p role="status" className="flex min-h-dvh items-center justify-center gap-3 bg-[#0a0a0a] text-lg text-[#d9d3bf]">
        <Loader2 className="h-5 w-5 animate-spin text-brand-gold motion-reduce:animate-none" aria-hidden="true" />
        Entrando…
      </p>
    )
  }

  if (supported === null) {
    return (
      <AuthShell
        steps={{ labels: REGISTER_STEPS, current: 4 }}
        title="Tu clave está lista"
        lead="La huella es opcional. Puedes continuar sin esperar."
      >
        <p className="mb-6 flex items-center gap-3 text-lg text-[#d9d3bf]" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-brand-gold motion-reduce:animate-none" aria-hidden="true" />
          Verificando compatibilidad…
        </p>
        <AuthButton variant="secondary" onClick={handleSkip}>
          Continuar sin activar huella
        </AuthButton>
      </AuthShell>
    )
  }

  if (success) {
    return (
      <AuthShell
        steps={{ labels: REGISTER_STEPS, current: 4 }}
        title="¡Listo!"
        lead="Ya puedes usar el desbloqueo de tu dispositivo para entrar a tu cuenta."
      >
        <p role="status" className="flex items-center gap-3 text-lg text-brand-gold-light">
          <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          Entrando...
        </p>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      steps={{ labels: REGISTER_STEPS, current: 4 }}
      title={
        <>
          ¿Activar <span className="italic text-brand-gold-light">huella digital</span>?
        </>
      }
      lead="Tu clave ya está guardada. Si quieres, también puedes entrar con tu huella o reconocimiento facial."
    >
      {error && <AuthAlert className="mb-6">{error}</AuthAlert>}

      <div className="space-y-4">
        <AuthButton
          onClick={handleEnableBiometric}
          pending={isLoading}
          icon={<Fingerprint className="h-6 w-6" aria-hidden="true" />}
        >
          {isLoading ? 'Verificando…' : 'Sí, activar huella'}
        </AuthButton>

        <AuthButton variant="secondary" onClick={handleSkip} disabled={isLoading} className="group">
          Ahora no, gracias
          <ArrowRight
            className="h-5 w-5 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </AuthButton>
      </div>

      <AuthFooter>
        <p>Siempre puedes entrar con tu celular y tu clave de 6 dígitos.</p>
      </AuthFooter>
    </AuthShell>
  )
}
