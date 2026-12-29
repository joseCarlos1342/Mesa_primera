import {
  AlertTriangle,
  Bell,
  MessageSquare,
  RotateCcw,
  Scale,
  Search,
  Smartphone,
} from "lucide-react";
import Link from "next/link";
import { getAdminDashboardStats } from "@/app/actions/admin-dashboard";
import { getAdminDashboardMetrics } from "@/app/actions/admin-dashboard-metrics";
import { AdminStatusCard, type AdminStatusTone } from "@/components/admin/AdminStatusCard";
import { DashboardAutoRefresh } from "@/components/admin/DashboardAutoRefresh";
import { DashboardWarnings } from "@/components/admin/DashboardWarnings";
import { Card, CardBody, CardHeader } from "@/components/admin/ui/card";
import { AreaChart } from "@/components/admin/ui/charts";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { AttentionRow, KpiTile, MetricRow } from "@/components/admin/ui/kpi";
import { PageHeader, SectionHeading } from "@/components/admin/ui/page-header";
import {
  formatAdminChips,
  formatCompactChips,
  formatDayLabel,
  formatNumber,
  percentChange,
} from "@/lib/admin-format";
import { parseMetricsPeriod, type AdminDashboardMetrics } from "@/lib/admin-metrics";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type PageProps = { searchParams?: Promise<{ period?: string | string[] }> };

function PeriodToggle({ days }: { days: 7 | 30 }) {
  return (
    <div role="group" aria-label="Periodo" className="inline-flex rounded-[6px] border border-adm-line-strong p-0.5">
      {([7, 30] as const).map((value) => (
        <Link
          key={value}
          href={value === 7 ? "/admin" : "/admin?period=30"}
          aria-current={days === value ? "true" : undefined}
          className={cn(
            "inline-flex h-8 items-center rounded-[4px] px-3 font-mono text-[12px] tabular-nums transition-colors lg:h-7",
            days === value ? "bg-adm-hover text-adm-fg" : "text-adm-fg-muted hover:text-adm-fg",
          )}
        >
          {value} días
        </Link>
      ))}
    </div>
  );
}

function StatusDetail({ rows, footer }: { rows: Array<[string, string, string?]>; footer?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <dl className="space-y-1 text-[12px]">
        {rows.map(([label, value, className]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-adm-fg-muted">{label}</dt>
            <dd className={cn("text-right font-mono tabular-nums [overflow-wrap:anywhere]", className ?? "text-adm-fg")}>{value}</dd>
          </div>
        ))}
      </dl>
      {footer}
    </div>
  );
}

export default async function AdminPage(props: PageProps) {
  const searchParams = (await props.searchParams) ?? {};
  const period = parseMetricsPeriod(Array.isArray(searchParams.period) ? searchParams.period[0] : searchParams.period);

  let statsData: Awaited<ReturnType<typeof getAdminDashboardStats>>;
  let metricsResult: Awaited<ReturnType<typeof getAdminDashboardMetrics>>;
  try {
    [statsData, metricsResult] = await Promise.all([getAdminDashboardStats(), getAdminDashboardMetrics(period)]);
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "NEXT_REDIRECT") throw err;
    console.error("[AdminPage] Error cargando estadísticas:", err);
    return (
      <Card className="mx-auto mt-10 max-w-lg">
        <EmptyState
          tone="danger"
          icon={<AlertTriangle />}
          title="No se pudo cargar el resumen"
          description={err instanceof Error && err.message ? err.message : "Error desconocido"}
          action={
            <Link href="/admin" className="text-[13px] font-medium text-adm-accent hover:underline">
              Reintentar
            </Link>
          }
        />
      </Card>
    );
  }

  const metrics: AdminDashboardMetrics | null = metricsResult.ok ? metricsResult.metrics : null;
  const warnings = [...(statsData.warnings ?? []), ...(metricsResult.ok ? [] : [metricsResult.warning])];
  const roomsLive = statsData.activeGamesSource === "motor";
  const seats = statsData.occupiedSeats ?? metrics?.playersAtTables;
  const roomsValue = statsData.activeGames === null ? "—" : formatNumber(statsData.activeGames);
  const roomsDetail = statsData.activeGames === 1 ? "1 mesa con jugadores" : `${roomsValue} mesas con jugadores`;

  const { ledgerIntegrityStatus, ledgerIntegrityDiff, ledgerReview } = statsData;
  const ledgerTone: AdminStatusTone =
    ledgerIntegrityStatus === "OPERATIVO" ? "success" : ledgerIntegrityStatus === "INCOMPLETO" ? "warning" : "danger";
  const ledgerRows: Array<[string, string, string?]> = [];
  if (ledgerReview) {
    ledgerRows.push(
      ["Cuentas revisadas", `${formatNumber(ledgerReview.checked)} de ${formatNumber(ledgerReview.accounts)}`],
      ["Asientos revisados", `${formatNumber(ledgerReview.checked_entries)} de ${formatNumber(ledgerReview.ledger_entries)}`],
    );
    const problems: Array<[string, number]> = [
      ["Cuentas con errores", ledgerReview.invalid_accounts],
      ["Asientos con errores", ledgerReview.invalid_entries],
      ["Abonos con errores", ledgerReview.invalid_credits],
      ["Transferencias con errores", ledgerReview.invalid_transfers],
      ["Partidas con errores", ledgerReview.invalid_games],
    ];
    for (const [label, count] of problems) {
      if (count > 0) ledgerRows.push([label, formatNumber(count), "text-adm-danger"]);
    }
  }
  if (ledgerIntegrityDiff !== null) {
    ledgerRows.push(
      ["Libro mayor neto", formatAdminChips(statsData.totalLedgerBalance)],
      ["Saldo de jugadores", formatAdminChips(statsData.totalUsersBalance)],
      ["Diferencia", formatAdminChips(ledgerIntegrityDiff), ledgerIntegrityDiff !== 0 ? "text-adm-danger" : undefined],
    );
  }
  const ledgerDetail = ledgerIntegrityDiff === null
    ? ledgerReview ? "Cobertura parcial" : "Sin datos"
    : ledgerIntegrityDiff !== 0 ? `Diferencia ${formatAdminChips(ledgerIntegrityDiff)}`
      : ledgerIntegrityStatus === "OPERATIVO" ? "Sin diferencias" : "Anomalías contables";
  const statusLabel = (status: string) => status.charAt(0) + status.slice(1).toLowerCase();

  const series = metrics?.series ?? [];
  const trend = (key: "rake" | "volume" | "games" | "signups") => ({
    series: series.map((point) => point[key]),
    delta: metrics ? percentChange(metrics.current[key], metrics.previous[key]) : undefined,
  });
  const periodHint = `últimos ${period} días`;

  const attention = [
    { href: "/admin/alerts", icon: <Bell />, title: "Alertas de mesa", count: statsData.pendingAlerts, detail: "Jugadores que llamaron al admin", tone: "danger" as const },
    { href: "/admin/support", icon: <MessageSquare />, title: "Chats de soporte", count: statsData.pendingSupport, detail: "Conversaciones esperando respuesta", tone: "warning" as const },
    { href: "/admin/consultas", icon: <Search />, title: "Reportes de jugadores", count: metrics?.openIssues ?? 0, detail: "Problemas reportados sin resolver", tone: "warning" as const },
    { href: "/admin/disputes", icon: <Scale />, title: "Investigaciones abiertas", count: metrics?.openDisputes ?? 0, detail: "Casos abiertos o en curso", tone: "warning" as const },
    { href: "/admin/recovery", icon: <RotateCcw />, title: "Incidentes de recovery", count: metrics?.openRecoveryIncidents ?? 0, detail: "Partidas caídas pendientes de cierre", tone: "danger" as const },
    ...(statsData.fraudAccountsCount === null ? [] : [{
      href: "/admin/users?q=fraud", icon: <Smartphone />, title: "Cuentas con dispositivo compartido",
      count: statsData.fraudAccountsCount, detail: "Revisar coincidencias", tone: "warning" as const,
    }]),
  ].sort((a, b) => Number(b.count > 0) - Number(a.count > 0));
  const pendingTotal = attention.reduce((total, row) => total + row.count, 0);

  return (
    <div className="space-y-8 lg:space-y-10">
      <PageHeader
        title="Resumen"
        description="Lo que necesita tu atención y cómo va el club."
        actions={
          <>
            {statsData.fetchedAt ? <DashboardAutoRefresh fetchedAt={statsData.fetchedAt} /> : null}
            <PeriodToggle days={period} />
          </>
        }
      />

      {warnings.length > 0 ? <DashboardWarnings warnings={warnings} /> : null}

      <div className="grid gap-8 lg:grid-cols-3 lg:gap-6">
        <section aria-labelledby="attention-title" className="min-w-0 lg:col-span-2">
          <SectionHeading
            id="attention-title"
            title="Requiere atención"
            description={pendingTotal > 0 ? `${formatNumber(pendingTotal)} elementos pendientes`
              : statsData.fraudAccountsCount === null ? "Revisión de dispositivos pendiente"
              : ledgerIntegrityStatus === "OPERATIVO" ? "Todo al día" : "Revisa el libro mayor en Salud del sistema"}
          />
          <Card className="divide-y divide-adm-line">
            {attention.map((row) => (
              <AttentionRow key={row.href} {...row} />
            ))}
          </Card>
        </section>

        <section aria-labelledby="health-title" className="min-w-0">
          <SectionHeading id="health-title" title="Salud del sistema" />
          <Card className="divide-y divide-adm-line">
            <AdminStatusCard
              label="Libro mayor"
              tone={ledgerTone}
              title={statusLabel(ledgerIntegrityStatus)}
              detail={ledgerDetail}
              tooltip={
                <StatusDetail
                  rows={ledgerRows}
                  footer={<p className="pt-1 text-[12px]">
                    {ledgerIntegrityStatus === "INCOMPLETO"
                      ? "Saldos sin verificar. Vuelve a consultar la conciliación."
                      : "La conciliación exige que cada cuenta y cada movimiento cuadren, incluso si los totales coinciden."}
                  </p>}
                />
              }
            />
            <AdminStatusCard
              label="Motor de juego"
              tone={roomsLive ? "success" : "warning"}
              title={roomsLive ? "Operativo" : "Sin confirmar"}
              detail={statsData.activeGames === null ? "Sin datos de mesas" : roomsLive
                ? roomsDetail : "Partidas abiertas en las últimas 24 h"}
              tooltip={<p className="text-[12px]">El motor informa de las mesas con jugadores. Si la consulta falla, se cuentan las partidas abiertas de las últimas 24 h.</p>}
            />
          </Card>
        </section>
      </div>

      <section aria-labelledby="now-title">
        <SectionHeading id="now-title" title="Ahora" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <KpiTile
            label="Jugadores en mesa"
            value={seats == null ? "—" : formatNumber(seats)}
            hint={seats == null ? "No disponible" : statsData.occupiedSeats == null ? "Estimación" : undefined}
            href="/admin/tables"
          />
          <KpiTile
            label={statsData.activeGamesSource === "estimacion" ? "Partidas abiertas" : "Mesas en curso"}
            value={roomsValue}
            hint={statsData.activeGames === null ? "No disponible" : roomsLive ? undefined : "Estimación"}
            href="/admin/tables"
          />
          <KpiTile
            label="Activos 24 h"
            value={statsData.activeUsers === null ? "—" : formatNumber(statsData.activeUsers)}
            hint={statsData.activeUsers === null ? "No disponible" : "con sesión iniciada"}
            href="/admin/users"
          />
          <KpiTile
            label="Fichas en plataforma"
            value={statsData.totalUsersBalance === null ? "—" : formatCompactChips(statsData.totalUsersBalance)}
            hint={statsData.totalUsersBalance === null ? "No disponible" : "saldo de jugadores"}
            href="/admin/ledger"
          />
        </div>
      </section>

      <section aria-labelledby="trend-title">
        <SectionHeading id="trend-title" title="Tendencias" description={`Comparado con los ${period} días anteriores`} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
          <KpiTile label="Rake" value={metrics ? formatCompactChips(metrics.current.rake) : "—"} {...trend("rake")} seriesTone="accent" href="/admin/ganancias" />
          <KpiTile label="Volumen apostado" value={metrics ? formatCompactChips(metrics.current.volume) : "—"} {...trend("volume")} />
          <KpiTile label="Partidas jugadas" value={formatNumber(metrics?.current.games ?? 0)} {...trend("games")} href="/admin/replays" />
          <KpiTile label="Registros nuevos" value={formatNumber(metrics?.current.signups ?? 0)} {...trend("signups")} href="/admin/users" />
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Rake diario" description={`Comisión de la casa, ${periodHint}`} />
            <CardBody>
              <AreaChart
                label="Rake diario"
                data={series.map((point) => ({ label: formatDayLabel(point.day), value: point.rake }))}
                format="currency"
              />
            </CardBody>
          </Card>
          <Card className="divide-y divide-adm-line">
            <CardHeader title="Fichas de Beta 1" description="Sin valor monetario" className="pb-3" />
            <MetricRow label="Saldo de jugadores" value={formatAdminChips(statsData.totalUsersBalance)} />
            <MetricRow label="Total del libro mayor" value={formatAdminChips(statsData.totalLedgerBalance)} />
            <MetricRow label="Rake histórico" value={metrics ? formatCompactChips(metrics.totalRake) : "—"} />
          </Card>
        </div>
      </section>
    </div>
  );
}
