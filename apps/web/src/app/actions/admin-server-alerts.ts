"use server";

import { hasAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { logAdminAction } from "./admin-audit";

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

async function verifyAdmin() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData?.user) throw new Error("No autenticado");

  const { data: userRecord } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .single();

  if (userRecord?.role !== "admin") throw new Error("Acceso denegado");
  if (!await hasAal2(supabase)) throw new Error('Se requiere autenticación multifactor')
  return { supabase, userId: userData.user.id };
}

export async function getServerAlerts(limit = 100): Promise<ServerAlert[]> {
  const { supabase } = await verifyAdmin();

  const { data, error } = await supabase
    .from("server_alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data || []) as ServerAlert[];
}

export async function resolveAlert(alertId: string): Promise<void> {
  const { supabase, userId } = await verifyAdmin();

  const { error, count } = await supabase
    .from("server_alerts")
    .update({ resolved: true, resolved_at: new Date().toISOString(), resolved_by: userId }, { count: 'exact' })
    .eq("id", alertId)
    .eq("resolved", false);

  if (error) throw error;

  if (count !== 1) throw new Error('La alerta ya se resolvió o no está disponible.');
  await logAdminAction(userId, 'alert_resolved', 'server_alert', alertId, {}, { context: 'alerts' });
}

export async function getUnresolvedAlertCount(): Promise<number> {
  const { supabase } = await verifyAdmin();

  const { count, error } = await supabase
    .from("server_alerts")
    .select("*", { count: "exact", head: true })
    .eq("resolved", false);

  if (error) throw error;
  return count || 0;
}
