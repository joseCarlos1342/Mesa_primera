"use server";

import { ensureAdminWithAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { z } from "zod";

export type ServerAlert = {
  id: string;
  severity: "critical" | "warning" | "info";
  category: string;
  title: string;
  message: string | null;
  metadata: Record<string, any>;
  room_id: string | null;
  game_id: string | null;
  player_id: string | null;
  resolved: boolean;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
};

export async function getServerAlerts(limit = 100): Promise<ServerAlert[]> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  const { data, error } = await supabase
    .from("server_alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data || []) as ServerAlert[];
}

export async function resolveAlert(alertId: string): Promise<string> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { data, error } = await supabase.rpc('admin_resolve_server_alert', { p_alert_id: z.uuid().parse(alertId) });
  if (error || typeof data !== 'string' || !Number.isFinite(Date.parse(data))) {
    throw new Error('No se pudo confirmar la resolución de la alerta.');
  }
  return data;
}

export async function getUnresolvedAlertCount(): Promise<number> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  const { count, error } = await supabase
    .from("server_alerts")
    .select("*", { count: "exact", head: true })
    .eq("resolved", false);

  if (error) throw error;
  return count || 0;
}
