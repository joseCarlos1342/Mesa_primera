import { getPendingDeposits } from '@/app/actions/admin-wallet'
import { AlertCircle, CheckCircle2, ExternalLink, Image as ImageIcon } from 'lucide-react'
import { createClient } from '@/utils/supabase/server'
import { RequestCard } from '@/components/admin/RequestCard'
import { Badge } from '@/components/admin/ui/badge'
import { Card } from '@/components/admin/ui/card'
import { EmptyState } from '@/components/admin/ui/empty-state'
import { PageHeader } from '@/components/admin/ui/page-header'
import { DepositActions } from './DepositActions'

export default async function AdminDepositsPage(props: { searchParams?: Promise<{ q?: string }> }) {
  const { searchParams } = props
  const { q } = (await searchParams) ?? {}
  const requestId = typeof q === 'string' ? q.trim() : ''
  const result = await getPendingDeposits(requestId || undefined)
  const supabase = await createClient()

  const title = requestId ? 'Depósitos encontrados' : 'Depósitos pendientes'
  const description = requestId ? 'Consulta el estado y la referencia de la solicitud.' : 'Revisa el comprobante de Nequi antes de aprobar: el saldo se acredita al instante.'

  if (result.error) {
    return (
      <div>
        <PageHeader title={title} description={description} />
        <Card>
          <EmptyState tone="danger" icon={<AlertCircle />} title={`Error al cargar depósitos: ${result.error}`} />
        </Card>
      </div>
    )
  }

  const depositsWithUrls = result.deposits ? await Promise.all(result.deposits.map(async (dep: any) => {
    if (!dep.proof_url) return { ...dep, displayUrl: '' };
    const { data: signedData } = await supabase.storage
      .from('deposits')
      .createSignedUrl(dep.proof_url, 3600);
    return { ...dep, displayUrl: signedData?.signedUrl || '' };
  })) : [];

  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        actions={!requestId && depositsWithUrls.length > 0 ? <Badge tone="warning" dot>{depositsWithUrls.length} en cola</Badge> : null}
      />

      {depositsWithUrls.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CheckCircle2 />}
            title="Bandeja de entrada limpia"
            description="No hay solicitudes de depósito pendientes en este momento."
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {depositsWithUrls.map((dep: any) => (
            <RequestCard
              key={dep.id}
              userName={dep.userName}
              createdAt={dep.created_at}
              requestId={dep.id}
              reference={dep.display_reference}
              balanceCents={dep.userBalance}
              amountCents={dep.amount}
              amountLabel="Depósito"
              direction="credit"
              status={dep.status}
              actions={<DepositActions depositId={dep.id} />}
            >
              <div className="grid gap-4 md:grid-cols-[minmax(0,16rem)_1fr]">
                <div className="min-w-0">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="text-[13px] font-medium text-adm-fg">Comprobante</p>
                    {dep.displayUrl && (
                      <a
                        href={dep.displayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-adm-accent hover:underline"
                      >
                        <ExternalLink className="size-3" aria-hidden />
                        Ver original
                      </a>
                    )}
                  </div>
                  <div className="aspect-[4/3] overflow-hidden rounded-[6px] border border-adm-line bg-adm-surface-2">
                    {dep.displayUrl ? (
                      <img src={dep.displayUrl} alt="Comprobante" className="size-full object-cover" />
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-2 text-adm-fg-subtle">
                        <ImageIcon className="size-6" aria-hidden />
                        <p className="text-[12px]">{dep.proof_url ? 'Comprobante no disponible' : 'Sin comprobante'}</p>
                      </div>
                    )}
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="mb-1.5 text-[13px] font-medium text-adm-fg">Observaciones del jugador</p>
                  {dep.observations ? (
                    <p className="rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-2 text-[13px] leading-relaxed text-adm-fg">&quot;{dep.observations}&quot;</p>
                  ) : (
                    <p className="text-[13px] text-adm-fg-muted">Sin comentarios adicionales</p>
                  )}
                </div>
              </div>
            </RequestCard>
          ))}
        </div>
      )}
    </div>
  )
}
