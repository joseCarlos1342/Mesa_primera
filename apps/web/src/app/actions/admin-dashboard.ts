"use server";

import { getActiveGames } from "./admin-tables";
import { createClient } from "@/utils/supabase/server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { hasAal2 } from "./admin-guard";

const count = z.int().nonnegative();
const reviewCounts = z.strictObject({
  accounts: count, checked: count,
  ledger_entries: count, checked_entries: count,
  invalid_accounts: count, invalid_entries: count, invalid_credits: count,
  invalid_transfers: count, invalid_games: count,
});

const ledgerReport = reviewCounts.extend({
  wallet_cents: count, ledger_cents: z.int(), difference_cents: z.int(),
}).refine(report =>
  report.checked <= report.accounts && report.checked_entries <= report.ledger_entries
  && report.invalid_accounts <= report.accounts && report.invalid_entries <= report.ledger_entries
  && report.invalid_credits <= report.ledger_entries
  && report.difference_cents === report.ledger_cents - report.wallet_cents
  && (report.accounts > 0 || (report.ledger_entries === 0 && report.wallet_cents === 0))
  && (report.ledger_entries > 0 || report.ledger_cents === 0)
);

async function readLedgerReport(supabase: Awaited<ReturnType<typeof createClient>>) {
  try {
    const { data, error } = await supabase.rpc("beta_reconcile_ledger");
    if (error) return null;
    const parsed = ledgerReport.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type AdminDashboardStats = {
  activeUsers: number | null;
  totalLedgerBalance: number | null;
  totalUsersBalance: number | null;
  fraudAccountsCount: number;
  activeGames: number | null;
  occupiedSeats: number | null;
  activeGamesSource: "motor" | "estimacion" | "sin_datos";
  ledgerIntegrityStatus: "OPERATIVO" | "INCOMPLETO" | "CRÍTICO";
  ledgerIntegrityDiff: number | null;
  ledgerReview: z.infer<typeof reviewCounts> | null;
  pendingSupport: number;
  pendingAlerts: number;
  warnings: string[];
  fetchedAt: string;
};

export async function getAdminDashboardStats(): Promise<AdminDashboardStats> {
  const supabase = await createClient();

  // Validate admin role
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) {
    redirect("/login");
  }

  const { data: userRecord, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();

  if (profileError || userRecord?.role !== "admin") {
    redirect("/dashboard");
  }

  if (!await hasAal2(supabase)) redirect("/login/admin/mfa");

  const warnings: string[] = [];

  // Fetch active users (via RPC from auth.users)
  const { data: activeUsersCount, error: activeUsersError } = await supabase
    .rpc("get_active_users_count");
  const activeUsers = !activeUsersError && Number.isSafeInteger(activeUsersCount) && activeUsersCount >= 0
    ? activeUsersCount
    : null;

  // Usar la misma consulta protegida de Mesas. Los espectadores no ocupan asiento.
  let activeGames: number | null = null;
  let occupiedSeats: number | null = null;
  let activeGamesSource: AdminDashboardStats["activeGamesSource"] = "sin_datos";
  try {
    const rooms = await getActiveGames({ requireComplete: true });
    activeGames = rooms.filter(room => room.players.length > 0).length;
    occupiedSeats = rooms.reduce((total, room) => total + room.players.length, 0);
    activeGamesSource = "motor";
  } catch {
    try {
      const { count, error } = await supabase
        .from("games")
        .select("id", { count: "exact", head: true })
        .in("status", ["waiting", "in_progress"])
        .gte("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
      if (!error && count !== null && Number.isSafeInteger(count) && count >= 0) {
        activeGames = count;
        activeGamesSource = "estimacion";
      }
    } catch {
      // Mantener el resto del panel disponible si tampoco se pudo consultar la base.
    }
    warnings.push(activeGames === null
      ? "No se pudo confirmar el número de mesas en curso."
      : "El recuento de mesas es una estimación basada en las partidas abiertas de las últimas 24 horas.");
  }

  // Un único corte de la base. Si falta cobertura, solo se muestran los contadores.
  const report = await readLedgerReport(supabase);
  let ledgerReview: AdminDashboardStats["ledgerReview"] = null;
  let ledgerIntegrityStatus: AdminDashboardStats["ledgerIntegrityStatus"] = "INCOMPLETO";
  let ledgerIntegrityDiff = null;
  let totalUsersBalance = null;
  let totalLedgerBalance = null;
  if (report) {
    const { wallet_cents, ledger_cents, difference_cents, ...counts } = report;
    ledgerReview = counts;
    if (counts.checked === counts.accounts && counts.checked_entries === counts.ledger_entries) {
      totalUsersBalance = wallet_cents;
      totalLedgerBalance = ledger_cents;
      ledgerIntegrityDiff = difference_cents;
      const invalid = counts.invalid_accounts || counts.invalid_entries || counts.invalid_credits
        || counts.invalid_transfers || counts.invalid_games;
      ledgerIntegrityStatus = difference_cents !== 0 || invalid ? "CRÍTICO" : "OPERATIVO";
    }
  }
  if (ledgerIntegrityStatus === "INCOMPLETO") {
    warnings.push("Conciliación incompleta. No se pudieron verificar todos los saldos y movimientos.");
  }

  // Pending support tickets visible to admins on the support board.
  const { count: pendingSupportCount } = await supabase
    .from("support_tickets")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");

  // Pending table help requests ("Llamar al Admin")
  const { count: pendingAlertsCount } = await supabase
    .from('table_help_requests')
    .select('*', { count: 'exact', head: true })
    .in('status', ['pending', 'attending']);

  // Fraud Detection Count (Users sharing fingerprints)
  const { data: allDevices } = await supabase
    .from("user_devices")
    .select("fingerprint, user_id");
  
  const fingerprintMap = new Map<string, Set<string>>();
  allDevices?.forEach(d => {
    if (d.fingerprint) {
      if (!fingerprintMap.has(d.fingerprint)) fingerprintMap.set(d.fingerprint, new Set());
      fingerprintMap.get(d.fingerprint)!.add(d.user_id);
    }
  });

  const fraudUserIds = new Set<string>();
  fingerprintMap.forEach(users => {
    if (users.size > 1) {
      users.forEach(uid => fraudUserIds.add(uid));
    }
  });

  return {
    activeUsers,
    totalLedgerBalance,
    totalUsersBalance,
    fraudAccountsCount: fraudUserIds.size,
    activeGames,
    occupiedSeats,
    activeGamesSource,
    ledgerIntegrityStatus,
    ledgerIntegrityDiff,
    ledgerReview,
    pendingSupport: pendingSupportCount || 0,
    pendingAlerts: pendingAlertsCount || 0,
    warnings,
    fetchedAt: new Date().toISOString(),
  };
}
