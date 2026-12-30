"use server";

import { labels, tracked } from '@/lib/tracking'
import { ensureAdminWithAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { z } from "zod";

const cursor = z.object({ id: z.uuid(), created_at: z.iso.datetime({ offset: true }) });
const filters = z.strictObject({
  query: z.string().trim().max(160).default(""),
  severity: z.enum(["all", "critical", "warning", "info"]).default("all"),
  category: z.string().min(1).max(64).default("all"),
  showResolved: z.boolean().default(false),
  before: cursor.optional(),
});

const decision = z.enum(["no_evidence", "insufficient", "investigation"]);
const receipt = z.object({
  outcome: decision,
  case_id: z.uuid().nullable(),
  resolved_at: z.iso.datetime({ offset: true }),
}).refine(row => (row.outcome === "investigation") === (row.case_id !== null));
const count = z.int().nonnegative();
const reviewSummary = z.record(
  z.enum(["all", "frequent", "full_table", "device", "one_way", "direct", "indirect"]),
  z.object({ pending: count, no_evidence: count, insufficient: count, investigation: count, unclassified: count }),
);
const alertPage = z.object({
  items: z.array(cursor.extend({
    severity: z.enum(["critical", "warning", "info"]),
    category: z.string(),
    title: z.string(),
    message: z.string().nullable(),
    metadata: z.object({ player_1: z.string().optional(), player_2: z.string().optional(), player_3: z.string().optional() }),
    room_id: z.string().nullable(),
    game_id: z.string().nullable(),
    player_id: z.string().nullable(),
    resolved: z.boolean(),
    resolved_at: z.string().nullable(),
    resolved_by: z.string().nullable(),
    review_outcome: decision.nullish(),
    review_case_id: z.uuid().nullish(),
  })).max(50),
  review_summary: reviewSummary.optional(),
  categories: z.array(z.string()),
  more: z.boolean(),
});

export type AlertFilters = z.input<typeof filters>;
export type AlertCursor = z.infer<typeof cursor>;
type ParsedPage = z.infer<typeof alertPage>;
export type ServerAlert = ParsedPage["items"][number] & {
  display_reference?: string;
  room_reference?: string;
  game_reference?: string;
};
export type AlertPage = Omit<ParsedPage, "items"> & { items: ServerAlert[] };
export type ReviewOutcome = z.infer<typeof decision>;
export type ReviewReceipt = z.infer<typeof receipt>;

export async function getServerAlerts(input: AlertFilters = {}): Promise<AlertPage> {
  const filter = filters.parse(input);
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { data, error } = await supabase.rpc("admin_alert_feed", {
    p_query: filter.query,
    p_category: filter.category,
    p_severity: filter.severity,
    p_resolved: filter.showResolved,
    p_before_at: filter.before?.created_at ?? null,
    p_before_id: filter.before?.id ?? null,
  });
  if (error) throw error;
  const page = alertPage.parse(data);
  const [items, rooms, games] = await Promise.all([
    tracked(supabase, 'alert', page.items, row => row.id),
    labels(supabase, 'room', page.items.flatMap(row => row.room_id ? [row.room_id] : [])),
    labels(supabase, 'game', page.items.flatMap(row => row.game_id ? [row.game_id] : [])),
  ]);
  return { ...page, items: items.map(row => ({
    ...row,
    room_reference: rooms.get(row.room_id ?? ''),
    game_reference: games.get(row.game_id ?? ''),
  })) };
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

export async function reviewCollusion(alertId: string, outcome: ReviewOutcome): Promise<ReviewReceipt | null> {
  const params = { p_alert_id: z.uuid().parse(alertId), p_outcome: decision.parse(outcome) };
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { data, error } = await supabase.rpc("admin_review_collusion", params);
  if (error?.code === "P0409") return null;
  const result = receipt.safeParse(data);
  if (error || !result.success || result.data.outcome !== outcome) {
    throw new Error("No se pudo confirmar la revisión.");
  }
  return result.data;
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
