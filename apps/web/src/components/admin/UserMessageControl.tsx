'use client'

import { useCallback, useRef, useState } from 'react'
import { sendPlayerNotice } from '@/app/actions/admin-broadcast'
import { Button } from './ui/button'
import { Textarea } from './ui/field'
import { AdminSheet } from './ui/sheet'

type Recipient = { userId: string; userName: string }

export function UserMessageControl(props: Recipient) {
  return <MessageForm key={props.userId} {...props} />
}

function MessageForm({ userId, userName }: Recipient) {
  const [state, setState] = useState<'closed' | 'editing' | 'sending' | 'failed' | 'sent'>('closed')
  const [body, setBody] = useState('')
  const sending = state === 'sending'

  const inFlight = useRef(false)
  const close = useCallback(() => {
    if (inFlight.current) return
    setBody('')
    setState('closed')
  }, [])

  async function send() {
    if (inFlight.current || !body.trim()) return
    inFlight.current = true
    setState('sending')
    try {
      await sendPlayerNotice(userId, body)
      setBody('')
      setState('sent')
    } catch {
      setState('failed')
    } finally {
      inFlight.current = false
    }
  }

  return <>
    <Button size="sm" variant="secondary" aria-label={`Mensaje para ${userName}`}
      onClick={() => setState('editing')}>Mensaje</Button>
    {state !== 'closed' && <AdminSheet open onClose={close} title={`Mensaje para ${userName}`}
      description="Solo este jugador verá el texto en su bandeja. El aviso push no incluye el contenido."
      footer={<>
        <Button variant="secondary" disabled={sending} onClick={close}>{state === 'sent' ? 'Cerrar' : 'Cancelar'}</Button>
        {state !== 'sent' && <Button disabled={sending || !body.trim()} onClick={send}>
          {sending ? 'Enviando…' : 'Enviar'}
        </Button>}
      </>}>
      {state === 'sent' ? <p role="status">Guardado en la bandeja de {userName}.</p> : <>
        <label className="block text-sm text-adm-fg">Mensaje
          <Textarea rows={5} maxLength={1000} value={body} disabled={sending}
            onChange={event => setBody(event.target.value)} />
        </label>
        {state === 'failed' && <p role="alert" className="mt-2 text-sm text-adm-danger">
          No se pudo confirmar el envío. Verifica tu sesión y espera un minuto antes de reintentar.
        </p>}
      </>}
    </AdminSheet>}
  </>
}
