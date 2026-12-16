'use client'

import { Reference } from '@/components/player/Reference'

import Link from 'next/link'
import { useRef, useState } from 'react'
import { CheckCircle2, Gift } from 'lucide-react'
import { claimBetaRecharge } from '@/app/actions/wallet'
import { BalancePanel } from '@/components/player/BalancePanel'
import { playerButton, playerTextLink } from '@/components/player/PlayerUI'
import { BETA_CREDIT_CENTS } from '@/lib/beta-credits'
import { formatChips } from '@/utils/format'

type Receipt = { id: string; display_reference?: string; balanceAfter: number }

export function RechargePanel({ currentBalance, previous }: {
  currentBalance: number
  previous?: Receipt
}) {
  const [confirmed, setConfirmed] = useState<Receipt>()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const operation = useRef<string | null>(null)
  const receipt = confirmed ?? previous

  async function confirm() {
    if (inFlight.current || receipt) return
    inFlight.current = true
    setPending(true)
    setError(undefined)
    try {
      operation.current ??= crypto.randomUUID()
      const result = await claimBetaRecharge(operation.current)
      if (result.receipt) setConfirmed(result.receipt)
      else setError(result.error)
    } catch {
      setError('No pudimos confirmar la recarga. Consulta el historial o vuelve a intentarlo.')
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return (
    <>
      {receipt ? (
        <div role="status">
          <BalancePanel
            label={confirmed ? 'Recarga confirmada' : 'Recibo de recarga'}
            cents={BETA_CREDIT_CENTS}
            note="Fichas demo acreditadas"
          >
            <p className="flex items-start gap-2 text-lg text-text-premium">
              <CheckCircle2 className="mt-1 h-6 w-6 shrink-0 text-brand-gold" aria-hidden="true" />
              Ya utilizaste tu única recarga de Beta 1.
            </p>
          </BalancePanel>
          <dl className="my-6 space-y-3 text-lg text-text-premium">
            <dt>Saldo al confirmar la recarga</dt>
            <dd className="font-mono">{formatChips(receipt.balanceAfter)} fichas</dd>
            <dt>Referencia</dt>
            <dd className="break-all font-mono text-base"><Reference code={receipt.display_reference ?? receipt.id} /></dd>
          </dl>
          <Link href="/wallet" className={`${playerButton.primary} w-full`}>Volver a la billetera</Link>
        </div>
      ) : (
        <BalancePanel
          label="Fichas demo que recibirás"
          cents={BETA_CREDIT_CENTS}
          note={`Saldo actual de ${formatChips(currentBalance)} fichas`}
        >
          <p className="text-lg leading-relaxed text-text-premium">
            Puedes recargar una sola vez en toda la beta. Sal de la mesa antes de confirmar.
            El sistema abonará las fichas automáticamente.
          </p>
          {error && <p role="alert" className="mt-4 text-lg font-semibold text-text-premium">{error}</p>}
          <button
            type="button" disabled={pending} aria-busy={pending} onClick={confirm}
            className={`${playerButton.primary} mt-6 w-full disabled:cursor-wait`}
          >
            <Gift aria-hidden="true" className="h-5 w-5" />
            {pending ? 'Confirmando…' : 'Confirmar recarga'}
          </button>
          <Link href="/wallet" className={`${playerButton.secondary} mt-3 w-full`}>Guardar para después</Link>
        </BalancePanel>
      )}
      <Link href="/wallet/history" className={`${playerTextLink} mt-4`}>Ver historial de fichas</Link>
    </>
  )
}
