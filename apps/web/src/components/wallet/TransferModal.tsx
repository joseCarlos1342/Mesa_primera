'use client'

import { Reference } from '@/components/player/Reference'
import { useState } from 'react'
import { ArrowLeft, ArrowRightLeft, Check, Search } from 'lucide-react'
import { lookupUserByPhone, transferToPlayer } from '@/app/actions/transfer'
import { MIN_TRANSFER_CENTS, transferAmountError } from '@/lib/transfer-amount'
import { formatAmount } from '@/utils/format'
import { AuthAlert, AuthButton, AuthField } from '@/components/auth/AuthForm'
import { forgetTransfer, rememberTransfer, TransferSheet, withTimeout } from '@/components/player/TransferSheet'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { Money } from '@/components/player/PlayerUI'

interface TransferModalProps {
  isOpen: boolean
  onClose: () => void
  currentBalance: number
  senderId: string
}

type Step = 'search' | 'confirm-recipient' | 'amount' | 'confirm-transfer' | 'result'

interface RecipientInfo {
  id: string
  username: string
  avatar_url: string | null
  level: number
}

const STEP_TEXT: Record<Step, string> = {
  search: 'Buscar destinatario',
  'confirm-recipient': 'Confirmar destinatario',
  amount: 'Ingresar monto',
  'confirm-transfer': 'Revisar y confirmar',
  result: 'Resultado',
}

const STEP_NUMBER: Partial<Record<Step, number>> = { search: 1, 'confirm-recipient': 2, amount: 3, 'confirm-transfer': 4 }

export function TransferModal({ isOpen, onClose, currentBalance, senderId }: TransferModalProps) {
  const [step, setStep] = useState<Step>('search')
  const [phone, setPhone] = useState('')
  const [recipient, setRecipient] = useState<RecipientInfo | null>(null)
  const [amountInput, setAmountInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ success: boolean; operationId?: string; display_reference?: string; newBalance?: number } | null>(null)
  // Clave de idempotencia: se crea al llegar a «Revisar y confirmar» y se reutiliza en cada reintento.
  const [operationId, setOperationId] = useState<string | null>(null)
  const [retryable, setRetryable] = useState(false)

  const amountCents = Number(amountInput) * 100
  const amountError = transferAmountError(amountCents)
  const amountTooHigh = amountCents > currentBalance
  const amountValid = amountCents >= MIN_TRANSFER_CENTS && !amountError && !amountTooHigh

  function reset() {
    setStep('search')
    setPhone('')
    setRecipient(null)
    setAmountInput('')
    setLoading(false)
    setError('')
    setResult(null)
    setOperationId(null)
    setRetryable(false)
  }

  function goToReview() {
    setOperationId(crypto.randomUUID())
    setRetryable(false)
    setError('')
    setStep('confirm-transfer')
  }

  function backToAmount() {
    setOperationId(null)
    setRetryable(false)
    setError('')
    setStep('amount')
  }

  function handleClose() {
    if (loading) return
    if (!retryable) reset()
    onClose()
  }

  function goBack() {
    if (step === 'confirm-recipient') setStep('search')
    else if (step === 'amount') setStep('confirm-recipient')
    else if (step === 'confirm-transfer') backToAmount()
  }

  async function handleSearch() {
    if (loading || !phone.trim()) return
    setLoading(true)
    setError('')

    try {
      const res = await withTimeout(lookupUserByPhone(phone.trim()))
      if (res.error) setError(res.error)
      else if (res.user) {
        setRecipient(res.user)
        setStep('confirm-recipient')
      }
    } catch {
      setError('Error al buscar usuario')
    } finally {
      setLoading(false)
    }
  }

  async function handleTransfer() {
    if (loading || !recipient || !operationId || amountCents < MIN_TRANSFER_CENTS ||
        (!retryable && amountTooHigh)) {
      setError('Saldo insuficiente')
      return
    }
    setLoading(true)
    setError('')

    let res: Awaited<ReturnType<typeof transferToPlayer>>
    rememberTransfer(senderId, operationId)
    try {
      res = await withTimeout(transferToPlayer(operationId, recipient.id, amountCents, senderId))
    } catch {
      res = { error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true }
    }

    if (res.error) {
      setError(res.error)
      // Si el intento se detuvo antes de consultar el recibo, la orden anterior sigue pendiente.
      const pending = res.retryable ?? retryable
      setRetryable(pending)
      if (!pending) forgetTransfer(senderId, operationId)
      setLoading(false)
      return
    }
    if (!('success' in res) || res.success !== true || res.operationId !== operationId || res.amountCents !== amountCents ||
        !Number.isSafeInteger(res.senderBalanceAfter) || res.senderBalanceAfter < 0) {
      setError('No pudimos confirmar la transferencia. Inténtalo de nuevo.')
      setRetryable(true)
      setLoading(false)
      return
    }

    forgetTransfer(senderId, operationId)
    setRetryable(false)
    setResult({ success: true, operationId: res.operationId, display_reference: res.display_reference, newBalance: res.senderBalanceAfter })
    setStep('result')
    setLoading(false)
  }

  function maskPhone(p: string) {
    if (p.length <= 6) return p
    return p.slice(0, 3) + '•'.repeat(p.length - 6) + p.slice(-3)
  }

  if (!isOpen) return null

  const stepNumber = STEP_NUMBER[step]
  const canGoBack = step !== 'search' && step !== 'result'

  const footer =
    step === 'search' ? (
      <AuthButton onClick={handleSearch} disabled={!phone.trim()} pending={loading} icon={<Search className="h-5 w-5" aria-hidden="true" />}>
        {loading ? 'Buscando…' : 'Buscar jugador'}
      </AuthButton>
    ) : step === 'confirm-recipient' ? (
      <div className="grid grid-cols-2 gap-3">
        <AuthButton
          variant="secondary"
          onClick={() => {
            setRecipient(null)
            setStep('search')
          }}
        >
          Buscar otro
        </AuthButton>
        <AuthButton onClick={() => setStep('amount')} icon={<Check className="h-5 w-5" aria-hidden="true" />}>
          Confirmar
        </AuthButton>
      </div>
    ) : step === 'amount' ? (
      <AuthButton onClick={goToReview} disabled={!amountValid}>
        Continuar
      </AuthButton>
    ) : step === 'confirm-transfer' ? (
      <div className="grid grid-cols-2 gap-3">
        <AuthButton variant="secondary" onClick={backToAmount} disabled={loading || retryable}>
          Cancelar
        </AuthButton>
        <AuthButton onClick={handleTransfer} pending={loading} disabled={loading} icon={<ArrowRightLeft className="h-5 w-5" aria-hidden="true" />}>
          {loading ? 'Enviando…' : retryable ? 'Reintentar' : 'Confirmar'}
        </AuthButton>
      </div>
    ) : (
      <AuthButton variant="secondary" onClick={handleClose}>
        Cerrar
      </AuthButton>
    )

  return (
    <TransferSheet
      senderId={senderId}
      checkPrevious={step === 'search'}
      open={isOpen}
      onClose={handleClose}
      title="Transferir saldo"
      description={stepNumber ? `Paso ${stepNumber} de 4 · ${STEP_TEXT[step]}` : STEP_TEXT[step]}
      closeLabel="Cerrar transferencia"
      footer={footer}
      headerStart={
        canGoBack ? (
          <button
            type="button"
            disabled={loading || retryable}
            onClick={goBack}
            aria-label="Volver al paso anterior"
            className="-ml-2 inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg text-[#d9d3bf] transition-colors hover:bg-[#35180f] hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
          >
            <ArrowLeft className="h-6 w-6" aria-hidden="true" />
          </button>
        ) : undefined
      }
    >
      <div className="space-y-5 pt-1">
        {step === 'search' && (
          <AuthField
            label="Celular del jugador"
            hint="10 dígitos, sin +57."
            type="tel"
            inputMode="numeric"
            autoComplete="off"
            prefix="+57"
            mono
            maxLength={10}
            disabled={loading}
            value={phone}
            data-autofocus
            onChange={(e) => {
              setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
              setError('')
            }}
            onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            placeholder="3001234567"
          />
        )}

        {step === 'confirm-recipient' && recipient && (
          <>
            <p className="text-lg leading-relaxed text-[#d9d3bf]">Verifica que sea el jugador correcto antes de seguir.</p>
            <div className="flex items-center gap-4 border-y border-[#8b6b2e]/35 py-4">
              <PlayerAvatar avatar={recipient.avatar_url} name={recipient.username} size={64} />
              <div className="min-w-0">
                <p className="truncate font-display text-[1.5rem] font-bold leading-tight text-text-premium">{recipient.username}</p>
                <p className="text-base text-[#bdb7a6]">Nivel {recipient.level}</p>
                <p className="font-mono text-base tabular-nums text-[#d9d3bf]">{maskPhone(phone)}</p>
              </div>
            </div>
          </>
        )}

        {step === 'amount' && (
          <>
            <p className="text-lg text-[#d9d3bf]">
              Tu saldo: <Money cents={currentBalance} className="font-semibold" />
            </p>
            <AuthField
              label="Monto a enviar"
              type="text"
              inputMode="numeric"
              prefix="$"
              mono
              value={amountInput}
              data-autofocus
              onChange={(e) => {
                setAmountInput(e.target.value.replace(/\D/g, ''))
                setError('')
              }}
              onKeyDown={(e) => e.key === 'Enter' && amountValid && goToReview()}
              placeholder="0"
              error={amountError ?? (amountTooHigh ? 'Excede tu saldo disponible' : null)}
              hint="De $1.000 a $500.000, en múltiplos de $1.000. Escribe sin puntos."
            />
          </>
        )}

        {step === 'confirm-transfer' && recipient && (
          <>
            <p role="status" className="text-lg leading-relaxed text-[#d9d3bf]">
              {loading ? 'Esperando confirmación del envío…' : retryable
                ? 'Tu envío sigue sin confirmar. Al reintentar usaremos la misma referencia para evitar un cobro doble.'
                : 'Revisa los datos. Una transferencia enviada no se puede deshacer.'}
            </p>
            <dl className="divide-y divide-[#8b6b2e]/30 border-y border-[#8b6b2e]/30">
              <SummaryRow label="Para">{recipient.username}</SummaryRow>
              <SummaryRow label="Celular">
                <span className="font-mono tabular-nums">{maskPhone(phone)}</span>
              </SummaryRow>
              <SummaryRow label="Monto">
                <Money cents={amountCents} className="text-[1.5rem] font-semibold" />
              </SummaryRow>
            </dl>
          </>
        )}

        {step === 'result' && result?.success && (
          <div className="py-2 text-center" role="status">
            <span className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full border border-[#2ecc71]/50 bg-[#0a2c20] text-[#5fd38d]">
              <Check className="h-8 w-8" aria-hidden="true" />
            </span>
            <p className="font-display text-[1.625rem] font-bold text-text-premium">Transferencia exitosa</p>
            <p className="mt-2 font-mono text-[2.25rem] font-medium tabular-nums text-text-premium">${formatAmount(amountCents)}</p>
            <p className="mt-1 text-lg text-[#d9d3bf]">
              enviados a <strong className="font-semibold text-text-premium">{recipient?.username}</strong>
            </p>
            {result.display_reference && <Reference code={result.display_reference} />}
            {result.newBalance !== undefined && (
              <p className="mt-5 border-t border-[#8b6b2e]/35 pt-4 text-lg text-[#d9d3bf]">
                Tu nuevo saldo: <Money cents={result.newBalance} className="font-semibold" />
              </p>
            )}
          </div>
        )}

        {error && <AuthAlert>{error}</AuthAlert>}
      </div>
    </TransferSheet>
  )
}

function SummaryRow({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3.5">
      <dt className="text-base text-[#bdb7a6]">{label}</dt>
      <dd className="min-w-0 truncate text-right text-lg font-semibold text-text-premium">{children}</dd>
    </div>
  )
}
