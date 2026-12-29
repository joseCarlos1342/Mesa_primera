"use client"

import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { RECOVERY_STEPS } from '@/components/auth/AuthStepper'

export default function RecoveryVerifyPage() {
  return (
    <AuthShell
      steps={{ labels: RECOVERY_STEPS, current: 2 }}
      title={
        <>
          Confirma tu <span className="italic text-brand-gold-light">identidad</span>
        </>
      }
      lead={
        <p>
          Enviamos un código al celular que ingresaste.
        </p>
      }
      panelTitle={
        <>
          Vuelve a <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
      panelText="Recupera tu clave con un código SMS y sigue jugando con tu misma cuenta."
    >
      <PlayerOtpForm flow="recovery" changePhoneHref="/recovery" />
    </AuthShell>
  )
}
