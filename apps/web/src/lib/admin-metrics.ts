/** Tipos y normalización de las métricas del dashboard admin (RPC get_admin_dashboard_metrics). */

export type MetricsPeriod = 7 | 30;

export type MetricsPoint = { day: string; rake: number; volume: number; games: number; signups: number };
export type MetricsTotals = { rake: number; volume: number; games: number; signups: number };

export type AdminDashboardMetrics = {
  days: MetricsPeriod;
  series: MetricsPoint[];
  current: MetricsTotals;
  previous: MetricsTotals;
  rake24h: number;
  volume24h: number;
  totalRake: number;
  oldestPendingDepositAt: string | null;
  oldestPendingWithdrawalAt: string | null;
  avgDepositResolutionMinutes: number | null;
  avgWithdrawalResolutionMinutes: number | null;
  playersAtTables: number;
  openDisputes: number;
  openIssues: number;
  openRecoveryIncidents: number;
};

export type AdminDashboardMetricsResult =
  | { ok: true; metrics: AdminDashboardMetrics }
  | { ok: false; warning: string };

export function parseMetricsPeriod(value: unknown): MetricsPeriod {
  return value === "30" || value === 30 ? 30 : 7;
}

const toNumber = (value: unknown) => (typeof value === "number" ? value : Number(value ?? 0) || 0);
const toNullableNumber = (value: unknown) => (value === null || value === undefined ? null : toNumber(value));
const toTotals = (value: unknown): MetricsTotals => {
  const totals = (value ?? {}) as Record<string, unknown>;
  return {
    rake: toNumber(totals.rake),
    volume: toNumber(totals.volume),
    games: toNumber(totals.games),
    signups: toNumber(totals.signups),
  };
};

/** Normaliza el JSON de la RPC (bigint llega como número o texto). */
export function normalizeMetrics(raw: Record<string, unknown>, days: MetricsPeriod): AdminDashboardMetrics {
  const series = Array.isArray(raw.series) ? (raw.series as Array<Record<string, unknown>>) : [];
  return {
    days,
    series: series.map((point) => ({
      day: String(point.day),
      rake: toNumber(point.rake),
      volume: toNumber(point.volume),
      games: toNumber(point.games),
      signups: toNumber(point.signups),
    })),
    current: toTotals(raw.current),
    previous: toTotals(raw.previous),
    rake24h: toNumber(raw.rake24h),
    volume24h: toNumber(raw.volume24h),
    totalRake: toNumber(raw.totalRake),
    oldestPendingDepositAt: (raw.oldestPendingDepositAt as string | null) ?? null,
    oldestPendingWithdrawalAt: (raw.oldestPendingWithdrawalAt as string | null) ?? null,
    avgDepositResolutionMinutes: toNullableNumber(raw.avgDepositResolutionMinutes),
    avgWithdrawalResolutionMinutes: toNullableNumber(raw.avgWithdrawalResolutionMinutes),
    playersAtTables: toNumber(raw.playersAtTables),
    openDisputes: toNumber(raw.openDisputes),
    openIssues: toNumber(raw.openIssues),
    openRecoveryIncidents: toNumber(raw.openRecoveryIncidents),
  };
}
