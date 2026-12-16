import Link from 'next/link'
import { AlertCircle } from 'lucide-react'
import { getAdminIssueMessages, getAdminIssueTicket } from '@/app/actions/admin-issues'
import { IssueAdminActions } from '@/components/admin/IssueAdminActions'
import { IssueAttachmentList } from '@/components/IssueAttachmentList'
import { BetaVoicePlayer } from '@/components/beta-voice-player'
import { Badge } from '@/components/admin/ui/badge'
import { Card, CardBody, CardHeader } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { PageHeader, SectionHeading } from '@/components/admin/ui/page-header'
import { cn } from '@/lib/utils'

function ErrorState({ message }: { message: string }) {
  return (
    <div>
      <PageHeader title="Consulta" />
      <Card><EmptyState tone="danger" icon={<AlertCircle />} title={message} /></Card>
    </div>
  )
}

export default async function IssueTicketPage({ params }: { params: Promise<{ issueId: string }> }) {
  const { issueId } = await params
  const result = await getAdminIssueTicket(issueId)
  if (result.error) return <ErrorState message={result.error} />
  const issue = result.data
  if (!issue) return <ErrorState message="Consulta no encontrada" />
  const messages = await getAdminIssueMessages(issue.id)

  const facts: Array<[string, React.ReactNode]> = [
    ['Caso', issue.display_reference ?? issue.id],
    ['Referencia', <span key="ref" className="font-mono">{issue.transaction_reference || '—'}</span>],
    ['Mesa', <span key="table" className="font-mono">{issue.table_reference || '—'}</span>],
    ['Jugador', <Link key="player" href={`/admin/ledger/${issue.user_id}`} className="font-medium text-adm-accent hover:underline">Ver historial financiero</Link>],
    ['Momento reportado', new Date(issue.occurred_at).toLocaleString('es-CO', { timeZone: 'America/Bogota', hourCycle: 'h23' })],
  ]

  return (
    <div className="space-y-8">
      <PageHeader
        title={`Consulta ${issue.status}`}
        description={<span className="capitalize">{issue.category === 'beta_bug' ? 'Reporte de Beta 1' : issue.category.replaceAll('_', ' ')}</span>}
        actions={<Badge tone={issue.status === 'open' ? 'warning' : issue.status === 'investigating' ? 'info' : 'success'} dot>{issue.status}</Badge>}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Descripción del jugador" />
          <CardBody>
            <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-adm-fg">{issue.description}</p>
            {issue.category === 'beta_bug' && issue.description.startsWith('[Voz beta · ') && (
              <BetaVoicePlayer key={issue.id} ticketId={issue.id} />
            )}
          </CardBody>
        </Card>
        <Card>
          <dl className="divide-y divide-adm-line text-[13px]">
            {facts.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="text-adm-fg-muted">{label}</dt>
                <dd className="min-w-0 truncate text-right text-adm-fg">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <section aria-labelledby="case-history-title">
        <SectionHeading id="case-history-title" title="Historial del caso" />
        <div className="space-y-2">
          {messages.data?.length ? (
            messages.data.map((message) => (
              <div
                key={message.id}
                className={cn(
                  'max-w-[85%] rounded-xl border px-3 py-2 text-[13px] leading-relaxed',
                  message.from_admin ? 'ml-auto border-adm-line-strong bg-adm-hover text-adm-fg' : 'border-adm-line bg-adm-surface text-adm-fg',
                )}
              >
                <p className="mb-1 text-[12px] font-medium text-adm-fg-muted">{message.from_admin ? 'Administración' : 'Jugador'}</p>
                {message.message}
              </div>
            ))
          ) : (
            <p className="text-[13px] text-adm-fg-muted">Aún no hay mensajes en el caso.</p>
          )}
        </div>
      </section>

      <IssueAttachmentList ticketId={issue.id} />
      <IssueAdminActions issueId={issue.id} status={issue.status} />
    </div>
  )
}
