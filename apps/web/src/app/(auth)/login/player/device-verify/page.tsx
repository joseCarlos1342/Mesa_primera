"use client"

import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { PlayerOtpForm } from '@/components/auth/player-otp-form'
import { AuthShell } from '@/components/auth/AuthShell'

function DeviceVerifyContent() {
  const searchParams = useSearchParams()
  const phone = searchParams.get('phone') || ''

  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">identidad</span>
        </>
      }
      lead={
        <p>
          Detectamos un inicio de sesión desde un dispositivo nuevo. Enviamos un código de seguridad a{' '}
          <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-text-premium">{phone}</span>
        </p>
      }
    >
      <PlayerOtpForm phone={phone} flow="device-verify" changePhoneHref="/login/player" />
    </AuthShell>
  )
}

export default function DeviceVerifyPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#0a0a0a]" />}>
      <DeviceVerifyContent />
    </Suspense>
  )
}
