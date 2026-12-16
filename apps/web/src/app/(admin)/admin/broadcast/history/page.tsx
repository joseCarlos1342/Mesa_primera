"use client";

import { useEffect, useState } from "react";
import { getBroadcastHistory, type BroadcastHistoryRow } from "@/app/actions/admin-broadcast";
import { Bell, Eye, Mail, MailCheck, MailX, Settings, ShieldAlert, Sparkles, Zap } from "lucide-react";
import { Card } from "@/components/admin/ui/card";
import { EmptyState, Skeleton } from "@/components/admin/ui/empty-state";
import { PageHeader } from "@/components/admin/ui/page-header";

const TYPE_META: Record<string, { icon: typeof Sparkles; label: string }> = {
  system_announcement: { icon: Sparkles, label: "Anuncio" },
  maintenance: { icon: Settings, label: "Mantenimiento" },
  promo: { icon: Zap, label: "Promoción" },
  security: { icon: ShieldAlert, label: "Seguridad" },
};

function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "hace un momento";
  if (mins < 60) return `hace ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `hace ${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `hace ${days}d`;
}

function Stat({ icon: Icon, value, label, className }: { icon: typeof Mail; value: number; label: string; className?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-adm-fg-muted">
      <Icon className="size-3.5" aria-hidden />
      <span className={`font-mono tabular-nums ${className ?? "text-adm-fg"}`}>{value}</span> {label}
    </span>
  );
}

export default function BroadcastHistoryPage() {
  const [rows, setRows] = useState<BroadcastHistoryRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    const history = id ? getBroadcastHistory(1, id) : getBroadcastHistory(50);
    history
      .then(setRows)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div>
      <PageHeader title="Historial de broadcasts" description="Últimos 50 avisos enviados y estado de las entregas." />

      {loading ? (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((key) => <Skeleton key={key} className="h-24 rounded-xl" />)}
        </div>
      ) : failed ? (
        <p role="alert" className="text-adm-danger">No se pudo cargar el historial de avisos.</p>
      ) : rows.length === 0 ? (
        <Card><EmptyState icon={<Bell />} title="No hay broadcasts enviados todavía." /></Card>
      ) : (
        <Card className="divide-y divide-adm-line">
          {rows.map((row) => {
            const meta = TYPE_META[row.type] || TYPE_META.system_announcement;
            const Icon = meta.icon;
            return (
              <article key={row.id} className="flex items-start gap-3 px-4 py-3.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[6px] border border-adm-line-strong" title={meta.label}>
                  <Icon className="size-4 text-adm-fg-muted" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="truncate text-[14px] font-medium text-adm-fg">{row.display_reference && `${row.display_reference} · `}{row.title}</h3>
                    <span className="shrink-0 font-mono text-[12px] text-adm-fg-subtle">{relativeTime(row.created_at)}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-adm-fg-muted">{row.body}</p>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
                    <Stat icon={Mail} value={row.audience_count} label="enviados" />
                    <Stat icon={Eye} value={row.read_count} label="leídos" />
                    <Stat icon={MailCheck} value={row.push_sent_count} label="push OK" />
                    {row.push_failed_count > 0 && <Stat icon={MailX} value={row.push_failed_count} label="push fail" className="text-adm-danger" />}
                  </div>
                </div>
              </article>
            );
          })}
        </Card>
      )}
    </div>
  );
}
