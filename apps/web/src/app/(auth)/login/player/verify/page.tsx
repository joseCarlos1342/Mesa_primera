"use client"

import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'

function VerifyContent() {
  const searchParams = useSearchParams()
  const phone = searchParams.get('phone') || ''
  const requested = searchParams.get('flow')
  const flow = requested === 'register' || requested === 'login-set-pin' ||
    requested === 'device-verify' || requested === 'recovery' ? requested : 'login'

  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">código</span>
        </>
      }
      lead={
        <p>
          Enviamos un código de 6 dígitos a{' '}
          <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-text-premium">{phone}</span>
        </p>
      }
    >
      <PlayerOtpForm phone={phone} flow={flow} changePhoneHref="/login/player" />
    </AuthShell>
  )
}

export default function VerifyPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#0a0a0a]" />}>
      <VerifyContent />
    </Suspense>
  )
}
