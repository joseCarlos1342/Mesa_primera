"use server";

import { hasAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import type { AdminNavCounts } from "@/components/admin/admin-nav";

/**
 * Contadores ligeros para la navegación del admin (dos `count` con `head`).
 * Devuelve {} si no hay sesión de admin: la navegación no debe romper el layout.
 */
export async function getAdminNavCounts(): Promise<AdminNavCounts> {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData?.user) return {};

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();
  if (profile?.role !== "admin") return {};
  if (!await hasAal2(supabase)) return {};

  const [support, alerts] = await Promise.all([
    supabase.from("support_tickets").select("*", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("table_help_requests").select("*", { count: "exact", head: true }).in("status", ["pending", "attending"]),
  ]);

  return {
    support: support.count ?? 0,
    alerts: alerts.count ?? 0,
  };
}
