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
  totalRake: number | null;
  fraudAccountsCount: number | null;
  pendingDeposits: number;
  pendingWithdrawals: number;
  activeGames: number | null;
  occupiedSeats: number | null;
  activeGamesSource: "motor" | "estimacion" | "sin_datos";
  ledgerIntegrityStatus: "OPERATIVO" | "ALERTA" | "CRÍTICO" | "DESCONOCIDO";
  ledgerIntegrityDiff: number | null;
  volume24h: number | null;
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

const count = z.int().nonnegative();
const snapshotSchema = z.strictObject({
  accounts: count, checked: count, ledger_entries: count, checked_entries: count,
  invalid_accounts: count, invalid_entries: count, invalid_requests: count, invalid_transfers: count, invalid_games: count,
  wallet_cents: count, ledger_cents: z.int(), difference_cents: z.int(),
  rake_cents: count, volume_24h_cents: count,
}).refine(row =>
  row.checked === row.accounts && row.checked_entries === row.ledger_entries &&
  row.invalid_accounts <= row.accounts && row.invalid_entries <= row.ledger_entries &&
  row.ledger_cents - row.wallet_cents === row.difference_cents &&
  (row.accounts > 0 || (row.ledger_entries === 0 && row.wallet_cents === 0)) &&
  (row.ledger_entries > 0 || (row.ledger_cents === 0 && row.rake_cents === 0 && row.volume_24h_cents === 0))
);

// Dos lecturas separadas pueden quedar a ambos lados de un depósito.
// La RPC compara todas las cuentas en la misma instantánea de PostgreSQL.
async function readSnapshot(supabase: Awaited<ReturnType<typeof createClient>>) {
  try {
    const { data, error } = await supabase.rpc("commercial_ledger_snapshot");
    const result = snapshotSchema.safeParse(data);
    return !error && result.success ? result.data : null;
  } catch {
    return null;
  }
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

  const snapshot = await readSnapshot(supabase);
  const totalUsersBalance = snapshot?.wallet_cents ?? null;
  const totalLedgerBalance = snapshot?.ledger_cents ?? null;
  const totalRake = snapshot?.rake_cents ?? null;
  const volume24h = snapshot?.volume_24h_cents ?? null;
  const ledgerIntegrityDiff = snapshot?.difference_cents ?? null;
  let ledgerIntegrityStatus: AdminDashboardStats["ledgerIntegrityStatus"] = "DESCONOCIDO";
  if (!snapshot) {
    warnings.push("Conciliación no disponible. No se pudo verificar el libro mayor completo.");
  } else {
    const { invalid_accounts, invalid_entries, invalid_requests, invalid_transfers, invalid_games, difference_cents } = snapshot;
    const invalidOperations = invalid_entries > 0 || invalid_requests > 0 || invalid_transfers > 0 || invalid_games > 0;
    if (invalidOperations || invalid_accounts > 0 || difference_cents !== 0) {
      const smallDifference = Math.abs(difference_cents) > 0 && Math.abs(difference_cents) <= 100;
      ledgerIntegrityStatus = smallDifference && invalid_accounts <= 1 && !invalidOperations ? "ALERTA" : "CRÍTICO";
      warnings.push(`Revisa la conciliación. Cuentas afectadas (${invalid_accounts}), asientos (${invalid_entries}), recargas y retiros (${invalid_requests}), transferencias (${invalid_transfers}) y partidas (${invalid_games}).`);
    } else {
      ledgerIntegrityStatus = "OPERATIVO";
    }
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

  // El directorio y este contador usan los mismos titulares, sin descargar huellas.
  let fraudAccountsCount: number | null = null;
  try {
    const { data, error } = await supabase.rpc("admin_shared_device_count");
    if (!error && Number.isSafeInteger(data) && data >= 0) fraudAccountsCount = data;
  } catch {
    // Mantener el resto del panel si no llega la respuesta.
  }
  if (fraudAccountsCount === null) warnings.push("No se pudo verificar el recuento de cuentas con dispositivo compartido.");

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
  if (vaultStatus === "DESCONOCIDO") warnings.push("No se pudo confirmar la cobertura de la bóveda.");

  return {
    activeUsers,
    totalLedgerBalance,
    totalUsersBalance,
    totalRake,
    fraudAccountsCount,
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
