'use client'

import { Reference } from '@/components/player/Reference'

import { useEffect, useState } from 'react'
import { Bookmark, Flag, Mic, Square } from 'lucide-react'
import { createSupportIssue } from '@/app/actions/support'
import { useBetaRecorder } from '@/hooks/use-beta-recorder'
import { reportKinds, reportLimit, reportUnconfirmed } from '@/lib/beta-report'
import { VoicePreview } from '../beta-voice-player'
import { PlayerSheet } from './PlayerSheet'
import { playerButton, TextareaField } from './PlayerUI'

type Origin = 'Inicio' | 'Lobby' | 'Mesa'

function clock(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':')
}

type ReportProps = { readonly origin: Origin, readonly playerId?: string, readonly compact?: boolean }

export function BugReport(props: ReportProps) {
  return <PlayerReport key={props.playerId} {...props} />
}

function PlayerReport({ origin, playerId, compact = false }: ReportProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [kind, setKind] = useState<string>(reportKinds[0])
  const [sending, setSending] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [reference, setReference] = useState<string>()
  const [marked, setMarked] = useState(false)
  const [attempt, setAttempt] = useState<{ audio: Blob, id: string } | null>(null)
  const inGame = origin === 'Mesa'
  const recorder = useBetaRecorder(open && !inGame)
  const { audio, status } = recorder
  const active = status === 'recording' || status === 'requesting'
  const source = marked ? 'Mesa' : origin
  const prefix = `[Bug beta · ${source}] ${kind === reportKinds[0] ? '' : kind + ' · '}`
  const maxLength = 2000 - prefix.length
  const canSend = !sending && !active && (audio || (draft.trim() && draft.length <= maxLength))
  const marker = playerId && `mesa:beta:report:${playerId}`

  useEffect(() => {
    if (!marker) return
    try {
      setMarked(sessionStorage.getItem(marker) === '1')
    } catch {
      // El formulario de texto sigue disponible aunque el navegador bloquee el almacenamiento.
    }
  }, [marker])

  function mark(key: string, pending: boolean) {
    try {
      if (pending) sessionStorage.setItem(key, '1')
      else sessionStorage.removeItem(key)
      setMarked(pending)
      setErrorMessage('')
      if (pending) setOpen(false)
    } catch {
      setErrorMessage('No se pudo guardar el recordatorio en este navegador.')
    }
  }

  async function sendVoice(recording: Blob) {
    const operationId = attempt?.audio === recording ? attempt.id : crypto.randomUUID()
    setAttempt({ audio: recording, id: operationId })
    const { submitBetaVoice } = await import('@/app/actions/beta-voice')
    return submitBetaVoice({ operationId, origin: source, kind, audio: recording })
  }

  async function send() {
    setSending(true)
    setErrorMessage('')
    try {
      const result = audio
        ? await sendVoice(audio)
        : await createSupportIssue({ category: 'beta_bug', message: prefix + draft.trim() })
      if ('error' in result || !result.data.ticket_id) {
        setErrorMessage('error' in result && result.error === reportLimit ? reportLimit : reportUnconfirmed)
        return
      }
      setReference(result.data.display_reference ?? result.data.ticket_id)
      if (marked && marker) mark(marker, false)
      setAttempt(null)
      recorder.discard()
      setDraft('')
      setKind(reportKinds[0])
    } catch {
      setErrorMessage(reportUnconfirmed)
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={`pointer-events-auto min-h-11 rounded-lg border border-brand-gold-dark bg-surface-wood font-semibold leading-tight text-text-premium hover:border-brand-gold hover:text-brand-gold-light focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
          compact ? 'grid size-11 place-items-center' : inGame ? 'w-24 text-sm' : 'max-w-36 px-3 py-1.5 text-base'
        }`}
      >
        {compact && <Flag className={marked ? 'fill-brand-gold text-brand-gold' : ''} aria-hidden="true" />}
        <span className={compact ? 'sr-only' : undefined}>Contar un problema</span>
        {marked && <span className={compact ? 'sr-only' : 'block text-sm text-brand-gold-light'}>Reporte pendiente</span>}
      </button>
      <PlayerSheet
        open={open}
        onClose={() => { setOpen(false); setReference(undefined) }}
        title="Contar un problema"
        description={inGame ? 'Mesa · La partida continúa mientras escribes.' : marked ? 'Reporte pendiente de la mesa' : origin}
        footer={!reference && (active ? (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <p role="timer" className="text-lg tabular-nums text-brand-gold-light">
              {status === 'requesting' ? 'Esperando permiso…' : `Grabando · ${clock(recorder.seconds)} / 02:00`}
            </p>
            <button type="button" className={`${playerButton.primary} w-full`} onClick={recorder.stop}>
              <Square aria-hidden="true" className="size-4 fill-current" />
              {status === 'requesting' ? 'Cancelar' : 'Detener'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={`${playerButton.primary} w-full disabled:opacity-60`}
            disabled={!canSend}
            onClick={canSend ? send : undefined}
          >
            {sending ? 'Enviando…' : audio ? 'Enviar audio' : 'Enviar'}
          </button>
        ))}
      >
        {reference ? (
          <p role="status" className="break-words text-lg">Reporte enviado. Referencia: <Reference code={reference} /></p>
        ) : (
          <div className="space-y-4">
            {inGame && marker && !marked && (
              <button type="button" className={`${playerButton.secondary} w-full`} disabled={sending} onClick={() => mark(marker, true)}>
                <Bookmark className="size-5 shrink-0" aria-hidden="true" />Marcar para contar después
              </button>
            )}
            {marked && marker && !active && !audio && (
              <button type="button" className={`${playerButton.secondary} w-full`} disabled={sending} onClick={() => mark(marker, false)}>
                Quitar recordatorio
              </button>
            )}
            <select
              aria-label="Motivo del reporte"
              className="min-h-12 w-full rounded-lg border border-border-brass bg-surface-wood px-2 text-base text-text-premium"
              value={kind}
              disabled={sending || active || attempt?.audio === audio}
              onChange={event => setKind(event.target.value)}
            >
              {reportKinds.map(label => <option key={label}>{label}</option>)}
            </select>
            {!audio && <p className="text-lg font-semibold">¿Qué intentabas hacer y qué pasó?</p>}
            <p className="text-base leading-snug text-text-body-warm">
              {inGame ? 'Graba al salir de la mesa. ' : 'Solo tú y soporte pueden escuchar la nota durante 30 días. '}
              Evita compartir cartas, claves y datos privados.
            </p>
            {!inGame && !active && (
              <div className="space-y-3">
                {audio && <VoicePreview audio={audio} label="Escuchar mi grabación" />}
                <button type="button" className={`${playerButton.secondary} w-full`} disabled={sending}
                  onClick={() => { setErrorMessage(''); recorder.start() }}>
                  <Mic aria-hidden="true" className="size-5 shrink-0 text-brand-gold-light" />
                  {audio ? 'Volver a grabar' : 'Grabar audio'}
                  {!audio && <span aria-hidden="true" className="text-base text-text-muted-warm">2 min</span>}
                </button>
                {audio && (
                  <button type="button" className="min-h-11 w-full text-lg underline" disabled={sending}
                    onClick={() => { setAttempt(null); recorder.discard(); setErrorMessage('') }}>
                    Descartar
                  </button>
                )}
              </div>
            )}
            {(errorMessage || recorder.error) && <p role="alert" className="text-brand-gold-light">{errorMessage || recorder.error}</p>}
            {!active && !audio && (
              <TextareaField
                label="Escribir"
                hint="El reporte se asocia a tu cuenta."
                maxLength={maxLength}
                error={draft.length > maxLength ? `Acorta el mensaje a ${maxLength} caracteres.` : undefined}
                value={draft}
                readOnly={sending}
                onChange={event => setDraft(event.target.value)}
              />
            )}
          </div>
        )}
      </PlayerSheet>
    </>
  )
}
