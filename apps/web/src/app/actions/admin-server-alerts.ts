"use server";

import { labels, tracked } from '@/lib/tracking'
import { hasAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { z } from "zod";

export type ServerAlert = {
  display_reference?: string;
  room_reference?: string;
  game_reference?: string;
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

export async function getServerAlerts(limit = 100, id?: string): Promise<ServerAlert[]> {
  const { supabase } = await verifyAdmin();

  const query = supabase
    .from("server_alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  const { data, error } = await (id ? query.eq("id", z.uuid().parse(id)) : query);

  if (error) throw error;
  const rows = (data || []) as ServerAlert[];
  const [alerts, rooms, games] = await Promise.all([
    tracked(supabase, 'alert', rows, row => row.id),
    labels(supabase, 'room', rows.flatMap(row => row.room_id ? [row.room_id] : [])),
    labels(supabase, 'game', rows.flatMap(row => row.game_id ? [row.game_id] : [])),
  ]);
  return alerts.map(alert => ({
    ...alert,
    room_reference: rooms.get(alert.room_id ?? ''),
    game_reference: games.get(alert.game_id ?? ''),
  }));
}

export async function resolveAlert(alertId: string): Promise<string> {
  const { supabase } = await verifyAdmin();
  const { data, error } = await supabase.rpc('admin_resolve_server_alert', { p_alert_id: z.uuid().parse(alertId) });
  if (error || typeof data !== 'string' || !Number.isFinite(Date.parse(data))) {
    throw new Error('No se pudo confirmar la resolución de la alerta.');
  }
  return data;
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
