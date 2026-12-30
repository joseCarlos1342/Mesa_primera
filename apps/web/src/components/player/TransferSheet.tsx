'use client'

import { useState } from 'react'
import { getTransferReceipt } from '@/app/actions/transfer'
import { AuthButton } from '@/components/auth/AuthForm'
import { PlayerSheet, type PlayerSheetProps } from './PlayerSheet'
import { Money } from './PlayerUI'

export async function withTimeout<T>(request: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Sin respuesta')), 15_000)
  })
  return Promise.race([request, deadline]).finally(() => clearTimeout(timer))
}

// En esta pestaña solo se guarda la referencia. Nunca reconstruir una orden desde el almacenamiento.
function pendingKey(senderId: string) {
  return 'mesa:transferencia:' + senderId
}

export function rememberTransfer(senderId: string, operationId: string) {
  try {
    sessionStorage.setItem(pendingKey(senderId), operationId)
  } catch {
    // Sin almacenamiento, el diálogo conserva el reintento en memoria.
  }
}

function readTransfer(senderId: string) {
  try {
    return sessionStorage.getItem(pendingKey(senderId))
  } catch {
    return null
  }
}

export function forgetTransfer(senderId: string, operationId: string) {
  try {
    if (readTransfer(senderId) === operationId) sessionStorage.removeItem(pendingKey(senderId))
  } catch {
    // Una referencia que no se pudo borrar solo permite volver a consultar el recibo.
  }
}

// Se monta al abrir el diálogo. Una confirmación en curso mantiene su propio flujo de reintento.
export function TransferSheet({ senderId, checkPrevious, ...props }: PlayerSheetProps & {
  senderId: string
  checkPrevious: boolean
}) {
  const [previous] = useState(() => checkPrevious ? readTransfer(senderId) : null)
  const [amount, setAmount] = useState<number | null>()
  const [loading, setLoading] = useState(false)
  if (!previous) return <PlayerSheet {...props} />

  const acknowledge = () => {
    forgetTransfer(senderId, previous)
    props.onClose()
  }
  const check = async () => {
    setLoading(true)
    try {
      setAmount(await withTimeout(getTransferReceipt(senderId, previous)))
    } catch {
      setAmount(null)
    } finally {
      setLoading(false)
    }
  }

  return (
    <PlayerSheet
      open={props.open}
      title={amount ? 'Envío confirmado' : 'Revisa tu envío anterior'}
      onClose={amount ? acknowledge : props.onClose}
      closeLabel={props.closeLabel}
      footer={amount ? (
        <AuthButton onClick={acknowledge}>Entendido</AuthButton>
      ) : (
        <div className="grid gap-3">
          <AuthButton onClick={check} pending={loading}>{loading ? 'Consultando…' : 'Consultar recibo'}</AuthButton>
          {amount === null && (
            <AuthButton variant="secondary" disabled={loading} onClick={acknowledge}>Ya revisé mis movimientos</AuthButton>
          )}
        </div>
      )}
    >
      <p role="status" className="pt-2 text-lg leading-relaxed text-text-premium">
        {amount ? <>Ya se enviaron <Money cents={amount} />. No necesitas repetir la transferencia.</>
          : amount === null ? 'No pudimos confirmar el envío. Revisa los movimientos de tu billetera antes de volver a enviar dinero.'
            : 'Quedó un envío sin confirmar. Consultar el recibo no vuelve a enviar dinero.'}
      </p>
    </PlayerSheet>
  )
}
