import Link from 'next/link'
import { Archive, ChevronRight } from 'lucide-react'
import { listAdminArchivedIssueTickets } from '@/app/actions/admin-issues'
import { Badge, type Tone } from '@/components/admin/ui/badge'
import { Card } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { PageHeader } from '@/components/admin/ui/page-header'

const STATUS_LABEL: Record<string, string> = {
  investigating: 'En investigación',
  resolved: 'Resuelta',
  closed: 'Cerrada',
}

const STATUS_TONE: Record<string, Tone> = { investigating: 'info', resolved: 'success', closed: 'neutral' }

export default async function ArchivePage() {
  const result = await listAdminArchivedIssueTickets()
  const header = <PageHeader title="Archivo de consultas" description="Tickets resueltos, cerrados o en investigación. Solo lectura." />

  if (result.error) {
    return (
      <div>
        {header}
        <p role="alert" className="rounded-xl border border-adm-danger/30 bg-adm-danger/10 px-4 py-3 text-[13px] text-adm-fg">
          {result.error}
        </p>
      </div>
    )
  }

  const tickets = result.data ?? []

  return (
    <div>
      {header}
      {tickets.length === 0 ? (
        <Card><EmptyState icon={<Archive />} title="No hay consultas archivadas." /></Card>
      ) : (
        <Card>
          <ul className="divide-y divide-adm-line" data-testid="archive-list">
            {tickets.map((ticket) => (
              <li key={ticket.id}>
                <Link href={`/admin/consultas/${ticket.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-adm-hover/60">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-medium capitalize text-adm-fg">{ticket.category.replaceAll('_', ' ')}</span>
                      <Badge tone={STATUS_TONE[ticket.status] ?? 'neutral'}>{STATUS_LABEL[ticket.status] ?? ticket.status}</Badge>
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-adm-fg-muted">{ticket.description}</p>
                    <p className="mt-1 truncate font-mono text-[12px] text-adm-fg-subtle">
                      {ticket.display_reference || ticket.transaction_reference || ticket.table_reference || ticket.id}
                    </p>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}
