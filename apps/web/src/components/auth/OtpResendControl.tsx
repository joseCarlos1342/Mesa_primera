'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { resendOtp, type ResendOtpFlow } from '@/app/(auth)/auth-actions'
import { authTextLink } from './AuthForm'

type OtpResendControlProps = {
  phone: string
  flow: ResendOtpFlow
  changePhoneHref: string
  initialCooldownSeconds?: number
}

export function OtpResendControl({
  phone,
  flow,
  changePhoneHref,
  initialCooldownSeconds = 60,
}: OtpResendControlProps) {
  const [cooldown, setCooldown] = useState(initialCooldownSeconds)
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  const handleResend = async () => {
    if (sending || cooldown > 0 || !phone.trim()) return
    setSending(true)
    setNotice(null)
    setError(null)
    try {
      const result = await resendOtp(phone, flow)
      if ('error' in result) {
        setError(result.error)
        return
      }
      setNotice('Enviamos un nuevo código por SMS.')
      setCooldown(initialCooldownSeconds)
    } catch {
      setError('No pudimos reenviar el código. Inténtalo de nuevo.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-2">
      <p>
        ¿Problemas con el SMS?{' '}
        <button
          type="button"
          onClick={() => void handleResend()}
          disabled={sending || cooldown > 0 || !phone.trim()}
          className={`${authTextLink} disabled:cursor-not-allowed disabled:opacity-60`}
        >
          {sending
            ? 'Enviando…'
            : cooldown > 0
              ? `Reintentar envío (${cooldown}s)`
              : 'Reintentar envío'}
        </button>
      </p>
      {notice && (
        <p role="status" className="text-sm text-[#7fe0a6]">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[#f08a7e]">
          {error}
        </p>
      )}
      <p>
        <Link href={changePhoneHref} className={authTextLink}>
          Cambiar número
        </Link>
      </p>
    </div>
  )
}
