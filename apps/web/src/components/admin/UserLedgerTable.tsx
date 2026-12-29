"use client";

import { useState, useMemo } from "react";
import { Gamepad2, Search, Users } from "lucide-react";
import { formatCurrency } from "@/utils/format";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { DirectionIcon, DirectionToggle, LedgerStatusBadge, SignedAmount } from "@/components/admin/LedgerFilters";
import { Input, Select } from "@/components/admin/ui/field";

type LedgerEntry = {
  display_reference?: string;
  id: string;
  user_id: string | null;
  amount_cents: number;
  direction: "credit" | "debit";
  balance_after_cents: number;
  type: string;
  status: string;
  reference_id: string | null;
  description: string | null;
  metadata: any;
  created_at: string;
};

const TYPE_LABELS: Record<string, string> = {
  deposit: "Depósito",
  withdrawal: "Retiro",
  win: "Ganancia",
  bet: "Apuesta",
  rake: "Comisión",
  refund: "Reembolso",
  adjustment: "Ajuste",
  transfer_in: "Transferencia (entrada)",
  transfer_out: "Transferencia (salida)",
};

const GAME_TYPES = ["win", "bet", "rake"];

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("es-CO", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function ConceptCell({ entry }: { entry: LedgerEntry }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {GAME_TYPES.includes(entry.type) ? <Gamepad2 className="size-4 shrink-0 text-adm-fg-muted" aria-label="Partida" /> : <DirectionIcon direction={entry.direction} />}
      <span className="truncate font-medium text-adm-fg">{TYPE_LABELS[entry.type] || entry.type}</span>
      <LedgerStatusBadge status={entry.status} />
    </div>
  );
}

function RoomRef({ entry }: { entry: LedgerEntry }) {
  if (entry.display_reference) return <span className="font-mono" title={entry.id}>{entry.display_reference}</span>;
  const meta = entry.metadata || {};
  if (meta.room_id) {
    return (
      <span className="block min-w-0">
        <span className="font-mono text-[12px] text-adm-fg">{String(meta.room_id).slice(0, 8)}</span>
        {meta.table_name ? <span className="block truncate text-[12px] text-adm-fg-muted">{meta.table_name}</span> : null}
      </span>
    );
  }
  if (entry.reference_id) return <span className="font-mono text-[12px] text-adm-fg-muted">{String(entry.reference_id).slice(0, 12)}…</span>;
  return <span className="text-adm-fg-subtle">—</span>;
}

function Players({ entry }: { entry: LedgerEntry }) {
  const players = entry.metadata?.players_present;
  if (!players || players.length === 0) return null;
  return (
    <span className="mt-1 flex items-center gap-1 text-[12px] text-adm-fg-muted">
      <Users className="size-3 shrink-0" aria-hidden />
      <span className="break-words">{players.map((p: any) => p.odisplayName || p.nickname).join(", ")}</span>
    </span>
  );
}

export function UserLedgerTable({ entries }: { entries: LedgerEntry[] }) {
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [directionFilter, setDirectionFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const types = useMemo(() => [...new Set(entries.map((e) => e.type))], [entries]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (typeFilter !== "all" && e.type !== typeFilter) return false;
      if (directionFilter !== "all" && e.direction !== directionFilter) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        return (
          (e.description || "").toLowerCase().includes(q) ||
          (e.reference_id || "").toLowerCase().includes(q) ||
          e.display_reference?.toLowerCase().replace("-", "") === q.replace("-", "") ||
          (e.metadata?.table_name || "").toLowerCase().includes(q) ||
          (e.metadata?.room_id || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [entries, typeFilter, directionFilter, searchQuery]);

  return (
    <ResponsiveDataView
      caption="Historial del jugador"
      columns={[
        { key: "date", header: "Fecha", render: (entry) => <span className="whitespace-nowrap text-[12px] text-adm-fg-muted">{formatDateTime(entry.created_at)}</span> },
        { key: "concept", header: "Concepto", render: (entry) => <ConceptCell entry={entry} /> },
        {
          key: "description",
          header: "Descripción",
          render: (entry) => (
            <div className="max-w-xs text-[12px] text-adm-fg-muted">
              <span className="break-words">{entry.description || "—"}</span>
              <Players entry={entry} />
            </div>
          ),
        },
        { key: "room", header: "Sala / ref.", render: (entry) => <RoomRef entry={entry} /> },
        { key: "amount", header: "Monto", align: "right", render: (entry) => <SignedAmount cents={entry.amount_cents} direction={entry.direction} /> },
        { key: "balance", header: "Saldo", align: "right", render: (entry) => <span className="font-mono tabular-nums text-adm-fg">{formatCurrency(entry.balance_after_cents)}</span> },
      ]}
      data={filtered}
      keyExtractor={(entry) => entry.id}
      emptyMessage="No hay registros que coincidan con los filtros."
      header={
        <div className="space-y-3 border-b border-adm-line p-3">
          <h3 className="px-1 text-[14px] font-semibold text-adm-fg">
            Historial ({filtered.length} de {entries.length})
          </h3>
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <Input
              leading={<Search />}
              type="search"
              aria-label="Buscar en descripción"
              placeholder="Buscar en descripción..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="md:w-64"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Select aria-label="Tipo de movimiento" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="w-auto">
                <option value="all">Todos los tipos</option>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t] || t}
                  </option>
                ))}
              </Select>
              <DirectionToggle value={directionFilter} onChange={setDirectionFilter} />
            </div>
          </div>
        </div>
      }
      renderCard={(entry) => (
        <div className="space-y-1.5">
          <div className="flex items-start justify-between gap-3">
            <ConceptCell entry={entry} />
            <SignedAmount cents={entry.amount_cents} direction={entry.direction} />
          </div>
          <div className="flex items-end justify-between gap-3 text-[12px]">
            <RoomRef entry={entry} />
            <div className="shrink-0 text-right">
              <p className="text-adm-fg-subtle">{formatDateTime(entry.created_at)}</p>
              <p className="font-mono tabular-nums text-adm-fg-muted">Saldo {formatCurrency(entry.balance_after_cents)}</p>
            </div>
          </div>
          {entry.description ? <p className="break-words text-[12px] text-adm-fg-muted">{entry.description}</p> : null}
          <Players entry={entry} />
        </div>
      )}
    />
  );
}
