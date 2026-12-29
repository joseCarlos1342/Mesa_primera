'use client'

import { Reference } from '@/components/player/Reference'
import { useState, useEffect, useRef } from 'react'
import { Search, ArrowRightLeft, Check, ArrowLeft } from 'lucide-react'
import { MIN_TRANSFER_CENTS, transferAmountError } from '@/lib/transfer-amount'
import { formatAmount } from '@/utils/format'
import type { Room } from '@colyseus/sdk'
import { AuthAlert, AuthButton, AuthField } from '@/components/auth/AuthForm'
import { forgetTransfer, rememberTransfer, TransferSheet } from '@/components/player/TransferSheet'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { Money } from '@/components/player/PlayerUI'

interface GameTransferModalProps {
  senderId: string
  isOpen: boolean
  onClose: () => void
  room: Room | null
  myChips: number
}

type Step = 'search' | 'confirm-recipient' | 'amount' | 'confirm-transfer' | 'result'

interface RecipientInfo {
  id: string
  username: string
  avatar_url: string | null
  level: number
}

export function GameTransferModal({ isOpen, onClose, room, myChips, senderId }: GameTransferModalProps) {
  const [step, setStep] = useState<Step>('search')
  const [phone, setPhone] = useState('')
  const [recipient, setRecipient] = useState<RecipientInfo | null>(null)
  const [amountInput, setAmountInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ recipientName?: string; amountCents: number; display_reference?: string; newBalance?: number } | null>(null)
  // Clave de idempotencia: se crea al llegar a «Revisar y confirmar» y se reutiliza en cada reintento.
  const operationIdRef = useRef<string | null>(null)
  const lookupId = useRef<string | null>(null)
  const sentAmount = useRef<number | null>(null)
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [retryable, setRetryable] = useState(false)

  const amountCents = Number(amountInput) * 100

  function reset() {
    setStep('search')
    setPhone('')
    setRecipient(null)
    setAmountInput('')
    setLoading(false)
    setError('')
    setResult(null)
    setRetryable(false)
    sentAmount.current = null
    operationIdRef.current = null
    clearReplyTimer()
  }

  function clearReplyTimer() {
    if (replyTimerRef.current) clearTimeout(replyTimerRef.current)
    replyTimerRef.current = null
  }

  function goToReview() {
    operationIdRef.current = crypto.randomUUID()
    setRetryable(false)
    setError('')
    setStep('confirm-transfer')
  }

  function backToAmount() {
    sentAmount.current = null
    operationIdRef.current = null
    setRetryable(false)
    setError('')
    setStep('amount')
  }

  function handleClose() {
    if (loading) return
    if (!retryable) reset()
    onClose()
  }

  // Un cambio de transporte no cancela el plazo de una orden pendiente.
  useEffect(() => () => clearReplyTimer(), [])

  // Escuchar respuestas del servidor Colyseus
  useEffect(() => {
    if (!room || !isOpen) return

    const handleResult = (data: { success: boolean; operationId?: string; recipientName?: string; amountCents?: number; display_reference?: string; newBalance?: number; error?: string; retryable?: boolean }) => {
      // Una respuesta de otra operación (p. ej. de un intento ya abandonado) no aplica aquí.
      const amount = sentAmount.current
      if (!amount || !data || data.operationId !== operationIdRef.current || typeof data.success !== 'boolean') return
      if (data.success) {
        if (data.error != null || data.amountCents !== amount ||
          (data.newBalance !== undefined && (!Number.isSafeInteger(data.newBalance) || data.newBalance < 0))) return
        forgetTransfer(senderId, data.operationId)
        sentAmount.current = null
        setRetryable(false)
        setError('')
        setResult({
          amountCents: amount, recipientName: data.recipientName, newBalance: data.newBalance,
          display_reference: typeof data.display_reference === 'string' && /^TRF-[1-9]\d*$/.test(data.display_reference)
            ? data.display_reference : undefined,
        })
        setStep('result')
      } else {
        setError(data.error || 'Error en la transferencia')
        // Una mano en curso puede aplazar la consulta del recibo anterior.
        const pending = data.retryable ?? retryable
        setRetryable(pending)
        if (!pending) forgetTransfer(senderId, data.operationId)
      }
      clearReplyTimer()
      setLoading(false)
    }

    const handleLookup = (data: { requestId?: string; success: boolean; userId?: string; name?: string; avatar_url?: string | null; error?: string }) => {
      if (!lookupId.current || data.requestId !== lookupId.current) return
      lookupId.current = null
      clearReplyTimer()
      setLoading(false)
      if (data.success && data.userId && data.name) {
        setRecipient({
          id: data.userId,
          username: data.name,
          avatar_url: data.avatar_url ?? null,
          level: 1,
        })
        setStep('confirm-recipient')
      } else {
        setError(data.error || 'Usuario no encontrado')
      }
    }

    const offTransfer = room.onMessage('transfer-result', handleResult)
    const offLookup = room.onMessage('lookup-result', handleLookup)

    return () => {
      offTransfer()
      offLookup()
    }
  }, [room, isOpen, senderId, retryable])

  function handleSearch() {
    if (loading || !phone.trim() || !room) return
    setLoading(true)
    setError('')

    lookupId.current = crypto.randomUUID()
    const lookupFailed = () => {
      clearReplyTimer()
      lookupId.current = null
      setLoading(false)
      setError('No recibimos respuesta de la mesa.')
    }
    replyTimerRef.current = setTimeout(lookupFailed, REPLY_TIMEOUT_MS)
    try {
      room.send('lookup-player', { phone: phone.trim(), requestId: lookupId.current })
    } catch {
      lookupFailed()
    }
  }

  function handleTransfer() {
    const operationId = operationIdRef.current
    if (loading || !room || !recipient || !operationId || amountCents < MIN_TRANSFER_CENTS ||
        (!retryable && amountTooHigh)) {
      setError('Saldo insuficiente')
      return
    }
    setLoading(true)
    setError('')

    // Mismo operationId en cada reintento: la base nunca cobra dos veces.
    sentAmount.current = amountCents
    const unconfirmed = () => {
      clearReplyTimer()
      setLoading(false)
      setRetryable(true)
      setError('No recibimos respuesta de la mesa. Toca «Reintentar» para consultar la misma operación.')
    }
    replyTimerRef.current = setTimeout(unconfirmed, REPLY_TIMEOUT_MS)
    rememberTransfer(senderId, operationId)
    try {
      room.send('transfer', { operationId, recipientUserId: recipient.id, amountCents })
    } catch {
      unconfirmed()
    }
  }

  function maskPhone(p: string) {
    if (p.length <= 6) return p
    return p.slice(0, 3) + '•'.repeat(p.length - 6) + p.slice(-3)
  }

  if (!isOpen) return null

  const stepNumber = STEP_NUMBER[step]
  const canGoBack = step !== 'search' && step !== 'result'
  const amountError = transferAmountError(amountCents)
  const amountTooHigh = amountCents > myChips
  const amountValid = amountCents >= MIN_TRANSFER_CENTS && !amountError && !amountTooHigh

  const goBack = () => {
    if (step === 'confirm-recipient') setStep('search')
    else if (step === 'amount') setStep('confirm-recipient')
    else if (step === 'confirm-transfer') backToAmount()
  }

  const footer =
    step === 'search' ? (
      <AuthButton onClick={handleSearch} disabled={!phone.trim()} pending={loading} icon={!loading ? <Search className="h-5 w-5" aria-hidden="true" /> : undefined}>
        {loading ? 'Buscando…' : 'Buscar jugador'}
      </AuthButton>
    ) : step === 'confirm-recipient' ? (
      <div className="grid grid-cols-2 gap-3">
        <AuthButton variant="secondary" onClick={() => { setRecipient(null); setStep('search'); }}>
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
        <AuthButton onClick={handleTransfer} pending={loading} disabled={loading} icon={!loading ? <ArrowRightLeft className="h-5 w-5" aria-hidden="true" /> : undefined}>
          {loading ? 'Enviando…' : retryable ? 'Reintentar' : 'Confirmar'}
        </AuthButton>
      </div>
    ) : (
      <AuthButton variant="secondary" onClick={handleClose}>
        Volver a la mesa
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
            onChange={(e) => { setPhone(e.target.value.replace(/\D/g, '').slice(0, 10)); setError(''); }}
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
                <p className="font-mono text-base tabular-nums text-[#d9d3bf]">{maskPhone(phone)}</p>
              </div>
            </div>
          </>
        )}

        {step === 'amount' && (
          <>
            <p className="text-lg text-[#d9d3bf]">
              Tus fichas: <Money cents={myChips} className="font-semibold" />
            </p>
            <AuthField
              label="Monto a enviar"
              type="text"
              inputMode="numeric"
              prefix="$"
              mono
              value={amountInput}
              data-autofocus
              onChange={(e) => { setAmountInput(e.target.value.replace(/\D/g, '')); setError(''); }}
              onKeyDown={(e) => e.key === 'Enter' && amountValid && goToReview()}
              placeholder="0"
              error={amountError ?? (amountTooHigh ? 'Excede tus fichas disponibles' : null)}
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
              <div className="flex items-baseline justify-between gap-4 py-3.5">
                <dt className="text-base text-[#bdb7a6]">Para</dt>
                <dd className="min-w-0 truncate text-right text-lg font-semibold text-text-premium">{recipient.username}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-3.5">
                <dt className="text-base text-[#bdb7a6]">Monto</dt>
                <dd><Money cents={amountCents} className="text-[1.5rem] font-semibold" /></dd>
              </div>
            </dl>
          </>
        )}

        {step === 'result' && result && (
          <div className="py-2 text-center" role="status">
            <span aria-hidden="true" className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full border border-[#2ecc71]/50 bg-[#0a2c20] text-[#5fd38d]">
              <Check className="h-8 w-8" />
            </span>
            <p className="font-display text-[1.625rem] font-bold text-text-premium">Transferencia exitosa</p>
            <p className="mt-2 font-mono text-[2.25rem] font-medium tabular-nums text-text-premium">${formatAmount(result.amountCents)}</p>
            <p className="mt-1 text-lg text-[#d9d3bf]">
              enviados a <strong className="font-semibold text-text-premium">{result.recipientName}</strong>
            </p>
            {result.display_reference && <Reference code={result.display_reference} />}
            {result.newBalance !== undefined && (
              <p className="mt-5 border-t border-[#8b6b2e]/35 pt-4 text-lg text-[#d9d3bf]">
                Fichas restantes: <Money cents={result.newBalance} className="font-semibold" />
              </p>
            )}
          </div>
        )}

        {error && <AuthAlert>{error}</AuthAlert>}
      </div>
    </TransferSheet>
  )
}

const REPLY_TIMEOUT_MS = 15_000

const STEP_TEXT: Record<Step, string> = {
  search: 'Buscar jugador',
  'confirm-recipient': 'Confirmar destinatario',
  amount: 'Ingresar monto',
  'confirm-transfer': 'Revisar y confirmar',
  result: 'Resultado',
}

const STEP_NUMBER: Partial<Record<Step, number>> = { search: 1, 'confirm-recipient': 2, amount: 3, 'confirm-transfer': 4 }
