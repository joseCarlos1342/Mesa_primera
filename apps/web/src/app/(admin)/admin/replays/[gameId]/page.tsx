import { getAdminReplayDetail } from "@/app/actions/replays";
import { formatAdminChips } from "@/lib/admin-format";
import { Film, Shield } from "lucide-react";
import { ReplayController } from "@/components/replay/ReplayController";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { ButtonLink } from "@/components/admin/ui/button";
import { Card, CardBody, CardHeader } from "@/components/admin/ui/card";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { KpiTile } from "@/components/admin/ui/kpi";
import { PageHeader, SectionHeading } from "@/components/admin/ui/page-header";

const TYPE_TONE: Record<string, Tone> = { win: 'success', bet: 'danger', rake: 'info' };

const formatTime = (iso: string) => new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Bogota', hourCycle: 'h23' });

export default async function AdminReplayDetailPage({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = await params;
  const { replay, ledger } = await getAdminReplayDetail(gameId);

  if (!replay) {
    return (
      <div>
        <PageHeader title="Auditoría de partida" />
        <Card>
          <EmptyState
            icon={<Film />}
            title="Repetición no encontrada"
            action={<ButtonLink href="/admin/replays">Volver a Repeticiones</ButtonLink>}
          />
        </Card>
      </div>
    );
  }

  const players = replay.players || [];
  const pot = replay.pot_breakdown || {};
  const hands = replay.final_hands || {};
  const timeline = replay.admin_timeline || replay.timeline || [];
  const playedAt = new Date(replay.created_at);
  const nickname = (userId?: string | null) => players.find((p) => p.userId === userId)?.nickname || userId?.substring(0, 8);

  const handsCount = Object.keys(hands).length;
  const gridCls =
    handsCount <= 1 ? 'grid-cols-1'
    : handsCount === 2 ? 'grid-cols-1 sm:grid-cols-2'
    : handsCount === 3 ? 'grid-cols-1 sm:grid-cols-3'
    : handsCount === 4 ? 'grid-cols-2 lg:grid-cols-4'
    : handsCount <= 6 ? 'grid-cols-2 sm:grid-cols-3'
    : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4';

  return (
    <div className="space-y-8">
      <PageHeader
        title="Auditoría de partida"
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-[12px]">ID: {replay.display_reference ?? `${gameId.substring(0, 12)}…`}</span>
            <span>
              {playedAt.toLocaleDateString('es-CO', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/Bogota' })} · {formatTime(replay.created_at)}
            </span>
          </span>
        }
        actions={
          <Badge tone="danger">
            <span className="inline-flex items-center gap-1"><Shield className="size-3" aria-hidden />MODO ADMIN</span>
          </Badge>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4 [&_.truncate]:whitespace-normal [&_.truncate]:[overflow-wrap:anywhere]">
        <KpiTile
          label="Jugadores"
          value={players.length}
          hint={players.map((p) => p.nickname).join(', ')}
        />
        <KpiTile label="Bote total" value={formatAdminChips(pot.totalPot || 0)} hint={`Principal ${formatAdminChips(pot.mainPot || 0)} · Pique ${formatAdminChips(pot.piquePot || 0)}`} />
        <KpiTile label="Rake" value={formatAdminChips(pot.rake || 0)} hint={`Pot ${formatAdminChips(pot.potRake || 0)} · Pique ${formatAdminChips(pot.piqueRake || 0)}`} />
        <KpiTile label="Eventos" value={timeline.length} hint={`Seed ${replay.rng_seed?.substring(0, 16)}...`} />
      </div>

      {handsCount > 0 && (
        <Card>
          <CardHeader title="Manos Finales" description="Cartas al cierre de la partida (ya terminada)." className="pb-0" />
          <CardBody>
            <div className={`grid ${gridCls} gap-3`}>
              {Object.entries(hands).map(([userId, hand]: [string, any]) => (
                <div key={userId} className="rounded-[6px] border border-adm-line bg-adm-surface-2 p-3">
                  <p className="truncate text-[14px] font-medium text-adm-fg">{hand.nickname}</p>
                  <p className="mb-2 text-[12px] text-adm-fg-muted">{hand.handType}</p>
                  <div className="flex flex-wrap gap-1">
                    {hand.cards?.split(',').filter(Boolean).map((card: string, i: number) => (
                      <span key={i} className="inline-flex h-6 items-center rounded-[4px] border border-adm-line-strong bg-adm-surface px-1.5 font-mono text-[12px] text-adm-fg">
                        {card}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </CardBody>
        </Card>
      )}

      {replay.version === 2 && replay.frames && replay.frames.length > 0 ? (
        <section aria-labelledby="replay-visual-title">
          <SectionHeading id="replay-visual-title" title="Reconstrucción visual" />
          <ReplayController frames={replay.frames as any} />
        </section>
      ) : (
        <Card>
          <EmptyState
            icon={<Film />}
            title="Sin reconstrucción visual"
            description="Esta repetición es de versión 1 (legacy) y no incluye frames visuales reproducibles."
          />
        </Card>
      )}

      <ResponsiveDataView
        caption="Registros del ledger de la partida"
        columns={[
          { key: "time", header: "Hora", render: (entry) => <span className="font-mono text-[12px] text-adm-fg-muted">{formatTime(entry.created_at)}</span> },
          { key: "user", header: "Usuario", render: (entry) => <span className="font-medium text-adm-fg">{entry.display_reference && `${entry.display_reference} · `}{nickname(entry.user_id)}</span> },
          { key: "type", header: "Tipo", render: (entry) => <Badge tone={TYPE_TONE[entry.type] ?? 'neutral'} className="font-mono">{entry.type}</Badge> },
          {
            key: "debit",
            header: "Débito",
            align: "right",
            render: (entry) => <span className="font-mono tabular-nums text-adm-danger">{entry.direction === 'debit' ? formatAdminChips(entry.amount_cents) : ''}</span>,
          },
          {
            key: "credit",
            header: "Crédito",
            align: "right",
            render: (entry) => <span className="font-mono tabular-nums text-adm-success">{entry.direction === 'credit' ? formatAdminChips(entry.amount_cents) : ''}</span>,
          },
          { key: "balance", header: "Saldo", align: "right", render: (entry) => <span className="font-mono tabular-nums text-adm-fg-muted">{formatAdminChips(entry.balance_after_cents)}</span> },
        ]}
        data={ledger}
        keyExtractor={(entry) => entry.id}
        emptyMessage="Sin registros financieros para esta partida."
        header={
          <div className="border-b border-adm-line px-4 py-3">
            <h3 className="text-[14px] font-semibold text-adm-fg">Registros del Ledger ({ledger.length})</h3>
          </div>
        }
        renderCard={(entry) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-adm-fg [overflow-wrap:anywhere]">{entry.display_reference && `${entry.display_reference} · `}{nickname(entry.user_id)}</span>
                <Badge tone={TYPE_TONE[entry.type] ?? 'neutral'} className="font-mono">{entry.type}</Badge>
              </div>
              <p className="font-mono text-[12px] text-adm-fg-subtle">{formatTime(entry.created_at)}</p>
            </div>
            <div className="shrink-0 text-right font-mono tabular-nums">
              <p className={entry.direction === 'credit' ? 'text-adm-success' : 'text-adm-danger'}>
                {entry.direction === 'credit' ? '+' : '-'}{formatAdminChips(entry.amount_cents)}
              </p>
              <p className="text-[12px] text-adm-fg-muted">Saldo {formatAdminChips(entry.balance_after_cents)}</p>
            </div>
          </div>
        )}
      />
    </div>
  );
}
