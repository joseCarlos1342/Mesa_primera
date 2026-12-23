'use client'

import { useRef, useState, useTransition } from 'react'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { useAdminId } from '@/components/admin/shell/admin-session'
import { useRouter } from 'next/navigation'
import { closeRecoveryIncident } from '@/app/actions/admin-recovery'

export function CloseRecoveryIncident({ incidentId }: { incidentId: string }) {
  return <ConfirmationForm key={incidentId} incidentId={incidentId} />
}

function ConfirmationForm({ incidentId }: { incidentId: string }) {
  const sending = useRef(false)
  const router = useRouter()
  const adminId = useAdminId()
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const canClose = confirmed && reason.trim().length >= 10 && reason.trim().length <= 500

  const close = () => {
    if (sending.current) return
    sending.current = true
    setError(null)
    startTransition(async () => {
      try {
        const result = await closeRecoveryIncident({ adminId, incidentId, reason: reason.trim(), confirmed })
        if ('error' in result) {
          setError(result.error)
          return
        }
        router.refresh()
      } catch {
        setError('No fue posible cerrar el incidente. Inténtalo de nuevo.')
      } finally {
        sending.current = false
      }
    })
  }

  return (
    <details className="mt-3 rounded-lg border border-adm-warning/30 bg-adm-warning/10 p-3">
      <summary className="cursor-pointer text-xs font-medium text-adm-warning">Cerrar incidente</summary>
      <div className="mt-3 space-y-2">
        <label className="block text-xs font-medium text-adm-fg-subtle" htmlFor={`close-reason-${incidentId}`}>Motivo de cierre</label>
        <textarea id={`close-reason-${incidentId}`} value={reason} onChange={(event) => setReason(event.currentTarget.value)} maxLength={500} className={`${controlClasses} min-h-20 px-3 py-2`} />
        <label className="flex gap-2 text-xs text-adm-fg-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} />Confirmo el cierre irreversible.</label>
        <button type="button" disabled={!canClose || isPending} onClick={canClose ? close : undefined} className={buttonClasses({ variant: 'danger' })}>{isPending ? 'Cerrando...' : 'Cerrar incidente'}</button>
        {error && <p role="alert" className="text-xs text-adm-danger">{error}</p>}
      </div>
    </details>
  )
}
