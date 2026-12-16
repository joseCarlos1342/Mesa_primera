"use client";

import { useState, useMemo } from "react";
import { Search, ArrowUpRight, ArrowDownLeft } from "lucide-react";
import { formatAdminChips } from "@/lib/admin-format";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { detectIdentifier } from "@/lib/detect-identifier";
import { ResponsiveDataView } from "@/components/admin/ResponsiveDataView";
import { Badge, type Tone } from "@/components/admin/ui/badge";
import { buttonClasses } from "@/components/admin/ui/button";
import { Input, Select } from "@/components/admin/ui/field";
import { SectionHeading } from "@/components/admin/ui/page-header";
import { cn } from "@/lib/utils";

type UserWithBalance = {
  id: string;
  display_reference?: string;
  display_name: string;
  username: string | null;
  balance: number;
  total_credits: number;
  total_debits: number;
  last_activity: string | null;
};

type LedgerEntry = {
  id: string;
  display_reference?: string;
  player_reference?: string;
  game_id?: string | null;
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
  user?: { display_name: string } | null;
};

const TYPE_LABELS: Record<string, string> = {
  demo_welcome: "Bienvenida a Beta 1",
  demo_transfer: "Transferencia de fichas de Beta 1",
  demo_recharge: "Recarga gratuita de Beta 1",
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

const STATUS_LABELS: Record<string, string> = {
  completed: "Completado",
  pending: "Pendiente",
  failed: "Fallido",
};

const STATUS_TONES: Record<string, Tone> = { completed: "success", pending: "warning" };

export const ledgerTypeLabel = (type: string) => TYPE_LABELS[type] || type.replace(/_/g, " ");

export function LedgerStatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONES[status] ?? "danger"}>{STATUS_LABELS[status] || status}</Badge>;
}

export function SignedAmount({ cents, direction }: { cents: number; direction: "credit" | "debit" }) {
  return (
    <span className={cn("whitespace-nowrap font-mono tabular-nums", direction === "credit" ? "text-adm-success" : "text-adm-danger")}>
      {direction === "credit" ? "+" : "-"}
      {formatAdminChips(cents)}
    </span>
  );
}

export function DirectionIcon({ direction }: { direction: "credit" | "debit" }) {
  return direction === "credit" ? (
    <ArrowDownLeft className="size-4 shrink-0 text-adm-success" aria-label="Crédito" />
  ) : (
    <ArrowUpRight className="size-4 shrink-0 text-adm-danger" aria-label="Débito" />
  );
}

export function DirectionToggle({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div role="group" aria-label="Dirección" className="inline-flex rounded-[6px] border border-adm-line-strong p-0.5">
      {["all", "credit", "debit"].map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={value === d}
          onClick={() => onChange(d)}
          className={cn(
            "inline-flex h-8 items-center rounded-[4px] px-2.5 text-[13px] font-medium transition-colors lg:h-7",
            value === d ? "bg-adm-hover text-adm-fg" : "text-adm-fg-muted hover:text-adm-fg",
          )}
        >
          {d === "all" ? "Todos" : d === "credit" ? "Créditos" : "Débitos"}
        </button>
      ))}
    </div>
  );
}

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("es-CO", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota", hourCycle: "h23" });

export function LedgerUsersFilter({ users }: { users: UserWithBalance[] }) {
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    if (!search) return users;
    const q = search.toLowerCase();
    return users.filter(
      (u) =>
        u.display_reference?.toLowerCase().replace("-", "") === q.replace("-", "") ||
        u.display_name.toLowerCase().includes(q) ||
        (u.username || "").toLowerCase().includes(q) ||
        u.id.toLowerCase().startsWith(q)
    );
  }, [users, search]);

  const totalBalance = filtered.reduce((sum, u) => sum + u.balance, 0);
  const balanceClass = (balance: number) =>
    cn("font-mono tabular-nums", balance > 0 ? "text-adm-fg" : balance < 0 ? "text-adm-danger" : "text-adm-fg-muted");

  return (
    <section aria-labelledby="ledger-users-title">
      <SectionHeading
        id="ledger-users-title"
        title={<>Jugadores <span className="font-mono text-[13px] font-normal text-adm-fg-muted">({filtered.length})</span></>}
        description={<>Saldo total: <span className="font-mono text-adm-fg">{formatAdminChips(totalBalance)}</span></>}
      />
      <ResponsiveDataView
        caption="Saldos por jugador"
        header={
          <div className="border-b border-adm-line p-3">
            <Input
              leading={<Search />}
              type="search"
              aria-label="Buscar jugador"
              placeholder="Buscar jugador..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="md:max-w-xs"
            />
          </div>
        }
        columns={[
          {
            key: "player",
            header: "Jugador",
            render: (user) => (
              <div className="min-w-0">
                <p className="truncate font-medium text-adm-fg">{user.display_name}</p>
                <p className="font-mono text-[12px] text-adm-fg-subtle">{user.display_reference ?? user.id.substring(0, 8)}</p>
              </div>
            ),
          },
          { key: "balance", header: "Saldo", align: "right", render: (user) => <span className={balanceClass(user.balance)}>{formatAdminChips(user.balance)}</span> },
          { key: "credits", header: "Créditos", align: "right", render: (user) => <SignedAmount cents={user.total_credits} direction="credit" /> },
          { key: "debits", header: "Débitos", align: "right", render: (user) => <SignedAmount cents={user.total_debits} direction="debit" /> },
          {
            key: "activity",
            header: "Última actividad",
            render: (user) => <span className="text-[12px] text-adm-fg-muted">{user.last_activity ? formatDateTime(user.last_activity) : "Sin actividad"}</span>,
          },
          {
            key: "actions",
            header: "",
            align: "right",
            render: (user) => (
              <Link href={`/admin/ledger/${user.id}`} className={buttonClasses({ size: "sm" })}>
                Desglose
              </Link>
            ),
          },
        ]}
        data={filtered}
        keyExtractor={(user) => user.id}
        emptyMessage={search ? "No se encontraron jugadores." : "No hay usuarios registrados."}
        renderCard={(user) => (
          <Link href={`/admin/ledger/${user.id}`} aria-label={`Desglose de ${user.display_name}`} className="-m-4 block p-4 active:bg-adm-hover">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-adm-fg">{user.display_name}</p>
                {user.display_reference && <p className="font-mono text-[12px] text-adm-fg-muted">{user.display_reference}</p>}
                <p className="text-[12px] text-adm-fg-subtle">{user.last_activity ? formatDateTime(user.last_activity) : "Sin actividad"}</p>
              </div>
              <p className={cn("shrink-0 text-[15px]", balanceClass(user.balance))}>{formatAdminChips(user.balance)}</p>
            </div>
            <p className="mt-1.5 flex gap-4 text-[12px]">
              <SignedAmount cents={user.total_credits} direction="credit" />
              <SignedAmount cents={user.total_debits} direction="debit" />
            </p>
          </Link>
        )}
      />
    </section>
  );
}

export function LedgerTransactionsFilter({ entries, initialSearch = "" }: { entries: LedgerEntry[]; initialSearch?: string }) {
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [directionFilter, setDirectionFilter] = useState<string>("all");
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState(initialSearch);

  const types = useMemo(() => [...new Set(entries.map((e) => e.type))], [entries]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (typeFilter !== "all" && e.type !== typeFilter) return false;
      if (directionFilter !== "all" && e.direction !== directionFilter) return false;
      if (searchQuery) {
        const q = searchQuery.trim().toLowerCase();
        return (
          (e.user?.display_name || "").toLowerCase().includes(q) ||
          (e.description || "").toLowerCase().includes(q) ||
          (e.user_id || "").toLowerCase().startsWith(q) ||
          e.player_reference?.toLowerCase().replace("-", "") === q.replace("-", "") ||
          e.id.toLowerCase() === q || e.game_id?.toLowerCase() === q ||
          e.display_reference?.toLowerCase().replace("-", "").split("/")[0] === q.replace("-", "") ||
          e.display_reference?.toLowerCase().replace("-", "") === q.replace("-", "") ||
          (e.reference_id || "").toLowerCase() === q
        );
      }
      return true;
    });
  }, [entries, typeFilter, directionFilter, searchQuery]);

  const userCell = (entry: LedgerEntry) =>
    entry.user_id ? (
      <div className="min-w-0">
        <p className="truncate font-medium text-adm-fg">{entry.user?.display_name || "Desconocido"}</p>
        <p className="font-mono text-[12px] text-adm-fg-subtle">{entry.player_reference ?? entry.user_id.substring(0, 8)}</p>
      </div>
    ) : (
      <span className="text-[12px] text-adm-fg-muted">Sistema de Beta 1</span>
    );

  return (
    <section aria-labelledby="ledger-tx-title">
      <SectionHeading id="ledger-tx-title" title={`Transacciones (${filtered.length})`} description="Últimos 50 movimientos" />
      <ResponsiveDataView
        caption="Transacciones recientes"
        header={
          <div className="flex flex-col gap-2 border-b border-adm-line p-3 md:flex-row md:items-center">
            <Input
              leading={<Search />}
              type="search"
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                const { type, normalized } = detectIdentifier(searchQuery);
                if (!searchQuery.trim() && initialSearch) router.push('/admin/ledger');
                else if (type === 'uuid' || (type === 'reference' && /^(BIE|REC|TRF|MAN)-/.test(normalized))) {
                  router.push('/admin/ledger?q=' + encodeURIComponent(normalized));
                }
              }}
              aria-label="Buscar movimiento"
              placeholder="Buscar..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="md:w-56"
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
        }
        columns={[
          { key: "date", header: "Fecha", render: (entry) => <span className="whitespace-nowrap text-[12px] text-adm-fg-muted">{formatDateTime(entry.created_at)}</span> },
          {
            key: "type",
            header: "Movimiento",
            render: (entry) => (
              <div className="flex items-center gap-2">
                <DirectionIcon direction={entry.direction} />
                <span className="font-medium text-adm-fg">{ledgerTypeLabel(entry.type)} {entry.display_reference && <code title={entry.id}>{entry.display_reference}</code>}</span>
                <LedgerStatusBadge status={entry.status} />
              </div>
            ),
          },
          { key: "user", header: "Usuario", render: userCell },
          { key: "amount", header: "Monto", align: "right", render: (entry) => <SignedAmount cents={entry.amount_cents} direction={entry.direction} /> },
          { key: "balance", header: "Saldo resultante", align: "right", render: (entry) => <span className="font-mono tabular-nums text-adm-fg-muted">{formatAdminChips(entry.balance_after_cents)}</span> },
        ]}
        data={filtered}
        keyExtractor={(entry) => entry.id}
        emptyMessage="No hay registros que coincidan con los filtros."
        renderCard={(entry) => (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <DirectionIcon direction={entry.direction} />
              <span className="font-medium text-adm-fg">{ledgerTypeLabel(entry.type)}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {entry.display_reference && <code className="break-all" title={entry.id}>{entry.display_reference}</code>}
              <LedgerStatusBadge status={entry.status} />
              <SignedAmount cents={entry.amount_cents} direction={entry.direction} />
            </div>
            <div className="flex items-end justify-between gap-3">
              {userCell(entry)}
              <div className="shrink-0 text-right">
                <p className="text-[12px] text-adm-fg-subtle">{formatDateTime(entry.created_at)}</p>
                <p className="font-mono text-[12px] tabular-nums text-adm-fg-muted">Saldo {formatAdminChips(entry.balance_after_cents)}</p>
              </div>
            </div>
          </div>
        )}
      />
    </section>
  );
}
