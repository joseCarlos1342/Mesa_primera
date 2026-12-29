"use server";

import { tracked } from '@/lib/tracking'
import { adminDemoBalance } from "@/lib/admin-format";
import { sharedDeviceUsers } from "@/lib/admin-shared-devices";
import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";
import { ensureAdminWithAal2 } from "./admin-guard";

export type AdminUserView = {
  display_reference?: string;
  id: string;
  username: string;
  display_name: string;
  phone: string;
  balance_cents: number | null;
  role: string;
  is_banned: boolean;
  ban_reason: string | null;
  banned_at: string | null;
  created_at: string;
  last_login: string;
  sharesDevice: boolean;
  stats?: {
    games_played: number;
    games_won: number;
  };
};

export async function getUsersList(): Promise<AdminUserView[]> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  const readBatch = (start: number) => supabase
    .from("profiles")
    .select(`
      id, full_name, username, phone, role, is_banned, ban_reason, banned_at, created_at,
      wallets!left(balance_cents, currency),
      devices:user_devices(fingerprint),
      stats:player_stats(games_played, games_won)
    `, { count: "exact" })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(start, start + 499);

  // La base puede imponer un límite inferior al solicitado. Comparar las
  // huellas solo después de recuperar todos los perfiles, sin repetir titulares.
  const { data, error, count } = await readBatch(0);
  if (error) throw error;
  const profiles = data ?? [];
  const incomplete = () => new Error("No se pudo comprobar el directorio completo. Vuelve a intentarlo.");
  if (count == null || profiles.length > count) throw incomplete();
  while (profiles.length < count) {
    if (!profiles.length) throw incomplete();
    const next = await readBatch(profiles.length);
    if (next.error) throw next.error;
    if (next.count !== count || !next.data?.length) throw incomplete();
    profiles.push(...next.data);
  }
  if (profiles.length !== count || new Set(profiles.map(p => p.id)).size !== count) throw incomplete();

  const rows = await tracked(supabase, 'player', profiles, p => p.id);
  const shared = sharedDeviceUsers(rows.flatMap(({ id, devices }) =>
    (devices ?? []).map(({ fingerprint }) => ({ user_id: id, fingerprint }))
  ));
  return rows.map(p => {
    const stats = Array.isArray(p.stats) ? p.stats[0] : p.stats;
    return {
      id: p.id,
      display_reference: p.display_reference,
      username: p.username || '',
      display_name: p.full_name || p.username || 'Desconocido',
      phone: p.phone || p.id.split('-')[0],
      balance_cents: adminDemoBalance(Array.isArray(p.wallets) ? p.wallets[0] : p.wallets),
      role: p.role,
      is_banned: p.is_banned,
      ban_reason: p.ban_reason,
      banned_at: p.banned_at,
      created_at: p.created_at,
      last_login: p.created_at,
      sharesDevice: shared.has(p.id),
      stats: { games_played: stats?.games_played ?? 0, games_won: stats?.games_won ?? 0 },
    };
  });
}

export async function adjustUserBalance(_userId: string, _deltaCents: number, _reason: string): Promise<never> {
  throw new Error("Los ajustes de saldo están deshabilitados en Beta 1.");
}

export async function toggleBanStatus(userId: string, is_banned: boolean, ban_reason?: string) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  const { error } = await supabase.rpc("set_player_ban", {
    p_user_id: userId,
    p_banned: is_banned,
    p_reason: is_banned ? ban_reason || "Violación de términos del local." : null,
  });

  if (error) throw error;

  revalidatePath('/admin/users');
  return { success: true };
}
