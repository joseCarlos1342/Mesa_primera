import { getAdminReplaysSummary, getAllReplays } from "@/app/actions/replays";
import { formatAdminChips } from "@/lib/admin-format";
import { Film, Trophy } from "lucide-react";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { ButtonLink } from "@/components/admin/ui/button";
import { KpiTile } from "@/components/admin/ui/kpi";
import { PageHeader } from "@/components/admin/ui/page-header";
import { cn } from "@/lib/utils";

const formatPlayedAt = (iso: string) => {
  const date = new Date(iso);
  return `${date.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', timeZone: 'America/Bogota' })} ${date.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota', hourCycle: 'h23' })}`;
};

export default async function AdminReplaysPage() {
  const [replays, summary] = await Promise.all([getAllReplays(100), getAdminReplaysSummary()]);
  type Replay = (typeof replays)[number];

  const players = (r: Replay) => (
    <div className="flex flex-wrap gap-1">
      {r.players?.map((p) => (
        <span
          key={p.userId}
          className={cn(
            "inline-flex h-5 items-center rounded-full border px-2 text-[12px]",
            p.userId === r.winner_id ? "border-adm-line-strong bg-adm-hover font-medium text-adm-fg" : "border-adm-line text-adm-fg-muted",
          )}
        >
          {p.nickname}
        </span>
      ))}
    </div>
  );
  const winner = (r: Replay) => r.players?.find((p) => p.userId === r.winner_id)?.nickname || '—';

  return (
    <div className="space-y-8">
      <PageHeader
        title="Repeticiones"
        description={`Últimas 100 partidas visibles · ${summary ? `${summary.totalGamesWithReplay} partidas con replay` : 'resumen no disponible'}`}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:gap-4">
        <KpiTile label="Partidas con replay" value={summary?.totalGamesWithReplay ?? 'No disponible'} />
        <KpiTile label="Rake de replays" value={summary ? formatAdminChips(summary.totalReplayRakeCents) : 'No disponible'} />
        <KpiTile label="Jugadores observados" value={summary?.totalUniqueReplayPlayers ?? 'No disponible'} />
      </div>

      <ResponsiveDataView
        caption="Historial de partidas"
        columns={[
          { key: "date", header: "Fecha", render: (r) => <span className="whitespace-nowrap font-mono text-[12px] text-adm-fg-muted">{r.display_reference && `${r.display_reference} · `}{formatPlayedAt(r.played_at)}</span> },
          { key: "players", header: "Jugadores", render: players },
          {
            key: "winner",
            header: "Ganador",
            render: (r) => (
              <span className="inline-flex items-center gap-1.5 font-medium text-adm-fg">
                <Trophy className="size-3.5 text-adm-fg-subtle" aria-hidden />
                {winner(r)}
              </span>
            ),
          },
          { key: "pot", header: "Bote", align: "right", render: (r) => <span className="font-mono tabular-nums">{formatAdminChips(r.total_pot)}</span> },
          { key: "rake", header: "Rake", align: "right", render: (r) => <span className="font-mono tabular-nums text-adm-success">{formatAdminChips(r.total_rake)}</span> },
          {
            key: "action",
            header: "",
            align: "right",
            render: (r) => (
              <ButtonLink href={`/admin/replays/${r.game_id}`} size="sm">
                Ver
              </ButtonLink>
            ),
          },
        ]}
        data={replays}
        keyExtractor={(r) => r.game_id}
        emptyMessage="No hay partidas registradas en el sistema."
        emptyIcon={<Film />}
        header={
          <div className="border-b border-adm-line px-4 py-3">
            <h3 className="text-[14px] font-semibold text-adm-fg">Historial de Partidas</h3>
          </div>
        }
        renderCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] text-adm-fg-subtle">{r.display_reference && `${r.display_reference} · `}{formatPlayedAt(r.played_at)}</span>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-adm-fg">
                <Trophy className="size-3.5 text-adm-fg-subtle" aria-hidden />
                {winner(r)}
              </span>
            </div>
            {players(r)}
            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="flex gap-3 font-mono text-[12px] tabular-nums text-adm-fg-muted">
                <span>Bote {formatAdminChips(r.total_pot)}</span>
                <span className="text-adm-success">Rake {formatAdminChips(r.total_rake)}</span>
              </p>
              <ButtonLink href={`/admin/replays/${r.game_id}`} size="sm">
                Ver
              </ButtonLink>
            </div>
          </div>
        )}
      />
    </div>
  );
}
