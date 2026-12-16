import { getAdminRakeData } from "@/app/actions/admin-rake";
import { getAdminDashboardMetrics } from "@/app/actions/admin-dashboard-metrics";
import { formatAdminChips } from "@/lib/admin-format";
import { formatDayLabel } from "@/lib/admin-format";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { ButtonLink } from "@/components/admin/ui/button";
import { Card, CardBody, CardHeader } from "@/components/admin/ui/card";
import { AreaChart } from "@/components/admin/ui/charts";
import { KpiTile } from "@/components/admin/ui/kpi";
import { PageHeader } from "@/components/admin/ui/page-header";

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return {
    day: date.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }),
    time: date.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" }),
  };
};

export default async function GananciasPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const params = await searchParams;
  const parsedPage = parseInt(params.page || "1");
  const page = Number.isFinite(parsedPage) ? Math.max(1, parsedPage) : 1;
  const pageSize = 50;
  const [{ entries, totalCount, stats }, metricsResult] = await Promise.all([
    getAdminRakeData(page, pageSize),
    getAdminDashboardMetrics(30).catch(() => ({ ok: false as const, warning: "" })),
  ]);

  const totalPages = Math.ceil(totalCount / pageSize);
  const series = metricsResult.ok ? metricsResult.metrics.series : [];

  return (
    <div className="space-y-8">
      <PageHeader title="Ganancias" description="Comisión del 5% que cobra la casa al entregar cada pozo al ganador." />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <KpiTile label="Total acumulado" value={formatAdminChips(stats.totalRake)} />
        <KpiTile label="Últimas 24 h" value={formatAdminChips(stats.totalRake24h)} />
        <KpiTile label="Últimos 7 días" value={formatAdminChips(stats.totalRake7d)} />
        <KpiTile label="Cobros" value={stats.rakeCount} hint="comisiones registradas" />
      </div>

      {metricsResult.ok ? (
        <Card>
          <CardHeader title="Rake diario" description="Últimos 30 días" />
          <CardBody>
            <AreaChart
              label="Rake diario"
              format="currency"
              data={series.map((point) => ({ label: formatDayLabel(point.day), value: point.rake }))}
            />
          </CardBody>
        </Card>
      ) : null}

      <ResponsiveDataView
        caption="Historial de comisiones"
        columns={[
          {
            key: "date",
            header: "Fecha",
            render: (entry) => {
              const { day, time } = formatDate(entry.created_at);
              return (
                <span className="whitespace-nowrap font-mono text-[12px] text-adm-fg-muted">
                  {day} <span className="text-adm-fg-subtle">{time}</span>
                </span>
              );
            },
          },
          {
            key: "game_id",
            header: "Partida",
            render: (entry) => <span className="font-mono text-[12px] text-adm-fg-muted" title={entry.game_id ?? undefined}>{entry.game_reference ?? entry.game_id?.slice(0, 8) ?? "—"}</span>,
          },
          { key: "winner", header: "Ganador", render: (entry) => <span className="font-medium text-adm-fg">{entry.winner_username}</span> },
          {
            key: "net_pot",
            header: "Premio",
            align: "right",
            render: (entry) => <span className="whitespace-nowrap font-mono tabular-nums">{formatAdminChips(entry.win_amount || 0)}</span>,
          },
          {
            key: "rake",
            header: "Comisión",
            align: "right",
            render: (entry) => <span className="whitespace-nowrap font-mono tabular-nums text-adm-success">{formatAdminChips(entry.amount_cents)}</span>,
          },
          {
            key: "total_pot",
            header: "Pozo total",
            align: "right",
            render: (entry) => <span className="whitespace-nowrap font-mono tabular-nums text-adm-fg-muted">{formatAdminChips((entry.win_amount || 0) + entry.amount_cents)}</span>,
          },
        ]}
        data={entries}
        keyExtractor={(entry) => entry.id}
        emptyMessage="No hay ganancias registradas aún."
        emptyDescription="Cada comisión aparece aquí cuando se entrega un pozo."
        header={
          <div className="border-b border-adm-line px-4 py-3">
            <h2 className="text-[14px] font-semibold text-adm-fg">Historial de comisiones</h2>
            <p className="mt-0.5 text-[12px] text-adm-fg-muted">Una fila por cada 5% cobrado al entregar el pozo.</p>
          </div>
        }
        footer={
          totalPages > 1 ? (
            <div className="flex items-center justify-between gap-3 border-t border-adm-line px-4 py-3">
              <span className="text-[12px] text-adm-fg-muted">
                Página {page} de {totalPages} ({totalCount} registros)
              </span>
              <div className="flex gap-2">
                {page > 1 && (
                  <ButtonLink href={`/admin/ganancias?page=${page - 1}`} size="sm">
                    ← Anterior
                  </ButtonLink>
                )}
                {page < totalPages && (
                  <ButtonLink href={`/admin/ganancias?page=${page + 1}`} size="sm">
                    Siguiente →
                  </ButtonLink>
                )}
              </div>
            </div>
          ) : undefined
        }
        renderCard={(entry) => {
          const { day, time } = formatDate(entry.created_at);
          return (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-adm-fg">{entry.winner_username}</p>
                  <p className="whitespace-nowrap font-mono text-[12px] text-adm-fg-subtle">
                    {day} {time}
                  </p>
                </div>
                <p className="shrink-0 font-mono text-[15px] tabular-nums text-adm-success">{formatAdminChips(entry.amount_cents)}</p>
              </div>
              <p className="flex justify-between gap-3 font-mono text-[12px] tabular-nums text-adm-fg-muted">
                <span>Premio {formatAdminChips(entry.win_amount || 0)}</span>
                <span>Pozo {formatAdminChips((entry.win_amount || 0) + entry.amount_cents)}</span>
              </p>
              {entry.game_id ? <p className="break-all font-mono text-[11px] text-adm-fg-subtle">Partida {entry.game_reference ?? entry.game_id}</p> : null}
            </div>
          );
        }}
      />
    </div>
  );
}
