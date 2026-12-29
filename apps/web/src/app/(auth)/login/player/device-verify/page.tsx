"use client"

import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'

export default function DeviceVerifyPage() {
  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">identidad</span>
        </>
      }
      lead={
        <p>
          Detectamos un inicio de sesión desde un dispositivo nuevo. Enviamos un código de seguridad al celular que ingresaste.
        </p>
      }
    >
      <PlayerOtpForm flow="device-verify" changePhoneHref="/login/player" />
    </AuthShell>
  )
}
