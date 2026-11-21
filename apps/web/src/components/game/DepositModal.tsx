'use client'

import { DepositForm } from './DepositForm'
import { PlayerSheet } from '@/components/player/PlayerSheet'

interface DepositModalProps {
  isOpen: boolean
  onClose: () => void
  /** Se llama solo cuando la solicitud de recarga quedó registrada. */
  onSubmitted?: () => void
}

/** Cargar saldo sin salir del lobby ni de la mesa: misma hoja y formulario que la Billetera. */
export function DepositModal({ isOpen, onClose, onSubmitted }: DepositModalProps) {
  return (
    <PlayerSheet
      open={isOpen}
      onClose={onClose}
      title="Cargar saldo"
      description="Paga por Nequi y sube la captura del comprobante."
      closeLabel="Cerrar"
    >
      <div className="pt-2">
        <DepositForm onSuccess={() => { onSubmitted?.(); onClose() }} />
      </div>
    </PlayerSheet>
  )
}
