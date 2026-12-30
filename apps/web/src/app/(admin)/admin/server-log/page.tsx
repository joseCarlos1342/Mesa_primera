"use client";

import { useState, useEffect, useRef, useCallback, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { getServerAlerts, resolveAlert, reviewCollusion, type AlertCursor, type AlertPage, type ReviewOutcome, type ReviewReceipt, type ServerAlert } from "@/app/actions/admin-server-alerts";
import { CaseLink, CollusionReview, ReviewSummary } from "@/components/admin/CollusionReview";
import { createClient } from "@/utils/supabase/client";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, Search, RefreshCw } from "lucide-react";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { Button, ButtonLink } from "@/components/admin/ui/button";
import { Card } from "@/components/admin/ui/card";
import { EmptyState, Skeleton } from "@/components/admin/ui/empty-state";
import { Input, Select } from "@/components/admin/ui/field";
import { PageHeader } from "@/components/admin/ui/page-header";
import { z } from "zod";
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
  notifications: "Notificaciones",
  recovery_checkpoint: "Recuperación",
};

const integrityAccounts = z.object({ player_1: z.uuid(), player_2: z.uuid(), player_3: z.uuid().optional() })
  .transform(({ player_1, player_2, player_3 }) => player_3 ? [player_1, player_2, player_3] : [player_1, player_2])
  .refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length);

function IntegrityLinks({ accounts }: { accounts: string[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {accounts.map((id, index) => (
        <ButtonLink key={id} size="sm" href={`/admin/ledger/${id}`} prefetch={false}
          className="h-auto min-h-11 lg:min-h-8 max-w-full shrink whitespace-normal py-1">
          Movimientos de cuenta {index + 1} · {id.slice(0, 8)}
        </ButtonLink>
      ))}
    </div>
  );
}

type View = {
  query: string;
  severity: ServerAlert["severity"] | "all";
  category: string;
  showResolved: boolean;
  history: AlertCursor[];
  focusId?: string;
};

function useServerAlerts(initialQuery: string, focusId?: string) {
  const [view, setView] = useState<View>({
    query: initialQuery, focusId, severity: "all", category: "all",
    showResolved: Boolean(initialQuery), history: [],
  });
  const [answer, setAnswer] = useState<{ view: View; page: AlertPage | null }>();
  const requestPage = useRef<() => void>(null);
  const refresh = useCallback(() => requestPage.current?.(), []);

  useEffect(() => {
    let current = true;
    let loading = false;
    let queued = false;
    let timer: number | undefined;
    const { history, ...filters } = view;
    const load = async () => {
      window.clearTimeout(timer);
      // Si el servidor tarda más que el intervalo entre lotes, mostrar el
      // resultado y confirmar los cambios acumulados en una sola consulta.
      if (loading) {
        queued = true;
        return;
      }
      loading = true;
      do {
        queued = false;
        try {
          const page = await getServerAlerts({
            ...filters, query: filters.focusId ? "" : filters.query, before: history.at(-1),
          });
          if (current) setAnswer({ view, page });
        } catch {
          if (current) setAnswer({ view, page: null });
        }
      } while (current && queued);
      loading = false;
    };
    requestPage.current = load;
    if (view.query && !view.focusId) timer = window.setTimeout(load, 250);
    else void load();
    return () => {
      current = false;
      requestPage.current = null;
      window.clearTimeout(timer);
    };
  }, [view]);

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    // Un barrido puede insertar cientos de registros. Confirmar la página con
    // los filtros y permisos vigentes, sin copiar metadatos del canal al panel.
    const invalidate = () => {
      if (!current || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        refresh();
      }, 300);
    };
    const supabase = createClient();
    const channel = supabase
      .channel("server-alerts-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "server_alerts" }, invalidate)
      .subscribe((status: string) => { if (status === "SUBSCRIBED") invalidate(); });
    window.addEventListener("focus", invalidate);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", invalidate);
      void supabase.removeChannel(channel);
    };
  }, [refresh]);

  const page = answer?.view === view ? answer.page : undefined;
  const filter = (patch: Partial<Omit<View, "history">>) =>
    setView(prev => ({ ...prev, ...patch, history: [] }));
  const previous = () => setView(prev => ({ ...prev, history: prev.history.slice(0, -1) }));
  const edge = page?.more ? page.items.at(-1) : undefined;
  const next = edge ? () => {
    const { id, created_at } = edge;
    setView(prev => ({ ...prev, history: [...prev.history, { id, created_at }] }));
  } : undefined;
  return { view, page, categories: answer?.page?.categories ?? [], filter, previous, next, refresh };
}

export default function ServerLogPage() {
  const params = useSearchParams();
  const focusId = params?.get("id") || undefined;
  const query = focusId ?? (params?.get("q") ?? "").slice(0, 160);
  return <ServerLog key={JSON.stringify([focusId, query])} initialQuery={query} focusId={focusId} />;
}

function ServerLog({ initialQuery, focusId }: { initialQuery: string; focusId?: string }) {
  const { view, page, categories, filter, previous, next, refresh } = useServerAlerts(initialQuery, focusId);
  const [resolutionError, setResolutionError] = useState(false);
  const [review, setReview] = useState<ReviewReceipt | null>();
  const [isPending, startTransition] = useTransition();
  const count = page?.items.length ?? 0;
  const handleResolve = (alertId: string, outcome?: ReviewOutcome) => {
    // Al reintentar, retirar el resultado anterior antes de esperar la nueva respuesta.
    setResolutionError(false);
    setReview(undefined);
    startTransition(async () => {
      try {
        if (outcome) setReview(await reviewCollusion(alertId, outcome));
        else await resolveAlert(alertId);
        refresh();
      } catch {
        setResolutionError(true);
      }
    });
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Log del servidor" description="Busca avisos del motor por texto, código, cuenta, sala o partida." />
      {page === null && (
        <p role="alert" className="text-sm text-adm-danger">No se pudo consultar el registro. Pulsa Actualizar para reintentar.</p>
      )}
      {resolutionError && (
        <p role="alert" className="text-sm text-adm-danger">No se pudo confirmar la resolución. Vuelve a intentarlo.</p>
      )}
      <div className="flex flex-col gap-2 rounded-xl border border-adm-line bg-adm-surface p-3 lg:flex-row lg:flex-wrap lg:items-center">
        <Input
          leading={<Search />}
          type="search"
          aria-label="Buscar en alertas"
          placeholder="Buscar en alertas..."
          maxLength={160}
          value={view.query}
          onChange={(e) => filter({ query: e.target.value, focusId: undefined })}
          className="min-h-11 lg:min-h-9 lg:w-64"
        />
        <div role="group" aria-label="Severidad" className="inline-flex w-fit max-w-full flex-wrap rounded-[6px] border border-adm-line-strong p-0.5">
          {(["all", "critical", "warning", "info"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={view.severity === s}
              onClick={() => filter({ severity: s })}
              className={cn(
                "inline-flex h-11 items-center rounded-[4px] px-2 text-[12px] font-medium transition-colors lg:h-8",
                view.severity === s ? "bg-adm-hover text-adm-fg" : "text-adm-fg-muted hover:text-adm-fg",
              )}
            >
              {s === "all" ? "Todos" : SEVERITY_CONFIG[s].label}
            </button>
          ))}
        </div>
        <Select aria-label="Categoría" value={view.category} onChange={(e) => filter({ category: e.target.value })} className="min-h-11 lg:min-h-9 lg:w-52">
          <option value="all">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c] || c}
            </option>
          ))}
        </Select>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={view.showResolved ? "primary" : "secondary"} aria-pressed={view.showResolved} onClick={() => filter({ showResolved: !view.showResolved })} className="min-h-11 lg:min-h-9">
            {view.showResolved ? "✓ Resueltas visibles" : "Mostrar resueltas"}
          </Button>
          <Button icon={<RefreshCw />} onClick={refresh} className="min-h-11 lg:min-h-9">Actualizar</Button>
        </div>
      </div>

      {page?.review_summary && <ReviewSummary data={page.review_summary} />}
      {review !== undefined && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-adm-fg">
          {review ? "Revisión guardada." : "El aviso ya se había revisado. Se conserva la decisión anterior."}
          {review?.case_id && <CaseLink id={review.case_id} />}
        </div>
      )}
      <nav aria-label="Páginas de alertas" className="flex flex-wrap items-center gap-2">
        <p role="status" className="mr-auto text-[13px] tabular-nums text-adm-fg-muted">
          {page === undefined && "Cargando alertas del servidor..."}
          {page && `Página ${view.history.length + 1} · ${count} ${count === 1 ? "alerta" : "alertas"}`}
        </p>
        <Button className="min-h-11 lg:min-h-9" disabled={!view.history.length} onClick={previous}>Anterior</Button>
        <Button className="min-h-11 lg:min-h-9" disabled={!next} onClick={next}>Siguiente</Button>
      </nav>
      {page === undefined && (
        <div className="space-y-3" aria-hidden>
          {[0, 1, 2].map(key => <Skeleton key={key} className="h-24 rounded-xl" />)}
        </div>
      )}
      {page && (count === 0 ? (
        <Card><EmptyState icon={<CheckCircle2 />} title={view.history.length
          ? "No quedan alertas en esta página" : view.showResolved ? "Sin alertas" : "Sin alertas pendientes"} /></Card>
      ) : (
        <Card className="divide-y divide-adm-line">
          {page.items.map((alert) => {
            const config = SEVERITY_CONFIG[alert.severity] || SEVERITY_CONFIG.info;
            const Icon = config.icon;
            const accounts = alert.category === "collusion" ? integrityAccounts.safeParse(alert.metadata) : null;
            return (
              <article key={alert.id} className="flex items-start gap-3 px-4 py-3">
                <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT[config.tone])} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={config.tone}>{config.label}</Badge>
                    <Badge>{CATEGORY_LABELS[alert.category] || alert.category}</Badge>
                    <span className="font-mono text-[12px] text-adm-fg-subtle">{new Date(alert.created_at).toLocaleString("es-CO", { timeZone: "America/Bogota", hourCycle: "h23" })}</span>
                  </div>
                  <h3 className="mt-1.5 wrap-anywhere text-[14px] font-medium text-adm-fg">
                    {alert.display_reference && <span className="mr-2 font-mono">{alert.display_reference}</span>}{alert.title}
                  </h3>
                  {alert.message && <p className="mt-0.5 wrap-anywhere text-[13px] text-adm-fg-muted">{alert.message}</p>}
                  {accounts?.success && <IntegrityLinks accounts={accounts.data} />}
                  {(alert.room_id || alert.game_id) && (
                    <p className="mt-1 break-all font-mono text-[12px] text-adm-fg-subtle">
                      {alert.room_id && `Sala: ${alert.room_reference ?? alert.room_id}`}
                      {alert.room_id && alert.game_id && " · "}
                      {alert.game_reference ?? alert.game_id?.slice(0, 8)}
                    </p>
                  )}
                  {accounts && (
                    <CollusionReview alert={alert} canInvestigate={accounts.success && (!alert.room_id || Boolean(alert.game_id))}
                      pending={isPending} onConfirm={handleResolve} />
                  )}
                </div>
                {!accounts && (alert.resolved ? (
                  <Badge tone="success" dot>Resuelta</Badge>
                ) : (
                  <Button size="sm" className="min-h-11 lg:min-h-8" onClick={() => handleResolve(alert.id)} disabled={isPending}>
                    Resolver
                  </Button>
                ))}
              </article>
            );
          })}
        </Card>
      ))}
    </div>
  );
}
