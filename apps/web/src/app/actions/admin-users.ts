"use server";

import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export type AdminUserView = {
  id: string;
  username: string;
  display_name: string;
  phone: string;
  balance_cents: number;
  role: string;
  is_banned: boolean;
  ban_reason: string | null;
  banned_at: string | null;
  created_at: string;
  last_login: string;
  devices: {
    id: string;
    fingerprint: string;
    is_trusted: boolean;
  }[];
  stats?: {
    games_played: number;
    games_won: number;
  };
};

async function ensureAdmin(supabase: SupabaseServerClient) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) throw new Error("No autenticado");

  const { data: userRecord } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();

  if (userRecord?.role !== "admin") throw new Error("Acceso denegado");

  try {
    const { data: aalData, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aalError || aalData?.currentLevel !== "aal2") {
      throw new Error("Se requiere autenticación multifactor");
    }
  } catch {
    throw new Error("Se requiere autenticación multifactor");
  }

  return userData.user.id;
}

export async function getUsersList(): Promise<AdminUserView[]> {
  const supabase = await createClient();
  await ensureAdmin(supabase);

  const { data: profiles, error } = await supabase
    .from("profiles")
    .select(`
      id, full_name, username, phone, role, is_banned, ban_reason, banned_at, created_at,
      wallets!left(balance_cents, currency),
      devices:user_devices(id, fingerprint, is_trusted),
      stats:player_stats(games_played, games_won)
    `)
    .order("created_at", { ascending: false });

  if (error) throw error;

  return (profiles || []).map(p => ({
    ...p,
    username: p.username || '',
    display_name: p.full_name || p.username || 'Desconocido',
    phone: p.phone || p.id.split('-')[0],
    balance_cents: p.wallets ? (Array.isArray(p.wallets) ? (p.wallets.length > 0 ? Number(p.wallets[0].balance_cents) : 0) : Number((p.wallets as any).balance_cents || 0)) : 0,
    last_login: p.created_at,
    stats: p.stats ? {
      games_played: Array.isArray(p.stats) ? (p.stats[0] as any)?.games_played || 0 : (p.stats as any).games_played || 0,
      games_won: Array.isArray(p.stats) ? (p.stats[0] as any)?.games_won || 0 : (p.stats as any).games_won || 0
    } : { games_played: 0, games_won: 0 }
  })) as AdminUserView[];
}

export async function adjustUserBalance(userId: string, deltaCents: number, reason: string, operationId: string) {
  const supabase = await createClient();
  await ensureAdmin(supabase);

  if (!Number.isSafeInteger(deltaCents)) throw new Error('Monto no válido');
  if (deltaCents === 0) throw new Error("El monto debe ser diferente de cero");
  if (!reason.trim()) throw new Error("El motivo del ajuste es obligatorio");

  if (!operationId) throw new Error("Falta la referencia de la operación.");

  const { data, error } = await supabase.rpc('admin_adjust_user_balance', {
    p_user_id: userId,
    p_delta_cents: deltaCents,
    p_operation_id: operationId,
    p_reason: reason.trim(),
  });

  if (error) throw new Error(error.message);
  if (data?.error) throw new Error(data.error);

  if (data?.success !== true || !Number.isSafeInteger(data.balance_after)) {
    throw new Error('La base no confirmó el ajuste. Consulta el libro mayor antes de repetirlo.');
  }

  revalidatePath('/admin/users');
  return { success: true, balance_after: data?.balance_after };
}

export async function toggleBanStatus(userId: string, is_banned: boolean, ban_reason?: string) {
  const supabase = await createClient();
  await ensureAdmin(supabase);

  const { error } = await supabase.rpc("set_player_ban", {
    p_user_id: userId,
    p_banned: is_banned,
    p_reason: is_banned ? ban_reason || "Violación de términos del local." : null,
  });

  if (error) throw error;

  revalidatePath('/admin/users');
  return { success: true };
}
