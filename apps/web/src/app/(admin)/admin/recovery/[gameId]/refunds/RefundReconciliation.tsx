'use client'

import { useRef, useState, useTransition } from 'react'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { useAdminId } from '@/components/admin/shell/admin-session'
import { useRouter } from 'next/navigation'
import { reconcileRecoveryRefund } from '@/app/actions/admin-recovery'

export function RefundReconciliation({ refundId }: { refundId: string }) {
  return <ConfirmationForm key={refundId} refundId={refundId} />
}

function ConfirmationForm({ refundId }: { refundId: string }) {
  const sending = useRef(false)
  const router = useRouter()
  const adminId = useAdminId()
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const canSubmit = confirmed && reason.trim().length >= 10 && reason.trim().length <= 500

  const submit = () => {
    if (sending.current) return
    sending.current = true
    setMessage(null)
    startTransition(async () => {
      try {
        const result = await reconcileRecoveryRefund({ adminId, refundId, reason: reason.trim() })
        if ('error' in result) {
          setMessage(result.error)
          return
        }
        setMessage(result.data.alreadyReconciled ? 'El refund ya estaba conciliado.' : 'Refund conciliado correctamente.')
        router.refresh()
      } catch {
        setMessage('No fue posible conciliar el refund. Inténtalo de nuevo.')
      } finally {
        sending.current = false
      }
    })
  }

  return (
    <details className="rounded-xl border border-adm-warning/30 bg-adm-warning/10 p-3">
      <summary className="cursor-pointer text-xs font-medium text-adm-warning">Conciliar refund</summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-adm-fg-muted">La conciliación reutiliza la operación persistida y no permite modificar jugador ni monto.</p>
        <label className="block text-xs font-medium text-adm-fg-subtle" htmlFor={`refund-reason-${refundId}`}>Motivo operativo</label>
        <textarea id={`refund-reason-${refundId}`} value={reason} onChange={(event) => setReason(event.currentTarget.value)} maxLength={500} className={`${controlClasses} min-h-20 px-3 py-2`} />
        <label className="flex items-start gap-2 text-xs text-adm-fg-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} className="mt-0.5" />Confirmo que debo conciliar este refund pendiente.</label>
        <button type="button" disabled={!canSubmit || isPending} onClick={canSubmit ? submit : undefined} className={buttonClasses({ variant: 'primary' })}>{isPending ? 'Conciliando...' : 'Confirmar conciliación'}</button>
        {message && <p role="status" className="text-xs text-adm-fg-muted">{message}</p>}
      </div>
    </details>
  )
}
