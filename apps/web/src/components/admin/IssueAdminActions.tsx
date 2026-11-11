'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { appendIssueTicketMessage, closeIssueTicket } from '@/app/actions/admin-issues'
import { IssueAttachmentComposer } from '@/components/IssueAttachmentComposer'
import { Button } from './ui/button'
import { Card, CardBody, CardFooter, CardHeader } from './ui/card'
import { Textarea } from './ui/field'

export function IssueAdminActions({ issueId, status }: { issueId: string; status: 'open' | 'investigating' | 'resolved' | 'closed' }) {
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  if (status === 'closed' || status === 'resolved') {
    return (
      <div className="rounded-xl border border-adm-line bg-adm-surface-2 px-4 py-3 text-[13px] text-adm-fg-muted">
        Caso finalizado: no admite nuevas acciones.
      </div>
    )
  }

  return (
    <Card>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          startTransition(async () => {
            const result = await appendIssueTicketMessage(issueId, message)
            if (result.error) setError(result.error)
            else {
              setMessage('')
              router.refresh()
            }
          })
        }}
      >
        <CardHeader title={<label htmlFor="issue-response">Responder al jugador</label>} description="El jugador ve la respuesta en Mis reclamos." />
        <CardBody className="space-y-3">
          <Textarea id="issue-response" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={5000} required />
          {error ? <p role="alert" className="text-[13px] text-adm-danger">{error}</p> : null}
          <IssueAttachmentComposer ticketId={issueId} tone="admin" onUploaded={() => router.refresh()} />
        </CardBody>
        <CardFooter hint={`${message.length}/5000`}>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            className="hover:text-adm-danger"
            onClick={() =>
              startTransition(async () => {
                const result = await closeIssueTicket(issueId)
                if (result.error) setError(result.error)
                else router.refresh()
              })
            }
          >
            Cerrar caso
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !message.trim()}>
            {pending ? 'Enviando…' : 'Enviar respuesta'}
          </Button>
        </CardFooter>
      </form>
    </Card>
  )
}
