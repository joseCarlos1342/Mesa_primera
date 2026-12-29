"use client"

import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { RECOVERY_STEPS } from '@/components/auth/AuthStepper'

function RecoveryVerifyContent() {
  const searchParams = useSearchParams()
  const phone = searchParams.get('phone') || ''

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
          Enviamos un código a{' '}
          <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-text-premium">{phone}</span>
        </p>
      }
      panelTitle={
        <>
          Vuelve a <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
      panelText="Recupera tu clave con un código SMS y sigue jugando con tu misma cuenta."
    >
      <PlayerOtpForm phone={phone} flow="recovery" changePhoneHref="/recovery" />
    </AuthShell>
  )
}

export default function RecoveryVerifyPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#0a0a0a]" />}>
      <RecoveryVerifyContent />
    </Suspense>
  )
}
