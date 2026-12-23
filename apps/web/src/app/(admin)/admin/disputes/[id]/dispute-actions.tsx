'use client'

import { useState, useTransition } from 'react'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { useRouter } from 'next/navigation'
import {
  approveDisputeCompensation,
  cancelDisputeCompensation,
  dismissDispute,
  proposeDisputeCompensation,
  resolveDispute,
  startDispute,
} from '@/app/actions/admin-disputes'

export function DisputeActions({
  disputeId,
  status,
  compensationStatus,
  subjectUserIds = [],
  compensationUserId,
  compensationAmountCents,
  compensationReason: savedCompensationReason,
}: {
  disputeId: string
  status: string
  compensationStatus?: 'proposed' | 'approved' | null
  subjectUserIds?: string[]
  compensationUserId?: string | null
  compensationAmountCents?: number | null
  compensationReason?: string | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [showResolve, setShowResolve] = useState(false)
  const [showDismiss, setShowDismiss] = useState(false)
  const [showCompensation, setShowCompensation] = useState(false)
  const [showApproval, setShowApproval] = useState(false)
  const [showCancellation, setShowCancellation] = useState(false)
  const [notes, setNotes] = useState('')
  const [outcome, setOutcome] = useState<'no_action' | 'warning' | 'sanction'>('no_action')
  const [beneficiaryUserId, setBeneficiaryUserId] = useState('')
  const [amountCop, setAmountCop] = useState('')
  const [compensationReason, setCompensationReason] = useState('')
  const [cancellationReason, setCancellationReason] = useState('')

  const confirmDecision = isPending || !notes.trim() ? undefined : showResolve ? handleResolve : handleDismiss
  const confirmCancellation = isPending || cancellationReason.trim().length < 10 ? undefined : handleCancelCompensation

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

  function handleProposeCompensation() {
    const parsedAmount = Number(amountCop)
    if (!beneficiaryUserId.trim() || !Number.isInteger(parsedAmount) || parsedAmount <= 0 || parsedAmount % 1000 !== 0 || compensationReason.trim().length < 10) return
    setError(null)
    startTransition(async () => {
      const result = await proposeDisputeCompensation(disputeId, {
        userId: beneficiaryUserId.trim(),
        amountCents: parsedAmount * 100,
        reason: compensationReason.trim(),
      })
      if (result.error) setError(result.error)
      else router.refresh()
    })
  }

  function handleApproveCompensation() {
    setError(null)
    startTransition(async () => {
      const result = await approveDisputeCompensation(disputeId)
      if (result.error) setError(result.error)
      else router.refresh()
    })
  }

  function handleCancelCompensation() {
    setError(null)
    startTransition(async () => {
      const result = await cancelDisputeCompensation(disputeId, cancellationReason.trim())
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

        {/* Resolve / Dismiss */}
        {status === 'investigating' && compensationStatus !== 'proposed' && !showResolve && !showDismiss && !showCompensation && (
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
            {subjectUserIds.length > 0 && (
              <button
                onClick={() => setShowCompensation(true)}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                Proponer compensación
              </button>
            )}
          </div>
        )}

        {status === 'investigating' && compensationStatus === 'proposed' && !showApproval && (
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setShowApproval(true)}
              className={buttonClasses({ variant: 'primary', size: 'sm' })}
            >
              Aprobar y acreditar
            </button>
            <button onClick={() => setShowCancellation(true)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
              Cancelar propuesta
            </button>
          </div>
        )}

        {showCancellation && (
          <div className="space-y-3 rounded-[6px] border border-adm-danger/30 bg-adm-danger/5 p-3">
            <label htmlFor="compensation-cancellation" className="mb-1.5 block text-[13px] font-medium text-adm-fg">Motivo de cancelación</label>
            <textarea id="compensation-cancellation" value={cancellationReason} onChange={(event) => setCancellationReason(event.target.value)} rows={3} className={`${controlClasses} h-10 px-3`} />
            <div className="flex gap-2">
              <button onClick={confirmCancellation} disabled={!confirmCancellation} className={buttonClasses({ variant: 'danger', size: 'sm' })}>Confirmar cancelación</button>
              <button onClick={() => setShowCancellation(false)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>Volver</button>
            </div>
          </div>
        )}

        {showApproval && (
          <div className="space-y-3 rounded-[6px] border border-adm-warning/30 bg-adm-warning/5 p-3">
            <p className="text-sm text-adm-fg-muted">
              Esta operación crea un movimiento inmutable en el ledger y no puede repetirse para este expediente.
            </p>
            <dl className="space-y-1 rounded-[6px] border border-adm-line bg-adm-surface p-3 text-[13px]">
              <div><dt className="text-adm-fg-subtle">Beneficiario</dt><dd className="font-mono text-adm-fg">{compensationUserId || '—'}</dd></div>
              <div><dt className="text-adm-fg-subtle">Monto</dt><dd className="font-semibold text-adm-fg">{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format((compensationAmountCents ?? 0) / 100)}</dd></div>
              <div><dt className="text-adm-fg-subtle">Motivo</dt><dd className="text-adm-fg-muted">{savedCompensationReason || '—'}</dd></div>
            </dl>
            <div className="flex gap-2">
              <button onClick={handleApproveCompensation} disabled={isPending} className={buttonClasses({ variant: 'primary', size: 'sm' })}>
                {isPending ? 'Acreditando…' : 'Confirmar acreditación'}
              </button>
              <button onClick={() => setShowApproval(false)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>Cancelar</button>
            </div>
          </div>
        )}

        {showCompensation && (
          <div className="space-y-3 rounded-[6px] border border-adm-warning/30 bg-adm-warning/5 p-3">
            <div>
              <label htmlFor="compensation-user" className="mb-1.5 block text-[13px] font-medium text-adm-fg">Jugador beneficiario</label>
              <select id="compensation-user" value={beneficiaryUserId} onChange={(event) => setBeneficiaryUserId(event.target.value)} className={`${controlClasses} h-10 px-3`}>
                <option value="">Selecciona un jugador vinculado</option>
                {subjectUserIds.map((userId) => <option key={userId} value={userId}>{userId}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="compensation-amount" className="mb-1.5 block text-[13px] font-medium text-adm-fg">Monto en COP</label>
              <input id="compensation-amount" type="number" min="1000" step="1000" value={amountCop} onChange={(event) => setAmountCop(event.target.value)} className={`${controlClasses} h-10 px-3`} />
            </div>
            <div>
              <label htmlFor="compensation-reason" className="mb-1.5 block text-[13px] font-medium text-adm-fg">Motivo de compensación</label>
              <textarea id="compensation-reason" value={compensationReason} onChange={(event) => setCompensationReason(event.target.value)} rows={3} className={`${controlClasses} h-10 px-3`} />
            </div>
            <div className="flex gap-2">
              <button onClick={handleProposeCompensation} disabled={isPending} className={buttonClasses({ variant: 'primary', size: 'sm' })}>Guardar propuesta</button>
              <button onClick={() => setShowCompensation(false)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>Cancelar</button>
            </div>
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
