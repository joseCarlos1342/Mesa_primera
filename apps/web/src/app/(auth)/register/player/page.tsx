"use client"

import { useActionState, useState } from 'react'
import { registerPlayer } from '../../auth-actions'
import { AvatarSelector } from '@/components/auth/avatar-selector'
import { GoogleSignInButton } from '@/components/auth/google-sign-in-button'
import { TurnstileWidget } from '@/components/auth/turnstile-widget'
import Link from 'next/link'
import { RegistrationForm } from './registration-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { AuthAlert, AuthButton, AuthDivider, AuthFooter, authTextLink } from '@/components/auth/AuthForm'

export default function PlayerRegisterPage() {
  const [state, formAction, isPending] = useActionState(registerPlayer, null)
  const [selectedAvatar, setSelectedAvatar] = useState('as-oros')

  return (
    <AuthShell
      deal
      wide
      nav={{ href: '/login/player', label: 'Iniciar sesión', quiet: true }}
      steps={{ labels: REGISTER_STEPS, current: 1 }}
      title={
        <>
          Crea tu <span className="italic text-brand-gold-light">cuenta</span>
        </>
      }
      lead="Regístrate gratis con tu celular. Después te enviaremos un código por SMS."
      panelTitle={
        <>
          Tu lugar en <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
      panelText="Crea tu cuenta gratis en Primera Riverada los 4 Ases y únete al club de cartas de Neiva. Juega Primera en tiempo real."
    >
      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}

      <RegistrationForm formAction={formAction} isPending={isPending} fieldErrors={state?.fieldErrors}>
        <AvatarSelector onSelect={setSelectedAvatar} selectedId={selectedAvatar} />
        <input type="hidden" name="avatarId" value={selectedAvatar} />

        <TurnstileWidget />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Registrando…' : 'Reclamar mi lugar'}
        </AuthButton>
      </RegistrationForm>

      <AuthDivider />
      <GoogleSignInButton label="Registrarme con Google" />

      <AuthFooter>
        <p>
          ¿Ya tienes cuenta?{' '}
          <Link href="/login/player" className={authTextLink}>
            Entrar ahora
          </Link>
        </p>
      </AuthFooter>
    </AuthShell>
  )
}
