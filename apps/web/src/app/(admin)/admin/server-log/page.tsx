"use client";

import { useState, useEffect, useCallback, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { getServerAlerts, resolveAlert, type ServerAlert } from "@/app/actions/admin-server-alerts";
import { createClient } from "@/utils/supabase/client";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, Search } from "lucide-react";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { Button } from "@/components/admin/ui/button";
import { Card } from "@/components/admin/ui/card";
import { EmptyState, Skeleton } from "@/components/admin/ui/empty-state";
import { Input, Select } from "@/components/admin/ui/field";
import { PageHeader } from "@/components/admin/ui/page-header";
import { cn } from "@/lib/utils";

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-adm-fg-muted", success: "text-adm-success", warning: "text-adm-warning",
  danger: "text-adm-danger", info: "text-adm-info", accent: "text-adm-accent",
};

const SEVERITY_CONFIG: Record<string, { label: string; tone: Tone; icon: typeof AlertTriangle }> = {
  critical: { label: "CRÍTICO", tone: "danger", icon: ShieldAlert },
  warning: { label: "ALERTA", tone: "warning", icon: AlertTriangle },
  info: { label: "INFO", tone: "info", icon: Info },
};

const CATEGORY_LABELS: Record<string, string> = {
  identity: "Identidad",
  settlement: "Liquidación",
  discrepancy: "Discrepancia",
  collusion: "Colusión",
  refund: "Reembolso",
  system: "Sistema",
};

export default function ServerLogPage() {
  const searchParams = useSearchParams();
  const [alerts, setAlerts] = useState<ServerAlert[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [resolutionError, setResolutionError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [showResolved, setShowResolved] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => searchParams?.get("q") || "");
  const [isPending, startTransition] = useTransition();

  const loadAlerts = useCallback(async () => {
    try {
      const data = await getServerAlerts(200);
      // Los avisos recibidos por el canal durante la consulta tienen prioridad.
      setAlerts(live => {
        const seen = new Set(live.map(row => row.id));
        return [...live, ...data.filter(row => !seen.has(row.id))].slice(0, 200);
      });
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts]);

  // Realtime subscription
  useEffect(() => {
    let current = true;
    const supabase = createClient();
    const channel = supabase
      .channel("server-alerts-realtime")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "server_alerts" },
        (payload: { new: ServerAlert }) => {
          if (!current) return;
          const row = payload.new;
          setAlerts(prev => prev.some(a => a.id === row.id) ? prev : [row, ...prev].slice(0, 200));
        }
      )
      .subscribe();

    return () => { current = false; supabase.removeChannel(channel); };
  }, []);

  const handleResolve = (alertId: string) => {
    startTransition(async () => {
      setResolutionError(false);
      try {
        const resolvedAt = await resolveAlert(alertId);
        setAlerts((prev) =>
          prev.map((a) => (a.id === alertId ? { ...a, resolved: true, resolved_at: resolvedAt } : a))
        );
      } catch {
        setResolutionError(true);
      }
    });
  };

  const filtered = alerts.filter((a) => {
    if (!showResolved && a.resolved) return false;
    if (severityFilter !== "all" && a.severity !== severityFilter) return false;
    if (categoryFilter !== "all" && a.category !== categoryFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
          a.title.toLowerCase().includes(q) ||
          (a.message || "").toLowerCase().includes(q) ||
          a.category.toLowerCase().includes(q) ||
          a.id.toLowerCase() === q ||
          (a.game_id || "").toLowerCase() === q ||
          (a.player_id || "").toLowerCase() === q
      );
    }
    return true;
  });

  const categories = [...new Set(alerts.map((a) => a.category))];

  const header = <PageHeader title="Log del servidor" description="Alertas críticas emitidas por el motor de juego en tiempo real." />;

  if (loading) {
    return (
      <div>
        {header}
        <div className="space-y-3" aria-hidden>
          {[0, 1, 2].map((key) => <Skeleton key={key} className="h-24 rounded-xl" />)}
        </div>
        <p role="status" className="mt-3 text-center text-[13px] text-adm-fg-muted">Cargando alertas del servidor...</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}
      {loadFailed && (
        <p role="alert" className="text-sm text-adm-danger">No se pudo consultar el registro. La lista puede estar incompleta.</p>
      )}
      {resolutionError && (
        <p role="alert" className="text-sm text-adm-danger">No se pudo confirmar la resolución. Vuelve a intentarlo.</p>
      )}

      <div className="flex flex-col gap-2 rounded-xl border border-adm-line bg-adm-surface p-3 lg:flex-row lg:items-center">
        <Input
          leading={<Search />}
          type="search"
          aria-label="Buscar en alertas"
          placeholder="Buscar en alertas..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="lg:w-64"
        />
        <div role="group" aria-label="Severidad" className="inline-flex w-fit rounded-[6px] border border-adm-line-strong p-0.5">
          {["all", "critical", "warning", "info"].map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={severityFilter === s}
              onClick={() => setSeverityFilter(s)}
              className={cn(
                "inline-flex h-8 items-center rounded-[4px] px-2.5 text-[12px] font-medium transition-colors lg:h-7",
                severityFilter === s ? "bg-adm-hover text-adm-fg" : "text-adm-fg-muted hover:text-adm-fg",
              )}
            >
              {s === "all" ? "Todos" : SEVERITY_CONFIG[s].label}
            </button>
          ))}
        </div>
        <Select aria-label="Categoría" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="lg:w-52">
          <option value="all">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c] || c}
            </option>
          ))}
        </Select>
        <Button size="sm" variant={showResolved ? "primary" : "secondary"} aria-pressed={showResolved} onClick={() => setShowResolved(!showResolved)} className="w-fit">
          {showResolved ? "✓ Resueltas visibles" : "Mostrar resueltas"}
        </Button>
        <span className="font-mono text-[12px] text-adm-fg-subtle lg:ml-auto">
          {filtered.length} de {alerts.length}
        </span>
      </div>

      {filtered.length === 0 ? !loadFailed && (
        <Card><EmptyState icon={<CheckCircle2 />} title={`Sin alertas${!showResolved ? " pendientes" : ""}`} /></Card>
      ) : (
        <Card className="divide-y divide-adm-line">
          {filtered.map((alert) => {
            const config = SEVERITY_CONFIG[alert.severity] || SEVERITY_CONFIG.info;
            const Icon = config.icon;
            return (
              <article key={alert.id} className={cn("flex items-start gap-3 px-4 py-3", alert.resolved && "opacity-60")}>
                <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT[config.tone])} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={config.tone}>{config.label}</Badge>
                    <Badge>{CATEGORY_LABELS[alert.category] || alert.category}</Badge>
                    <span className="font-mono text-[12px] text-adm-fg-subtle">{new Date(alert.created_at).toLocaleString("es-CO")}</span>
                  </div>
                  <h3 className="mt-1.5 text-[14px] font-medium text-adm-fg">{alert.title}</h3>
                  {alert.message && <p className="mt-0.5 break-all text-[13px] text-adm-fg-muted">{alert.message}</p>}
                  {alert.room_id && (
                    <p className="mt-1 break-all font-mono text-[12px] text-adm-fg-subtle">
                      Sala: {alert.room_id}
                      {alert.game_id ? ` • Juego: ${alert.game_id.substring(0, 8)}...` : ""}
                    </p>
                  )}
                </div>
                {alert.resolved ? (
                  <Badge tone="success" dot>Resuelta</Badge>
                ) : (
                  <Button size="sm" onClick={() => handleResolve(alert.id)} disabled={isPending}>
                    Resolver
                  </Button>
                )}
              </article>
            );
          })}
        </Card>
      )}
    </div>
  );
}
