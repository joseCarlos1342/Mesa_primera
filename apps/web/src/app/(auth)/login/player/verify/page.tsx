"use client"

import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'

export default function VerifyPage() {
  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">código</span>
        </>
      }
      lead={
        <p>
          Enviamos un código de 6 dígitos al celular que ingresaste.
        </p>
      }
    >
      <PlayerOtpForm flow="login-set-pin" changePhoneHref="/login/player" />
    </AuthShell>
  )
}
