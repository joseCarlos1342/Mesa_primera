"use server";

import { hasAal2 } from './admin-guard'

import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";

import {
  normalizeMetrics,
  parseMetricsPeriod,
  type AdminDashboardMetricsResult,
} from "@/lib/admin-metrics";

export async function getAdminDashboardMetrics(period: unknown = 7): Promise<AdminDashboardMetricsResult> {
  const days = parseMetricsPeriod(period);
  const supabase = await createClient();

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) redirect("/login");

  const { data: profile } = await supabase.from("profiles").select("role").eq("id", userData.user.id).single();
  if (profile?.role !== "admin") redirect("/dashboard");
  if (!await hasAal2(supabase)) redirect("/login/admin/mfa");

  // La RPC es nueva: se tipa localmente hasta regenerar src/types/supabase.ts tras el push.
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  const { data, error } = await rpc("get_admin_dashboard_metrics", { p_days: days });

  if (error || !data || typeof data !== "object") {
    return { ok: false, warning: "get_admin_dashboard_metrics no disponible: tendencias y colas sin datos" };
  }
  return { ok: true, metrics: normalizeMetrics(data as Record<string, unknown>, days) };
}
