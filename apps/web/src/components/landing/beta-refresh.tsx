'use client'

import { useEffect, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AuthButton } from '@/components/auth/AuthForm'

export function RetryBeta() {
  const router = useRouter()
  const [pending, start] = useTransition()
  return (
    <AuthButton type="button" pending={pending} onClick={() => start(() => router.refresh())}>
      {pending ? 'Consultando…' : 'Volver a consultar'}
    </AuthButton>
  )
}

/** Vuelve a preguntar al servidor. El reloj del teléfono nunca decide el cierre. */
export function BetaRefresh({ nextMs }: { readonly nextMs: number }) {
  const router = useRouter()
  useEffect(() => {
    // Una campaña de 30 días supera el máximo de un temporizador del navegador.
    const timer = window.setTimeout(() => router.refresh(), Math.min(nextMs + 100, 2_000_000_000))
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) router.refresh()
    }
    window.addEventListener('pageshow', restore)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pageshow', restore)
    }
  }, [nextMs, router])
  return null
}
