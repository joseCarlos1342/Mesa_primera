"use client"

import { useActionState, useEffect, useState } from 'react'
import { completeGoogleRegistration, getGoogleUserData } from '../../../auth-actions'
import { AvatarSelector } from '@/components/auth/avatar-selector'
import { Mail } from 'lucide-react'
import { RegistrationForm } from '../registration-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { AuthAlert, AuthButton } from '@/components/auth/AuthForm'

export default function CompleteGoogleRegistrationPage() {
  const [state, formAction, isPending] = useActionState(completeGoogleRegistration, null)
  const [selectedAvatar, setSelectedAvatar] = useState('as-oros')
  const [googleData, setGoogleData] = useState<{ fullName: string; email: string; avatarUrl: string } | null>(null)

  useEffect(() => {
    getGoogleUserData().then(setGoogleData)
  }, [])

  return (
    <AuthShell
      wide
      steps={{ labels: REGISTER_STEPS, current: 1 }}
      title={
        <>
          Casi <span className="italic text-brand-gold-light">listo</span>
        </>
      }
      lead="Completa tu perfil de Google para empezar a jugar."
      panelTitle={
        <>
          Tu lugar en <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
    >
      {googleData?.email && (
        <div className="mb-6 flex min-w-0 items-start gap-3 rounded-lg border border-[#8b6b2e]/60 bg-[#120806] px-4 py-3.5 text-base text-[#d9d3bf]">
          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-brand-gold" aria-hidden="true" />
          <div className="min-w-0">
            <p>Conectado como</p>
            <p className="break-words font-semibold text-text-premium [overflow-wrap:anywhere]">{googleData.email}</p>
          </div>
        </div>
      )}

      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}

      <RegistrationForm
        formAction={formAction}
        isPending={isPending}
        initialName={googleData?.fullName}
        fieldErrors={state?.fieldErrors}
      >
        <AvatarSelector onSelect={setSelectedAvatar} selectedId={selectedAvatar} />
        <input type="hidden" name="avatarId" value={selectedAvatar} />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Guardando…' : 'Verificar teléfono'}
        </AuthButton>
      </RegistrationForm>
    </AuthShell>
  )
}
