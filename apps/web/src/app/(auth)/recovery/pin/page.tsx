"use client"

import { AuthShell } from '@/components/auth/AuthShell'
import { RECOVERY_STEPS } from '@/components/auth/AuthStepper'
import { PlayerPinForm } from '@/components/auth/player-pin-form'

export default function RecoveryPinPage() {
  return (
    <AuthShell
      steps={{ labels: RECOVERY_STEPS, current: 3 }}
      title={
        <>
          Restablece tu <span className="italic text-brand-gold-light">clave</span>
        </>
      }
      lead="Elige una nueva clave de 6 dígitos."
      panelTitle={
        <>
          Vuelve a <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
      panelText="Recupera tu clave con un código SMS y sigue jugando con tu misma cuenta."
    >
      <PlayerPinForm flow="recovery" />
    </AuthShell>
  )
}
