"use client"

import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { PlayerPinForm } from '@/components/auth/player-pin-form'
import { AuthFooter } from '@/components/auth/AuthForm'

export default function SetPinPage() {
  return (
    <AuthShell
      steps={{ labels: REGISTER_STEPS, current: 3 }}
      title={
        <>
          Crea tu <span className="italic text-brand-gold-light">clave</span>
        </>
      }
      lead="Elige una clave de 6 dígitos distinta a la de tu banco."
    >
      <PlayerPinForm flow="register" />

      <AuthFooter>
        <p>Si olvidas tu clave, podrás recuperarla por SMS.</p>
      </AuthFooter>
    </AuthShell>
  )
}
