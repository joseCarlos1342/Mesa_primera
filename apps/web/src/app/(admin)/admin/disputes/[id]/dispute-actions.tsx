'use client'

import { useState, useTransition } from 'react'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { useRouter } from 'next/navigation'
import {
  dismissDispute,
  resolveDispute,
  startDispute,
} from '@/app/actions/admin-disputes'

export function DisputeActions({
  disputeId,
  status,
  compensationStatus,
}: {
  disputeId: string
  status: string
  compensationStatus?: 'proposed' | 'approved' | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [showResolve, setShowResolve] = useState(false)
  const [showDismiss, setShowDismiss] = useState(false)
  const [notes, setNotes] = useState('')
  const [outcome, setOutcome] = useState<'no_action' | 'warning' | 'sanction'>('no_action')

  const confirmDecision = isPending || !notes.trim() ? undefined : showResolve ? handleResolve : handleDismiss

  function handleStart() {
    setError(null)
    startTransition(async () => {
      const result = await startDispute(disputeId)
      if (result.error) setError(result.error)
      else router.refresh()
    })
  }

  function handleResolve() {
    setError(null)
    startTransition(async () => {
      const result = await resolveDispute(disputeId, { outcome, notes })
      if (result.error) setError(result.error)
      else router.refresh()
    })
  }

  function handleDismiss() {
    setError(null)
    startTransition(async () => {
      const result = await dismissDispute(disputeId, notes)
      if (result.error) setError(result.error)
      else router.refresh()
    })
  }

  return (
    <section className="rounded-xl border border-adm-line bg-adm-surface p-4 lg:p-5">
      <h2 className="mb-3 text-[15px] font-semibold text-adm-fg">Acciones</h2>

      {error && (
        <div role="alert" className="mb-3 rounded-[6px] border border-adm-danger/30 bg-adm-danger/10 px-3 py-2.5 text-[13px] text-adm-fg">
          {error}
        </div>
      )}

      <div className="space-y-3">
        {/* Un único operador inicia el caso; no se solicita un UUID manual. */}
        {status === 'open' && (
          <button
            onClick={handleStart}
            disabled={isPending}
            className={buttonClasses({ variant: 'primary', size: 'sm' })}
          >
            {isPending ? 'Iniciando…' : 'Iniciar investigación'}
          </button>
        )}

        {status === 'investigating' && compensationStatus === 'proposed' && (
          <p className="text-[13px] text-adm-fg-muted">
            Esta investigación tiene una propuesta anterior y está en modo de solo lectura durante la Beta 1.
          </p>
        )}
        {status === 'investigating' && compensationStatus !== 'proposed' && !showResolve && !showDismiss && (
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setShowResolve(true)}
              className={buttonClasses({ variant: 'primary', size: 'sm' })}
            >
              Resolver
            </button>
            <button
              onClick={() => setShowDismiss(true)}
              className={buttonClasses({ variant: 'secondary', size: 'sm' })}
            >
              Descartar
            </button>
          </div>
        )}

        {(showResolve || showDismiss) && (
          <div className="space-y-2">
            {showResolve && (
              <div>
                <label htmlFor="resolution-outcome" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
                  Resultado
                </label>
                <select
                  id="resolution-outcome"
                  value={outcome}
                  onChange={(event) => setOutcome(event.target.value as typeof outcome)}
                  className={`${controlClasses} h-10 px-3`}
                >
                  <option value="no_action">Sin acción</option>
                  <option value="warning">Advertencia</option>
                  <option value="sanction">Sanción</option>
                </select>
              </div>
            )}
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder={showResolve ? 'Notas de resolución…' : 'Razón del descarte…'}
              className={`${controlClasses} min-h-24 px-3 py-2 resize-y`}
            />
            <div className="flex gap-2">
              <button
                onClick={confirmDecision}
                disabled={!confirmDecision}
                className={buttonClasses({ variant: showResolve ? 'primary' : 'secondary', size: 'sm' })}
              >
                {isPending ? 'Procesando…' : showResolve ? 'Confirmar resolución' : 'Confirmar descarte'}
              </button>
              <button
                onClick={() => { setShowResolve(false); setShowDismiss(false); setNotes('') }}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
