'use client'

import { useState } from 'react'
import { createSupportIssue } from '@/app/actions/support'
import { PlayerSheet } from './PlayerSheet'
import { playerButton, TextareaField } from './PlayerUI'

type Origin = 'Inicio' | 'Lobby' | 'Mesa'

export function BugReport({ origin }: { readonly origin: Origin }) {
  const prefix = `[Bug beta · ${origin}] `
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [reference, setReference] = useState<string>()

  async function send() {
    if (sending || !draft.trim()) return
    setSending(true)
    setErrorMessage(null)
    try {
      // Solo compartimos el origen fijo y el texto voluntario; la cuota se aplica en SQL.
      const result = await createSupportIssue({
        category: 'beta_bug',
        message: prefix + draft.trim(),
      })
      if (!result.data?.ticket_id) {
        setErrorMessage(
          result.error === 'Límite de reportes alcanzado. Inténtalo en 10 minutos.'
            ? result.error
            : 'No pudimos confirmar el envío. Inténtalo de nuevo.'
        )
        return
      }
      setReference(result.data.ticket_id)
      setDraft('')
    } catch {
      setErrorMessage('No pudimos confirmar el envío. Inténtalo de nuevo.')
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
        className={`pointer-events-auto min-h-11 rounded-lg border border-brand-gold-dark bg-surface-wood font-semibold text-text-premium hover:border-brand-gold hover:text-brand-gold-light focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
          origin === 'Mesa' ? 'w-20 text-sm leading-tight' : 'px-3 text-base'
        }`}
      >
        Reportar bug
      </button>
      <PlayerSheet
        open={open}
        onClose={() => { setOpen(false); setReference(undefined) }}
        title="Reportar bug"
        description={origin === 'Mesa' ? 'Mesa · La partida continúa mientras escribes.' : origin}
        footer={!reference && (
          <button
            type="button"
            className={`${playerButton.primary} w-full disabled:opacity-60`}
            disabled={sending || !draft.trim()}
            onClick={send}
          >
            {sending ? 'Enviando…' : 'Enviar'}
          </button>
        )}
      >
        {reference ? (
          <p role="status" className="break-words text-lg">Reporte enviado. Referencia: {reference}</p>
        ) : (
          <>
            <TextareaField
              label="¿Qué pasó?"
              hint="No incluyas cartas, contraseñas ni datos personales o bancarios."
              maxLength={2000 - prefix.length}
              value={draft}
              readOnly={sending}
              onChange={event => setDraft(event.target.value)}
            />
            {errorMessage && <p role="alert">{errorMessage}</p>}
          </>
        )}
      </PlayerSheet>
    </>
  )
}
