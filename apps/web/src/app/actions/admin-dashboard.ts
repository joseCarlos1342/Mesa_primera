"use server";

import { hasAal2 } from './admin-guard'

import { getActiveGames } from "./admin-tables";
import { createClient } from "@/utils/supabase/server";
import { redirect } from "next/navigation";
import { z } from "zod";

export type AdminDashboardStats = {
  activeUsers: number | null;
  totalLedgerBalance: number | null;
  totalUsersBalance: number | null;
  totalRake: number;
  fraudAccountsCount: number;
  pendingDeposits: number;
  pendingWithdrawals: number;
  activeGames: number | null;
  occupiedSeats: number | null;
  activeGamesSource: "motor" | "estimacion" | "sin_datos";
  ledgerIntegrityStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO" | "DESCONOCIDO";
  ledgerIntegrityDiff: number | null;
  volume24h: number;
  pendingSupport: number;
  pendingAlerts: number;
  vaultStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO" | "DESCONOCIDO";
  vaultCoverage: number;
  vaultBalance: number;
  vaultTotalDeposits: number;
  vaultTotalWithdrawals: number;
  warnings: string[];
  fetchedAt: string;
};

const cents = z.union([z.number(), z.string().regex(/^-?\d+$/).transform(Number)]).pipe(z.int())
const walletRows = z.array(z.object({ balance_cents: cents }))
const ledgerRows = z.array(z.object({ amount_cents: cents, direction: z.enum(["credit", "debit"]) }))

// PostgREST puede devolver una página truncada sin error. El recuento debe
// corresponder a la misma consulta que las filas que estamos sumando.
function checkedTotal<T>(result: { data: unknown; count: number | null; error: unknown },
  schema: z.ZodType<T[]>, amount: (row: T) => number) {
  const rows = schema.safeParse(result.data);
  if (result.error || !rows.success || result.count !== rows.data.length) return null;
  const total = rows.data.reduce((sum, row) => sum + BigInt(amount(row)), BigInt(0));
  return Number.isSafeInteger(Number(total)) ? Number(total) : null;
}

export async function getAdminDashboardStats(): Promise<AdminDashboardStats> {
  const supabase = await createClient();

  // Validate admin role
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) {
    redirect("/login");
  }

  const { data: userRecord } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();

  if (userRecord?.role !== "admin") {
    redirect("/dashboard");
  }
  if (!await hasAal2(supabase)) redirect("/login/admin/mfa");

  const warnings: string[] = [];

  // Fetch pending deposits count
  const { count: pendingDepositsCount } = await supabase
    .from("deposit_requests")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");

  // Fetch pending withdrawals count
  const { count: pendingWithdrawalsCount } = await supabase
    .from("withdrawal_requests")
    .select("*", { count: "exact", head: true })
    .eq("status", "pending");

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

  const users = await supabase.rpc("get_total_users_balance");
  let totalUsersBalance: number | null;
  if (!users.error && Number.isSafeInteger(users.data)) {
    totalUsersBalance = users.data;
  } else {
    warnings.push("get_total_users_balance sin lectura válida. Se consultaron las billeteras.");
    const wallets = await supabase.from("wallets").select("balance_cents", { count: "exact" });
    totalUsersBalance = checkedTotal(wallets, walletRows, row => row.balance_cents);
  }

  const ledger = await supabase.rpc("get_ledger_net_balance");
  let totalLedgerBalance: number | null;
  if (!ledger.error && Number.isSafeInteger(ledger.data)) {
    totalLedgerBalance = ledger.data;
  } else {
    warnings.push("get_ledger_net_balance sin lectura válida. Se consultaron los asientos.");
    const entries = await supabase.from("ledger").select("amount_cents, direction", { count: "exact" }).eq("status", "completed");
    totalLedgerBalance = checkedTotal(entries, ledgerRows, entry =>
      entry.direction === "credit" ? entry.amount_cents : -entry.amount_cents);
  }

  const ledgerIntegrityDiff = totalUsersBalance === null || totalLedgerBalance === null
    ? null : totalLedgerBalance - totalUsersBalance;
  const ledgerIntegrityStatus = ledgerIntegrityDiff === null ? "DESCONOCIDO"
    : ledgerIntegrityDiff === 0 ? "OPERATIVO"
    : Math.abs(ledgerIntegrityDiff) <= 100 ? "ALERTA" : "CRÍTICO";

  // Volume 24h (total amount moved in deposits + bets)
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const { data: recentLedger } = await supabase
    .from("ledger")
    .select("amount_cents")
    .gte("created_at", yesterday.toISOString());
  const volume24h = recentLedger?.reduce((acc, entry) => acc + (entry.amount_cents || 0), 0) || 0;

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

  // Total Rake (House earnings)
  const { data: rakeData } = await supabase
    .from("ledger")
    .select("amount_cents")
    .eq("type", "rake")
    .eq("status", "completed");
  
  const totalRake = rakeData?.reduce((acc, entry) => acc + (entry.amount_cents || 0), 0) || 0;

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

  // Vault Status (Bóveda: deposits vs withdrawals coverage)
  let vaultCoverage = 0;
  let vaultBalance = 0;
  let vaultTotalDeposits = 0;
  let vaultTotalWithdrawals = 0;
  let vaultStatus: AdminDashboardStats["vaultStatus"] = "DESCONOCIDO";

  const { data: vaultData, error: vaultError } = await supabase.rpc("get_vault_status");
  const receipt = z.object({
    total_deposits: z.int().nonnegative(), total_withdrawals: z.int().nonnegative(),
    vault_balance: z.int(), user_balances: z.int().nonnegative(), coverage: z.number(),
  }).safeParse(vaultData);
  if (!vaultError && receipt.success) {
    const { total_deposits, total_withdrawals, vault_balance, user_balances, coverage } = receipt.data;
    // La RPC redondea a una décima. La solvencia se decide con los centavos
    // del mismo recibo, incluso cuando un déficit pequeño se ve como 100 %.
    const denominator = BigInt(user_balances);
    const expected = user_balances === 0 ? 100 : Math.sign(vault_balance) *
      Number((BigInt(Math.abs(vault_balance)) * BigInt(1000) + denominator / BigInt(2)) / denominator) / 10;
    if (vault_balance === total_deposits - total_withdrawals && coverage === expected) {
      vaultTotalDeposits = total_deposits;
      vaultTotalWithdrawals = total_withdrawals;
      vaultBalance = vault_balance;
      vaultCoverage = coverage;
      vaultStatus = vaultBalance >= user_balances ? "ALERTA" : "CRÍTICO";
    }
  }
  if (vaultStatus === "DESCONOCIDO") warnings.push("get_vault_status sin lectura válida — estado desconocido");

  return {
    activeUsers,
    totalLedgerBalance,
    totalUsersBalance,
    totalRake,
    fraudAccountsCount: fraudUserIds.size,
    pendingDeposits: pendingDepositsCount || 0,
    pendingWithdrawals: pendingWithdrawalsCount || 0,
    activeGames,
    occupiedSeats,
    activeGamesSource,
    ledgerIntegrityStatus,
    ledgerIntegrityDiff,
    volume24h,
    pendingSupport: pendingSupportCount || 0,
    pendingAlerts: pendingAlertsCount || 0,
    vaultStatus,
    vaultCoverage,
    vaultBalance,
    vaultTotalDeposits,
    vaultTotalWithdrawals,
    warnings,
    fetchedAt: new Date().toISOString(),
  };
}
