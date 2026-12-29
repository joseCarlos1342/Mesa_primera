'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { resendOtp, type ResendOtpFlow } from '@/app/(auth)/auth-actions'
import { TurnstileWidget } from './turnstile-widget'
import { authTextLink } from './AuthForm'

type OtpResendControlProps = {
  flow: ResendOtpFlow
  changePhoneHref: string
  initialCooldownSeconds?: number
  verifying?: boolean
  onSendingChange?: (sending: boolean) => void
  onResent?: () => void
}

export function OtpResendControl({
  flow,
  changePhoneHref,
  initialCooldownSeconds = 60,
  verifying = false,
  onSendingChange,
  onResent,
}: OtpResendControlProps) {
  const [cooldown, setCooldown] = useState(initialCooldownSeconds)
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const counting = cooldown > 0
  useEffect(() => {
    if (!counting) return
    // El móvil puede suspender los temporizadores mientras se lee el SMS.
    const deadline = Date.now() + initialCooldownSeconds * 1000
    function update() {
      window.clearTimeout(timer)
      const remaining = Math.max(0, deadline - Date.now())
      setCooldown(Math.ceil(remaining / 1000))
      if (remaining > 0) timer = window.setTimeout(update, Math.min(1000, remaining))
    }
    let timer = window.setTimeout(update, 1000)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [counting, initialCooldownSeconds])

  const handleResend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (verifying || sending || cooldown > 0) return
    setSending(true)
    onSendingChange?.(true)
    setNotice(null)
    setError(null)
    try {
      const result = await resendOtp(flow, new FormData(event.currentTarget))
      if ('error' in result) {
        setError(result.error)
        return
      }
      onResent?.()
      setNotice('Enviamos un nuevo código por SMS.')
      setCooldown(initialCooldownSeconds)
    } catch {
      setError('No pudimos reenviar el código. Inténtalo de nuevo.')
    } finally {
      setSending(false)
      onSendingChange?.(false)
    }
  }

  return (
    <div className="space-y-2">
      <form onSubmit={handleResend}>
        {!sending && cooldown === 0 && <TurnstileWidget action="resend" />}
        ¿Problemas con el SMS?{' '}
        <button
          type="submit"
          disabled={verifying || sending || cooldown > 0}
          className={`${authTextLink} disabled:cursor-not-allowed disabled:opacity-60`}
        >
          {sending
            ? 'Enviando…'
            : cooldown > 0
              ? `Reintentar envío (${cooldown}s)`
              : 'Reintentar envío'}
        </button>
      </form>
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
