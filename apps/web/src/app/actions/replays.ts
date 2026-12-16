"use server";

import { labels, tracked } from "@/lib/tracking";
import { hasAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { sanitizeReplayFrames } from "@/lib/replay-sanitizer";
import { z } from "zod";

export type PlayerReplay = {
  display_reference?: string;
  room_reference?: string;
  game_id: string;
  played_at: string;
  players: { userId: string; nickname: string; cards?: string; chips?: number }[];
  net_result: number;
  total_pot: number;
  is_winner: boolean;
};

export type MesaReplaySummary = {
  display_reference?: string;
  room_id: string;
  table_name: string;
  first_played_at: string;
  last_played_at: string;
  game_count: number;
  players: { userId: string; nickname: string }[];
  total_net_result: number;
};

export type AdminReplay = {
  display_reference?: string;
  game_id: string;
  played_at: string;
  players: { userId: string; nickname: string; cards?: string; chips?: number }[];
  total_pot: number;
  total_rake: number;
  winner_id: string | null;
};

export type AdminReplaysSummary = {
  totalGamesWithReplay: number;
  totalReplayRakeCents: number;
  totalUniqueReplayPlayers: number;
};

export type ReplayDetail = {
  display_reference?: string;
  id: string;
  game_id: string;
  created_at: string;
  players: { userId: string; nickname: string; cards?: string; chips?: number }[];
  timeline: any[];
  admin_timeline: any[] | null;
  pot_breakdown: Record<string, any>;
  final_hands: Record<string, any>;
  rng_seed: string;
  /** Versión del formato de replay (v2 incluye `frames`). */
  version?: 1 | 2;
  /** Snapshots por evento para reconstrucción visual de la mesa (solo v2). */
  frames?: any[];
};

export type PlayerReplayDetail = Omit<ReplayDetail, "admin_timeline" | "rng_seed" | "final_hands"> & {
  final_hands: Record<string, { cards?: string; nickname?: string; handType?: string }>;
};

const replayFiltersSchema = z.object({
  period: z.enum(["7d", "30d", "90d", "all"]).default("7d"),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
}).refine(({ from, to }) => !from || !to || from <= to, {
  message: "El rango de fechas es inválido",
});

export type ReplayFilters = z.infer<typeof replayFiltersSchema>;

function replayDates(filters: ReplayFilters): { from: string | null; to: string | null } {
  if (filters.from || filters.to) {
    return {
      from: filters.from ? `${filters.from}T00:00:00.000Z` : null,
      to: filters.to ? `${filters.to}T23:59:59.999Z` : null,
    };
  }
  if (filters.period === "all") return { from: null, to: null };

  const days = Number.parseInt(filters.period, 10);
  const from = new Date();
  from.setUTCDate(from.getUTCDate() - days);
  return { from: from.toISOString(), to: null };
}

export type ReplayLedgerEntry = {
  display_reference?: string;
  id: string;
  user_id: string;
  type: string;
  direction: string;
  amount_cents: number;
  balance_after_cents: number;
  description: string | null;
  metadata: any;
  created_at: string;
};

// ─── Player Actions ─────────────────────────────────────────

/** Resultado cerrado de los listados de repeticiones del jugador. */
export type PlayerReplaysResult<T> =
  | { readonly ok: true; readonly rows: T[] }
  | { readonly ok: false; readonly code: "invalid_filters" | "unauthenticated" | "unavailable" };

export async function getPlayerReplays(filtersInput: ReplayFilters = { period: "7d" }): Promise<PlayerReplay[]> {
  const parsedFilters = replayFiltersSchema.safeParse(filtersInput);
  if (!parsedFilters.success) return [];
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const dates = replayDates(parsedFilters.data);
  const { data, error } = await supabase.rpc("get_player_replays", {
    p_user_id: user.id,
    p_limit: 100,
    p_from: dates.from,
    p_to: dates.to,
  });

  if (error) {
    console.error("[getPlayerReplays] Error:", error);
    return [];
  }

  return tracked(supabase, 'game', (data || []) as PlayerReplay[], r => r.game_id);
}

export async function getPlayerMesaReplays(filtersInput: ReplayFilters = { period: "7d" }): Promise<PlayerReplaysResult<MesaReplaySummary>> {
  const parsedFilters = replayFiltersSchema.safeParse(filtersInput);
  if (!parsedFilters.success) return { ok: false, code: "invalid_filters" };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, code: "unauthenticated" };

  const dates = replayDates(parsedFilters.data);
  const { data, error } = await supabase.rpc("get_player_replays_by_mesa", {
    p_user_id: user.id,
    p_limit: 100,
    p_from: dates.from,
    p_to: dates.to,
  });

  if (error || !Array.isArray(data)) {
    if (error) console.error("[getPlayerMesaReplays] Error:", error);
    return { ok: false, code: "unavailable" };
  }

  return { ok: true, rows: await tracked(supabase, 'room', data as MesaReplaySummary[], r => r.room_id) };
}

export async function getPlayerReplaysForRoom(roomId: string, filtersInput: ReplayFilters = { period: "7d" }): Promise<PlayerReplaysResult<PlayerReplay>> {
  const parsedFilters = replayFiltersSchema.safeParse(filtersInput);
  if (!parsedFilters.success) return { ok: false, code: "invalid_filters" };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, code: "unauthenticated" };

  const dates = replayDates(parsedFilters.data);
  const { data, error } = await supabase.rpc("get_player_replays_for_room", {
    p_user_id: user.id,
    p_room_id: roomId,
    p_limit: 100,
    p_from: dates.from,
    p_to: dates.to,
  });

  if (error || !Array.isArray(data)) {
    if (error) console.error("[getPlayerReplaysForRoom] Error:", error);
    return { ok: false, code: "unavailable" };
  }

  const [games, rooms] = await Promise.all([
    tracked(supabase, 'game', data as PlayerReplay[], r => r.game_id),
    labels(supabase, 'room', [roomId]),
  ]);
  return { ok: true, rows: games.map(row => ({ ...row, room_reference: rooms.get(roomId) })) };
}

export async function getPlayerReplayDetail(gameId: string): Promise<PlayerReplayDetail | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data, error } = await supabase.rpc("get_player_replay_detail", { p_game_id: gameId });
  const raw = Array.isArray(data) ? data[0] : null;

  if (error || !raw) {
    console.error("[getPlayerReplayDetail] Error:", error);
    return null;
  }

  const [detail] = await tracked(supabase, 'game', [raw as PlayerReplayDetail], r => r.game_id);
  // La RPC confirma participación y partida finalizada antes de acceder con
  // service_role. Solo en este contexto se muestran las manos registradas.
  const stored = await fetchStoredReplayFrames(gameId);
  if (stored) {
    return { ...(detail as PlayerReplayDetail), version: stored.version, frames: sanitizeReplayFrames(stored.frames, user.id, { completedReplay: true }) };
  }

  const fsDetail = await fetchReplayFromGameServer(gameId, user.id);
  if (fsDetail?.frames?.length) {
    return { ...(detail as PlayerReplayDetail), version: fsDetail.version, frames: fsDetail.frames };
  }
  return detail as PlayerReplayDetail;
}

/** Frames v2 guardados en `game_replay_frames` (solo service_role). */
async function fetchStoredReplayFrames(gameId: string): Promise<{ version: 1 | 2; frames: any[] } | null> {
  try {
    const { createAdminClient } = await import("@/utils/supabase/server");
    const admin = await createAdminClient({ isolated: true });
    const { data, error } = await admin
      .from("game_replay_frames")
      .select("version, frames")
      .eq("game_id", gameId)
      .maybeSingle();
    if (error || !data || !Array.isArray(data.frames) || data.frames.length === 0) return null;
    return { version: data.version === 1 ? 1 : 2, frames: data.frames as any[] };
  } catch (e) {
    console.error("[fetchStoredReplayFrames] Error:", e);
    return null;
  }
}

export const getReplayDetail = getPlayerReplayDetail;

/**
 * Fallback: obtener replay desde el API del game server (filesystem VPS)
 * cuando Supabase no tiene el registro.
 */
async function fetchReplayFromGameServer(gameId: string, userId?: string): Promise<ReplayDetail | null> {
  const gameServerUrl = process.env.GAME_SERVER_URL;
  const secret = process.env.INTERNAL_API_SECRET;
  if (!gameServerUrl || !secret) return null;

  try {
    const res = await fetch(`${gameServerUrl}/api/replays/${gameId}`, {
      next: { revalidate: 60 },
      headers: { "x-internal-secret": secret },
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.ok || !json.data) return null;
    const d = json.data;
    return {
      id: d.game_id,
      game_id: d.game_id,
      created_at: d.created_at,
      players: d.players,
      timeline: d.timeline,
      admin_timeline: d.admin_timeline,
      pot_breakdown: d.pot_breakdown,
      final_hands: d.final_hands,
      rng_seed: d.rng_seed,
      version: d.version,
      frames: userId ? sanitizeReplayFrames(d.frames, userId, { completedReplay: true }) : d.frames,
    } as ReplayDetail;
  } catch (e) {
    console.error("[fetchReplayFromGameServer] Error:", e);
    return null;
  }
}

// ─── Admin Actions ──────────────────────────────────────────

async function verifyAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("No autenticado");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin") throw new Error("No autorizado");
  if (!await hasAal2(supabase)) throw new Error('Se requiere autenticación multifactor')
  return supabase;
}

export async function getAllReplays(limit = 50, offset = 0): Promise<AdminReplay[]> {
  const supabase = await verifyAdmin();

  const { data, error } = await supabase.rpc("get_admin_replays", {
    p_limit: limit,
    p_offset: offset,
  });

  if (error) {
    console.error("[getAllReplays] Error:", error);
    return [];
  }

  return tracked(supabase, 'game', (data || []) as AdminReplay[], r => r.game_id);
}

export async function getAdminReplaysSummary(): Promise<AdminReplaysSummary | null> {
  const supabase = await verifyAdmin();
  const { data, error } = await supabase.rpc("get_admin_replays_summary");
  if (error || !Array.isArray(data) || !data[0]) return null;

  const summary = data[0] as {
    total_games_with_replay?: string | number;
    total_replay_rake_cents?: string | number;
    total_unique_replay_players?: string | number;
  };

  return {
    totalGamesWithReplay: Number(summary.total_games_with_replay ?? 0),
    totalReplayRakeCents: Number(summary.total_replay_rake_cents ?? 0),
    totalUniqueReplayPlayers: Number(summary.total_unique_replay_players ?? 0),
  };
}

export async function getAdminReplayDetail(gameId: string): Promise<{ replay: ReplayDetail | null; ledger: ReplayLedgerEntry[] }> {
  const supabase = await verifyAdmin();

  const [replayRes, ledgerRes] = await Promise.all([
    supabase.rpc("get_admin_replay_detail", { p_game_id: gameId }),
    supabase.rpc("get_replay_ledger", { p_game_id: gameId }),
  ]);

  if (replayRes.error) {
    console.error("[getAdminReplayDetail] Replay error:", replayRes.error);
  }
  if (ledgerRes.error) {
    console.error("[getAdminReplayDetail] Ledger error:", ledgerRes.error);
  }

  // Hidratar frames/version desde el game server (filesystem VPS)
  let replay: ReplayDetail | null = (Array.isArray(replayRes.data) ? replayRes.data[0] : null) as ReplayDetail | null;
  if (replay) {
    replay = (await tracked(supabase, 'game', [replay], r => r.game_id))[0]!;
    const stored = await fetchStoredReplayFrames(gameId);
    const fsDetail = stored ? null : await fetchReplayFromGameServer(gameId);
    if (stored) {
      replay = { ...replay, version: stored.version, frames: stored.frames };
    } else if (fsDetail?.frames?.length) {
      replay = { ...replay, version: fsDetail.version, frames: fsDetail.frames };
    }
  }

  return {
    replay,
    ledger: await tracked(supabase, 'ledger', (ledgerRes.data || []) as ReplayLedgerEntry[], row => row.id),
  };
}
