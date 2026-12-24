'use client'

import { useEffect, useState } from 'react'
import { getIssueTicketAttachmentUrl, listIssueTicketAttachments, type IssueTicketAttachment } from '@/app/actions/admin-issues'

type AttachmentWithUrl = IssueTicketAttachment & { url: string | null }

export function IssueAttachmentList({ ticketId }: { ticketId: string }) {
  return <TicketAttachments key={ticketId} ticketId={ticketId} />
}

function TicketAttachments({ ticketId }: { ticketId: string }) {
  const [attachments, setAttachments] = useState<AttachmentWithUrl[]>([])

  useEffect(() => {
    let active = true
    async function load() {
      const result = await listIssueTicketAttachments(ticketId)
      if (!active || !result.data) return
      const current = result.data.filter(attachment => attachment.ticket_id === ticketId)
      const images = await Promise.all(current.map(async attachment => ({
        ...attachment,
        url: (await getIssueTicketAttachmentUrl(attachment.id)).data || null,
      })))
      if (active) setAttachments(images)
    }
    void load().catch(() => { /* No mostrar enlaces sin autorización confirmada. */ })
    return () => { active = false }
  }, [ticketId])

  if (!attachments.length) return null
  return <section className="space-y-2"><h3 className="text-base font-semibold">Imágenes adjuntas</h3><div className="grid grid-cols-2 gap-2">{attachments.map((attachment) => <article key={attachment.id} className="rounded-xl border border-current/20 p-2"><a href={attachment.url || undefined} target="_blank" rel="noreferrer" aria-label={`Abrir imagen ${attachment.file_name} ampliada`} className="block">{attachment.url ? <img src={attachment.url} alt={attachment.description} className="h-24 w-full rounded-lg object-cover" /> : <div className="h-24 rounded-lg bg-black/20" />}</a><p className="mt-1 truncate text-sm font-semibold">{attachment.file_name}</p><p className="text-sm opacity-80">{attachment.description}</p><p className="mt-1 text-xs tabular-nums opacity-70">{new Date(attachment.created_at).toLocaleString()}</p></article>)}</div></section>
}
