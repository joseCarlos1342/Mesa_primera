import { AuditFilters } from "@/components/admin/AuditFilters";
import { getAuditLog } from "@/app/actions/admin-audit";
import { ScrollText, UserCog, CreditCard, Ban, Unlock, Sliders, MessageSquare, Bot } from "lucide-react";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { Card } from "@/components/admin/ui/card";
import { PageHeader } from "@/components/admin/ui/page-header";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ACTION_CONFIG: Record<string, { label: string; tone: Tone; icon: any }> = {
  deposit_approved:      { label: 'Depósito Aprobado',     tone: 'success', icon: CreditCard },
  deposit_rejected:      { label: 'Depósito Rechazado',    tone: 'danger', icon: CreditCard },
  room_command_started: { label: 'Orden de mesa iniciada', tone: 'neutral', icon: UserCog },
  room_command_unconfirmed: { label: 'Orden sin confirmar', tone: 'warning', icon: UserCog },
  room_command_rejected: { label: 'Orden rechazada', tone: 'danger', icon: UserCog },
  game_status_changed: { label: 'Estado de sala actualizado', tone: 'accent', icon: UserCog },
  player_kicked: { label: 'Jugador retirado', tone: 'warning', icon: UserCog },
  alert_resolved: { label: 'Alerta resuelta', tone: 'success', icon: UserCog },
  transaction_approved:  { label: 'Transacción Aprobada',  tone: 'success', icon: CreditCard },
  transaction_rejected:  { label: 'Transacción Rechazada', tone: 'danger', icon: CreditCard },
  withdrawal_approved:   { label: 'Retiro Aprobado',       tone: 'warning', icon: CreditCard },
  withdrawal_rejected:   { label: 'Retiro Rechazado',      tone: 'danger', icon: CreditCard },
  balance_adjusted:      { label: 'Ajuste de Saldo',       tone: 'accent', icon: Sliders },
  user_banned:           { label: 'Usuario Baneado',       tone: 'danger', icon: Ban },
  user_unbanned:         { label: 'Usuario Desbaneado',    tone: 'success', icon: Unlock },
  broadcast_sent:        { label: 'Broadcast Enviado',     tone: 'accent', icon: MessageSquare },
  support_replied:       { label: 'Soporte Respondido',    tone: 'info', icon: MessageSquare },
  settings_changed:      { label: 'Configuración Cambiada', tone: 'neutral', icon: Sliders },
}

function getActionConfig(action: string) {
  return ACTION_CONFIG[action] || {
    label: action.replace(/_/g, ' ').toUpperCase(),
    tone: 'neutral',
    icon: UserCog,
  }
}

type AuditParams = Partial<Record<'id' | 'action' | 'context' | 'dateFrom' | 'dateTo', string>>;

export default async function AdminAuditPage({ searchParams }: { searchParams?: Promise<AuditParams> }) {
  let entries: Awaited<ReturnType<typeof getAuditLog>> = [];
  let loadError: string | null = null;

  try {
    const { id, action, context, dateFrom, dateTo } = await searchParams ?? {};
    entries = await getAuditLog({ id, action, context, dateFrom, dateTo, limit: id ? 1 : 200 });
  } catch (err: any) {
    console.error("[AdminAuditPage] Error cargando audit log:", err);
    loadError = err?.message || "Error desconocido al cargar el registro de auditoría";
  }

  const header = (
    <PageHeader
      title="Registro de auditoría"
      description="Registro inmutable de todas las acciones administrativas."
      actions={<Badge dot>{entries.length} Registros</Badge>}
    />
  );

  if (loadError) {
    return (
      <div>
        <PageHeader title="Registro de auditoría" />
        <Card>
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span className="mb-4 flex size-10 items-center justify-center rounded-full border border-adm-danger/30 text-adm-danger"><ScrollText className="size-5" /></span>
            <h2 className="text-sm font-semibold text-adm-fg">Error al cargar Auditoría</h2>
            <p className="mt-1 text-[13px] text-adm-fg-muted">{loadError}</p>
          </div>
        </Card>
      </div>
    );
  }

  const formatDateTime = (iso: string) =>
    new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const actor = (entry: (typeof entries)[number]) =>
    entry.actor_kind === 'system' ? (
      <div className="min-w-0">
        <p className="flex items-center gap-1 font-medium text-adm-fg"><Bot className="size-3.5 text-adm-fg-muted" aria-hidden /> Sistema</p>
        <p className="font-mono text-[12px] text-adm-fg-subtle">{entry.actor_label || 'system'}</p>
      </div>
    ) : (
      <div className="min-w-0">
        <p className="truncate font-medium text-adm-fg">{entry.admin?.display_name || 'Admin'}</p>
        <p className="font-mono text-[12px] text-adm-fg-subtle">{entry.admin_id ? `${entry.admin_id.substring(0, 8)}...` : '—'}</p>
      </div>
    );

  const action = (entry: (typeof entries)[number]) => {
    const config = getActionConfig(entry.action);
    const Icon = config.icon;
    return (
      <Badge tone={config.tone}>
        <span className="inline-flex items-center gap-1"><Icon className="size-3" aria-hidden />{config.label}</span>
      </Badge>
    );
  };

  const target = (entry: (typeof entries)[number]) =>
    entry.target_type && entry.target_id ? (
      <div className="min-w-0">
        <p className="text-[12px] text-adm-fg-muted">{entry.target_type}</p>
        <p className="break-all font-mono text-[12px] text-adm-fg">{entry.target_id.substring(0, 12)}...</p>
      </div>
    ) : (
      <span className="text-adm-fg-subtle">—</span>
    );

  const detailValue = (key: string, value: unknown) => {
    if (key === 'outcome' && value === 'voice_pending') return 'Voz sin confirmar';
    if (key === 'outcome' && value === 'hand_cancelled') return 'Mano cancelada. Orden pendiente de revisión';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };

  const details = (entry: (typeof entries)[number]) => {
    const values = entry.details || {};
    const keys = Object.keys(values);
    const roomCommand = entry.target_type === 'room' && typeof values.commandId === 'string';
    const limit = roomCommand ? 6 : 4;
    if (keys.length === 0) return <span className="text-[12px] text-adm-fg-subtle">Sin detalles</span>;
    return (
      <dl className="space-y-0.5 text-[12px]">
        {Object.entries(values).slice(0, limit).map(([key, val]) => (
          <div key={key} className="flex gap-2">
            <dt className="shrink-0 text-adm-fg-muted">{key.replace(/_/g, ' ')}:</dt>
            <dd className="break-all font-mono text-adm-fg">{detailValue(key, val)}</dd>
          </div>
        ))}
        {keys.length > limit && <p className="text-adm-fg-subtle">+{keys.length - limit} más...</p>}
      </dl>
    );
  };

  return (
    <div>
      {header}
      <div className="mb-4"><AuditFilters /></div>
      <ResponsiveDataView
        caption="Registro de auditoría"
        columns={[
          { key: "date", header: "Fecha", render: (entry) => <span className="whitespace-nowrap font-mono text-[12px] text-adm-fg-muted">{entry.display_reference && `${entry.display_reference} · `}{formatDateTime(entry.created_at)}</span> },
          { key: "admin", header: "Actor", render: actor },
          { key: "action", header: "Acción", render: action },
          { key: "target", header: "Objetivo", render: target },
          { key: "details", header: "Detalles", render: details },
        ]}
        data={entries}
        keyExtractor={(entry) => entry.id}
        emptyMessage="No hay registros de auditoría."
        emptyIcon={<ScrollText />}
        renderCard={(entry) => (
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              {action(entry)}
              <span className="shrink-0 font-mono text-[12px] text-adm-fg-subtle">{entry.display_reference && `${entry.display_reference} · `}{formatDateTime(entry.created_at)}</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {actor(entry)}
              {target(entry)}
            </div>
            {Object.keys(entry.details || {}).length > 0 ? <div className="border-t border-adm-line pt-2">{details(entry)}</div> : null}
          </div>
        )}
      />
    </div>
  );
}
