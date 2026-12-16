import { getLedgerEntries, getUsersWithBalances } from "@/app/actions/admin-ledger";
import { BookOpen } from "lucide-react";
import { Card } from "@/components/admin/ui/card";
import { EmptyState } from "@/components/admin/ui/empty-state";
import { PageHeader } from "@/components/admin/ui/page-header";
import { LedgerRealtimeRefresh } from "@/components/admin/LedgerRealtimeRefresh";
import { LedgerUsersFilter, LedgerTransactionsFilter } from "@/components/admin/LedgerFilters";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AdminLedgerPage(props: { searchParams?: Promise<{ q?: string }> }) {
  const { searchParams } = props
  const { q } = (await searchParams) ?? {};
  const entryId = typeof q === 'string' ? q.trim() : '';
  let entries: Awaited<ReturnType<typeof getLedgerEntries>> = [];
  let users: Awaited<ReturnType<typeof getUsersWithBalances>> = [];
  let loadError: string | null = null;

  try {
    [entries, users] = await Promise.all([
      entryId ? getLedgerEntries(50, entryId) : getLedgerEntries(50),
      getUsersWithBalances()
    ]);
  } catch (err: any) {
    console.error("[AdminLedgerPage] Error cargando datos:", err);
    loadError = err?.message || "Error desconocido al cargar el libro mayor";
  }

  const header = (
    <PageHeader
      title="Libro mayor"
      description="Libro mayor inmutable: cada movimiento de fichas queda registrado y no se puede editar."
    />
  );

  if (loadError) {
    return (
      <div>
        {header}
        <Card>
          <EmptyState tone="danger" icon={<BookOpen />} title="Error al cargar el Libro Mayor" description={loadError} />
        </Card>
      </div>
    );
  }

  const playerCodes = new Map(users.map(user => [user.id, user.display_reference]))
  const movements = entries.map(entry => ({
    ...entry,
    player_reference: entry.user_id ? playerCodes.get(entry.user_id) : undefined,
  }))

  return (
    <div className="space-y-8">
      <LedgerRealtimeRefresh />
      {header}
      <LedgerUsersFilter users={users} />
      <LedgerTransactionsFilter key={entryId} entries={movements} initialSearch={entryId} />
    </div>
  );
}
