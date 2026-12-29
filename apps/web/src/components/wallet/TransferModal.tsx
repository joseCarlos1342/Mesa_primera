'use client'

import { Reference } from '@/components/player/Reference'

import { useEffect, useId, useRef, useState } from 'react'
import type { Room } from '@colyseus/sdk'
import { Send } from 'lucide-react'
import { getBetaTransferStatus, lookupBetaRecipient, sendBetaTransfer } from '@/app/actions/transfer'
import { AuthField, fieldToneClass } from '@/components/auth/AuthForm'
import { PlayerSheet } from '@/components/player/PlayerSheet'
import { playerButton } from '@/components/player/PlayerUI'
import { betaTransferAmount } from '@/lib/beta-credits'
import { formatChips } from '@/utils/format'

type Recipient = { id: string; username: string }
type Table = { room: Room; recipients: Recipient[]; minEntry: number }
type Props = { balance: number; used?: boolean; table?: Table; className: string }
type Request = { recipient: Recipient; amountCents: number; operationId: string }
type Result = {
  success: boolean
  operationId?: string
  display_reference?: string
  amountCents?: number
  senderBalanceAfter?: number
  retryable?: boolean
  error?: string
}

const usedMessage = 'Ya utilizaste tu único envío de Beta 1.'
const uncertain = 'No pudimos confirmar el envío. Consulta el historial de la billetera o reintenta la misma solicitud.'

// La sala resuelve la identidad a partir del asiento. El cliente no recibe el ID de la cuenta.
function sendAtTable(room: Room, request: Request, signal: AbortSignal): Promise<Result> {
  const { operationId, amountCents, recipient } = request
  return new Promise((resolve) => {
    const unsubscribe = room.onMessage<Result>('beta-transfer-result', (result) => {
      if (result?.operationId === operationId) resolve(result)
    })
    signal.addEventListener('abort', unsubscribe, { once: true })
    room.send('beta-transfer', { operationId, amountCents, recipientSessionId: recipient.id })
  })
}

export function TransferModal({ balance, used, table, className }: Props) {
  const formId = useId()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'edit' | 'review' | 'retry' | 'blocked'>('edit')
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const [request, setRequest] = useState<Request>()
  const [reference, setReference] = useState<string>()
  const [confirmedBalance, setConfirmedBalance] = useState<number>()
  const [pending, setPending] = useState(false)
  const [formError, setError] = useState('')
  const alertRef = useRef<HTMLParagraphElement>(null)
  const active = useRef<AbortController | null>(null)
  const minimum = Math.max(5_000_000, table?.minEntry ?? 0)
  const done = confirmedBalance !== undefined
  // Otra pestaña puede usar el cupo mientras se prepara la orden. En cambio,
  // si el envío propio está en curso hay que esperar su recibo.
  const consumed = open && used && !pending && !done
  const editing = step === 'edit' && !consumed
  const retry = step === 'retry'
  const blocked = step === 'blocked' || consumed
  const error = consumed ? 'Ya se realizó tu envío de Beta 1. Revisa el historial de la billetera.' : formError

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (error && !pending) alertRef.current?.focus()
  }, [error, pending])

  // Limita también la espera de la red. Solo se reintenta al pulsar de nuevo,
  // conservando el importe, el destinatario y el UUID originales.
  async function run(task: (signal: AbortSignal) => Promise<void>, sending = false) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setError('')
    const timer = setTimeout(() => controller.abort(), 12_000)
    try {
      await Promise.race([
        task(controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener('abort', reject, { once: true })),
      ])
    } catch {
      setError(sending ? uncertain : 'No pudimos comprobar los datos. Inténtalo de nuevo.')
      if (sending) setStep('retry')
      else if (table) setStep('blocked')
    } finally {
      clearTimeout(timer)
      controller.abort()
      active.current = null
      setPending(false)
    }
  }

  function start() {
    setOpen(true)
    if (retry) return
    setDestination('')
    setAmount('')
    setRequest(undefined)
    setError('')
    setStep('edit')
    if (table) void run(async (signal) => {
      const result = await getBetaTransferStatus()
      if (signal.aborted) return
      if ('error' in result || result.used) {
        setError('error' in result ? result.error : usedMessage)
        setStep('blocked')
      }
    })
  }

  function review() {
    const amountCents = Number(amount) * 100
    if (!/^\d{1,5}$/.test(amount) || !betaTransferAmount.safeParse(amountCents).success) {
      setError('Escribe entre 1.000 y 50.000 fichas, en múltiplos de 1.000 y sin puntos.')
      return
    }
    if (balance - amountCents < minimum) {
      setError(`Deben quedarte al menos ${formatChips(minimum)} fichas para jugar.`)
      return
    }
    function prepare(recipient: Recipient) {
      if (!crypto.randomUUID) {
        setError('Tu navegador no permite confirmar el envío de forma segura.')
        return
      }
      setRequest({ recipient, amountCents, operationId: crypto.randomUUID() })
      setError('')
      setStep('review')
    }

    if (table) {
      const recipient = table.recipients.find(player => player.id === destination)
      if (recipient) prepare(recipient)
      else setError('Elige un jugador de la mesa.')
      return
    }

    const alias = destination.trim()
    if (!/^[\p{L}\p{N}_]{3,20}$/u.test(alias)) {
      setError('El alias debe tener de 3 a 20 letras, números o guiones bajos.')
      return
    }
    void run(async (signal) => {
      const result = await lookupBetaRecipient(alias)
      if (signal.aborted) return
      if (result.user) prepare(result.user)
      else setError(result.error)
    })
  }

  function confirm(transfer: Request) {
    void run(async (signal) => {
      const { operationId, recipient, amountCents } = transfer
      const result: Result = table
        ? await sendAtTable(table.room, transfer, signal)
        : await sendBetaTransfer(operationId, recipient.id, amountCents)
      if (signal.aborted) return
      if (result.success === false) {
        setStep(result.retryable ? 'retry' : 'edit')
        setError(result.error || 'No se pudo realizar el envío.')
        return
      }
      const after = result.senderBalanceAfter
      if (result.success !== true || result.operationId !== operationId || result.amountCents !== amountCents
        || typeof after !== 'number' || !Number.isSafeInteger(after) || after < minimum) {
        setStep('retry')
        setError(uncertain)
        return
      }
      setReference(result.display_reference)
      setConfirmedBalance(after)
      setStep('review')
    }, true)
  }

  function close() {
    if (!active.current) setOpen(false)
  }

  const unavailable = !done && (step === 'review' || retry) && request && table && !table.recipients.some(p =>
    p.id === request.recipient.id && p.username === request.recipient.username)
  // Mantener montada la orden aunque se desconecte el último destinatario.
  if (!open && !retry && table?.recipients.length === 0) return null
  const checking = editing && pending
  const title = done ? 'Envío confirmado' : editing || blocked ? 'Enviar fichas' : 'Revisa tu envío'

  return (
    <>
      {used || done ? (
        <p className="text-base text-body-warm">{table ? 'Envío utilizado' : usedMessage}</p>
      ) : (
        <button type="button" className={className} onClick={start}>
          {retry ? 'Revisar envío pendiente' : <><Send className="size-5" aria-hidden="true" />Enviar fichas</>}
        </button>
      )}
      <PlayerSheet
        open={open} onClose={close} title={title}
        footer={done || blocked ? (
          <button type="button" className={`${playerButton.secondary} w-full`} onClick={close}>Listo</button>
        ) : editing ? (
          <button type="submit" form={formId} disabled={pending} className={`${playerButton.primary} w-full`}>
            {checking ? 'Comprobando…' : 'Revisar envío'}
          </button>
        ) : request && (
          <div className="flex flex-wrap gap-2">
            {!retry && <button type="button" disabled={pending} className={`${playerButton.secondary} grow`} onClick={() => setStep('edit')}>Editar</button>}
            {!unavailable && (
              <button type="button" disabled={pending} onClick={() => confirm(request)} className={`${playerButton.primary} grow`}>
                {pending ? 'Enviando…' : retry ? 'Reintentar envío' : 'Confirmar envío'}
              </button>
            )}
          </div>
        )}
      >
        {editing && !checking && (
          <form id={formId} className="grid gap-3 sm:grid-cols-2 [@media(max-height:480px)]:gap-y-1"
            onChange={() => setError('')} onSubmit={event => { event.preventDefault(); review() }}>
            <p className="text-lg text-body-warm sm:col-span-2 [@media(max-height:480px)]:text-base">
              Un solo envío en toda la beta, desde mesa o billetera.
              {!table && ' Ambos deben estar fuera de la mesa.'}
            </p>
            {table ? (
              <label className="block text-base font-semibold">
                Jugador de la mesa
                <select
                  value={destination} onChange={event => setDestination(event.target.value)}
                  className={`mt-2 block h-14 w-full rounded-lg border bg-surface-wood px-4 text-lg text-text-premium focus:ring-2 ${fieldToneClass('default')}`}
                >
                  <option value="">Elige un jugador</option>
                  {table.recipients.map(player => <option key={player.id} value={player.id}>{player.username}</option>)}
                </select>
              </label>
            ) : (
              <AuthField label="Alias exacto del jugador" autoComplete="off" autoCapitalize="none" spellCheck={false}
                value={destination} onChange={event => setDestination(event.target.value)} />
            )}
            <AuthField label="Cantidad de fichas" mono inputMode="numeric" autoComplete="off" placeholder="Ej. 10000"
              value={amount} onChange={event => setAmount(event.target.value)} />
            <div className="text-base text-body-warm sm:col-span-2">
              <p>De 1.000 a 50.000, en múltiplos de 1.000. Escribe sin puntos.</p>
              <p>Tienes {formatChips(balance)} fichas. Conserva {formatChips(minimum)} para jugar.</p>
            </div>
          </form>
        )}
        {!editing && !blocked && request && (
          <div role="status" className="space-y-3 break-words text-lg text-body-warm">
            <p className="text-xl font-semibold text-text-premium">
              {done ? 'Enviaste' : 'Enviarás'} {formatChips(request.amountCents)} fichas a {request.recipient.username}
            </p>
            {done ? (
              <>
                <p>Saldo al confirmar · {formatChips(confirmedBalance)} fichas</p>
                {reference && <div>Referencia · <Reference code={reference} /></div>}
              </>
            ) : (
              <p>Este es tu único envío de Beta 1. Una vez confirmado, no se puede deshacer.</p>
            )}
          </div>
        )}
        {unavailable && (
          <p role="alert">{retry
            ? 'El jugador se desconectó. Consulta el historial o espera a que vuelva al mismo asiento.'
            : 'El jugador salió de la mesa. Elige otro destinatario.'}</p>
        )}
        {error && !unavailable && (
          <p role="alert" ref={alertRef} tabIndex={-1} className="mt-3 border-l-2 border-brand-gold pl-3 text-lg font-semibold text-text-premium">
            {error}
          </p>
        )}
      </PlayerSheet>
    </>
  )
}
