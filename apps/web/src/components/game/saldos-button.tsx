'use client'

import { useRef, useState } from 'react'
import type { Room } from '@colyseus/sdk'
import { ConfirmDialog } from '@/components/player/ConfirmDialog'

// El importe que se confirma debe coincidir con el débito, incluso si incluye centavos.
const price = new Intl.NumberFormat('es-CO', {
  style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2,
})

interface SaldosProps {
  room: Room
  decision: string
  amount: number
  lateralDecision?: string
  clear: () => void
}

/** Board renueva la clave al cambiar el turno o el importe confirmado. */
export function SaldosButton({ room, amount, decision, lateralDecision, clear }: SaldosProps) {
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const sent = useRef(false)
  function confirm() {
    setConfirming(false)
    const state = room.state
    if (sent.current || !decision || decision !== state.saldosDecision || state.adminPaused ||
        room.sessionId !== state.turnPlayerId || (lateralDecision && state.lateralDecision !== lateralDecision)) return
    sent.current = true
    setPending(true)
    room.send('action', { action: 'saldos', decision, amount, ...(lateralDecision && { lateralDecision }) })
    clear()
  }
  return <>
    <button type="button" disabled={!decision || pending}
      className="min-h-11 rounded-lg border border-brand-gold bg-surface-wood px-3 text-sm font-bold text-brand-gold-light focus-visible:outline-2 disabled:opacity-50"
      onClick={() => setConfirming(true)}>Saldos</button>
    <ConfirmDialog open={confirming} title="¿Quieres ir con todo?"
      description={`Apostarás ${price.format(amount / 100)} de tu saldo disponible.`}
      confirmLabel="Sí, ir con todo" tone="danger" onCancel={() => setConfirming(false)} onConfirm={confirm} />
  </>
}
