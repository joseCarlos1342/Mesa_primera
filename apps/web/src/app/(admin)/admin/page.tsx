import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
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
  ageTone,
  formatAge,
  formatCompactCurrency,
  formatDayLabel,
  formatDuration,
  formatNumber,
  percentChange,
} from "@/lib/admin-format";
import { parseMetricsPeriod, type AdminDashboardMetrics } from "@/lib/admin-metrics";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";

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
      <dl className="space-y-1 font-mono text-[12px] tabular-nums">
        {rows.map(([label, value, className]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-adm-fg-muted">{label}</dt>
            <dd className={className ?? "text-adm-fg"}>{value}</dd>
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

  const vaultTone: AdminStatusTone =
    statsData.vaultStatus === "OPERATIVO" ? "success" : statsData.vaultStatus === "ALERTA" ? "warning" : statsData.vaultStatus === "DESCONOCIDO" ? "neutral" : "danger";
  const volume = metrics?.current.volume ?? statsData.volume24h;
  const totalRake = statsData.totalRake ?? metrics?.totalRake;
  const ledgerOk = statsData.ledgerIntegrityStatus === "OPERATIVO";
  const ledgerUnknown = statsData.ledgerIntegrityStatus === "DESCONOCIDO";
  const ledgerTone: AdminStatusTone =
    ledgerOk ? "success" : statsData.ledgerIntegrityStatus === "ALERTA" ? "warning" : ledgerUnknown ? "neutral" : "danger";
  const statusLabel = (status: string) => status.charAt(0) + status.slice(1).toLowerCase();

  const series = metrics?.series ?? [];
  const trend = (key: "rake" | "volume" | "games" | "signups") => ({
    series: series.map((point) => point[key]),
    delta: metrics ? percentChange(metrics.current[key], metrics.previous[key]) : undefined,
  });
  const periodHint = `últimos ${period} días`;

  const attention = [
    {
      href: "/admin/deposits",
      icon: <ArrowDownToLine />,
      title: "Depósitos por aprobar",
      count: statsData.pendingDeposits,
      detail: metrics?.oldestPendingDepositAt ? `El más antiguo ${formatAge(metrics.oldestPendingDepositAt)}` : "Sin solicitudes pendientes",
      tone: ageTone(metrics?.oldestPendingDepositAt) === "danger" ? ("danger" as const) : ("warning" as const),
    },
    {
      href: "/admin/withdrawals",
      icon: <ArrowUpFromLine />,
      title: "Retiros por pagar",
      count: statsData.pendingWithdrawals,
      detail: metrics?.oldestPendingWithdrawalAt ? `El más antiguo ${formatAge(metrics.oldestPendingWithdrawalAt)}` : "Sin solicitudes pendientes",
      tone: ageTone(metrics?.oldestPendingWithdrawalAt) === "danger" ? ("danger" as const) : ("warning" as const),
    },
    { href: "/admin/alerts", icon: <Bell />, title: "Alertas de mesa", count: statsData.pendingAlerts, detail: "Jugadores que llamaron al admin", tone: "danger" as const },
    { href: "/admin/support", icon: <MessageSquare />, title: "Chats de soporte", count: statsData.pendingSupport, detail: "Conversaciones esperando respuesta", tone: "warning" as const },
    { href: "/admin/consultas", icon: <Search />, title: "Reportes de jugadores", count: metrics?.openIssues ?? 0, detail: "Problemas reportados sin resolver", tone: "warning" as const },
    { href: "/admin/disputes", icon: <Scale />, title: "Investigaciones abiertas", count: metrics?.openDisputes ?? 0, detail: "Casos abiertos o en curso", tone: "warning" as const },
    { href: "/admin/recovery", icon: <RotateCcw />, title: "Incidentes de recovery", count: metrics?.openRecoveryIncidents ?? 0, detail: "Partidas caídas pendientes de cierre", tone: "danger" as const },
    { href: "/admin/users?device=shared", icon: <Smartphone />, title: "Cuentas con dispositivo compartido", count: statsData.fraudAccountsCount, detail: "Últimos 30 días · Revisión manual", tone: "warning" as const },
  ].sort((a, b) => Number(Boolean(b.count)) - Number(Boolean(a.count)));
  const pendingTotal = attention.reduce((total, row) => total + (row.count ?? 0), 0);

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
              : !ledgerOk ? "Revisa la conciliación del libro mayor"
              : statsData.fraudAccountsCount === null ? "Falta verificar el uso de dispositivos" : "Todo al día"}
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
              label="Bóveda"
              tone={vaultTone}
              title={statusLabel(statsData.vaultStatus)}
              detail={statsData.vaultStatus === "DESCONOCIDO" ? "Sin lectura disponible" :
                statsData.vaultStatus === "CRÍTICO" && statsData.vaultCoverage === 100 ? "Cobertura inferior al 100 %" : `Cobertura ${statsData.vaultCoverage}%`}
              tooltip={statsData.vaultStatus === "DESCONOCIDO" ? "No se pudieron verificar los importes de la bóveda." :
                <StatusDetail
                  rows={[
                    ["Depósitos", formatCurrency(statsData.vaultTotalDeposits), "text-adm-success"],
                    ["Retiros", `-${formatCurrency(statsData.vaultTotalWithdrawals)}`, "text-adm-danger"],
                    ["Bóveda neta", formatCurrency(statsData.vaultBalance)],
                  ]}
                  footer={<p className="pt-1 text-[12px]">Compara depósitos y retiros procesados con los saldos de los jugadores.</p>}
                />
              }
            />
            <AdminStatusCard
              label="Libro mayor"
              tone={ledgerTone}
              title={statusLabel(statsData.ledgerIntegrityStatus)}
              detail={ledgerUnknown ? "Conciliación no disponible" : ledgerOk ? "Sin diferencias"
                : statsData.ledgerIntegrityDiff === 0 ? "Movimientos por revisar" : `Diferencia ${formatCurrency(statsData.ledgerIntegrityDiff)}`}
              tooltip={ledgerUnknown ? "No se pudieron confirmar los totales." :
                <StatusDetail
                  rows={[
                    ["Ledger neto", formatCurrency(statsData.totalLedgerBalance)],
                    ["Saldo en wallets", formatCurrency(statsData.totalUsersBalance)],
                    ["Diferencia", formatCurrency(statsData.ledgerIntegrityDiff), ledgerOk ? "text-adm-success" : "text-adm-danger"],
                  ]}
                  footer={<p className="pt-1 text-[12px]">Un saldo neto de cero puede ocultar diferencias entre cuentas. También se verifican los asientos, las solicitudes de recarga y retiro, las transferencias y los premios.</p>}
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
          <KpiTile label="Fichas en plataforma" value={statsData.totalUsersBalance === null ? "—" : formatCompactCurrency(statsData.totalUsersBalance)} hint="saldo de jugadores" href="/admin/ledger" />
        </div>
      </section>

      <section aria-labelledby="trend-title">
        <SectionHeading id="trend-title" title="Tendencias" description={`Comparado con los ${period} días anteriores`} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
          <KpiTile label="Rake" value={metrics ? formatCompactCurrency(metrics.current.rake) : "—"} {...trend("rake")} seriesTone="accent" href="/admin/ganancias" />
          <KpiTile label="Volumen apostado" value={volume === null ? "—" : formatCompactCurrency(volume)} {...trend("volume")} hint={metrics ? undefined : "últimas 24 h"} />
          <KpiTile label="Partidas jugadas" value={metrics ? formatNumber(metrics.current.games) : "—"} {...trend("games")} href="/admin/replays" />
          <KpiTile label="Registros nuevos" value={metrics ? formatNumber(metrics.current.signups) : "—"} {...trend("signups")} href="/admin/users" />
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
            <CardHeader title="Colas" description={`Tiempo medio de resolución, ${periodHint}`} className="pb-3" />
            <MetricRow label="Depósitos" value={formatDuration(metrics?.avgDepositResolutionMinutes)} hint="de la solicitud a la decisión" />
            <MetricRow label="Retiros" value={formatDuration(metrics?.avgWithdrawalResolutionMinutes)} hint="de la solicitud a la decisión" />
            <MetricRow
              label="Depósito más antiguo"
              value={formatAge(metrics?.oldestPendingDepositAt) ?? "—"}
              tone={ageTone(metrics?.oldestPendingDepositAt)}
            />
            <MetricRow
              label="Retiro más antiguo"
              value={formatAge(metrics?.oldestPendingWithdrawalAt) ?? "—"}
              tone={ageTone(metrics?.oldestPendingWithdrawalAt)}
            />
            <MetricRow label="Rake histórico" value={totalRake === undefined ? "—" : formatCompactCurrency(totalRake)} />
          </Card>
        </div>
      </section>
    </div>
  );
}
