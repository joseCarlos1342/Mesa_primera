"use client"

import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'

function VerifyContent() {
  const searchParams = useSearchParams()
  const phone = searchParams.get('phone') || ''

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
          Enviamos un código de 6 dígitos a{' '}
          <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-text-premium">{phone}</span>
        </p>
      }
    >
      <PlayerOtpForm phone={phone} flow="register" changePhoneHref="/register/player" />
    </AuthShell>
  )
}

export default function RegisterVerifyPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#0a0a0a]" />}>
      <VerifyContent />
    </Suspense>
  )
}
