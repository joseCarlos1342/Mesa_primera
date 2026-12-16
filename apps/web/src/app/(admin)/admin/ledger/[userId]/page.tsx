import { getUserLedger, getUserProfile } from "@/app/actions/admin-ledger";
import { formatAdminChips } from "@/lib/admin-format";
import { UserLedgerTable } from "@/components/admin/UserLedgerTable";
import { KpiTile } from "@/components/admin/ui/kpi";
import { PageHeader } from "@/components/admin/ui/page-header";

export default async function UserLedgerDetailPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  const [entries, profile] = await Promise.all([
    getUserLedger(userId, 200),
    getUserProfile(userId)
  ]);

  const totalCredits = entries
    .filter(e => e.direction === 'credit')
    .reduce((sum, e) => sum + e.amount_cents, 0);
  const totalDebits = entries
    .filter(e => e.direction === 'debit')
    .reduce((sum, e) => sum + e.amount_cents, 0);

  const name = profile?.full_name || profile?.username || 'Desconocido';

  return (
    <div className="space-y-8">
      <PageHeader
        title={<span className="block truncate">{name}</span>}
        description={<span className="break-all font-mono text-[12px]">ID: {profile?.display_reference ?? userId}</span>}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <KpiTile label="Saldo actual" value={formatAdminChips(profile?.balance)} />
        <KpiTile label="Total créditos" value={<span className="text-adm-success">+{formatAdminChips(totalCredits)}</span>} />
        <KpiTile label="Total débitos" value={<span className="text-adm-danger">-{formatAdminChips(totalDebits)}</span>} />
        <KpiTile label="Operaciones" value={entries.length} hint="últimas 200" />
      </div>

      <UserLedgerTable entries={entries} />
    </div>
  );
}
