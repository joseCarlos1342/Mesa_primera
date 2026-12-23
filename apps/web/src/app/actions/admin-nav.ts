"use server";

import { verifyAdmin } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import type { AdminNavCounts } from "@/components/admin/admin-nav";

/**
 * Contadores ligeros para la navegación del admin (dos `count` con `head`).
 * Devuelve {} si no hay sesión de admin: la navegación no debe romper el layout.
 */
export async function getAdminNavCounts(): Promise<AdminNavCounts> {
  const supabase = await createClient();
  const { error } = await verifyAdmin(supabase);
  if (error) return {};

  const [support, alerts] = await Promise.all([
    supabase.from("support_tickets").select("*", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("table_help_requests").select("*", { count: "exact", head: true }).in("status", ["pending", "attending"]),
  ]);

  return {
    support: support.count ?? 0,
    alerts: alerts.count ?? 0,
  };
}
