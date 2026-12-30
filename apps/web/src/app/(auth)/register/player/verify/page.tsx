"use client"

import { useContext } from 'react'
import { RegistrationNotice } from '@/components/auth/invite-only'
import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'

export default function RegisterVerifyPage() {
  const notice = useContext(RegistrationNotice)
  if (notice) return notice
  return (
    <AuthShell
      steps={{ labels: REGISTER_STEPS, current: 2 }}
      title={
        <>
          Confirma tu <span className="italic text-brand-gold-light">número</span>
        </>
      }
      lead={
        <p>
          Enviamos un código de 6 dígitos al celular que ingresaste.
        </p>
      }
    >
      <PlayerOtpForm flow="register" changePhoneHref="/register/player" />
    </AuthShell>
  )
}
