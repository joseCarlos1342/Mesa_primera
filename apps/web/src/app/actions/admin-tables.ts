"use server";

import { tracked } from '@/lib/tracking'
import { ensureAdminWithAal2 } from './admin-guard'
import { adminPageRange } from "@/lib/admin-pagination";

import { createClient } from "@/utils/supabase/server";
import { z } from "zod";
import { isLocalSupabase } from "@/lib/security/beta-target";
import { revalidatePath } from "next/cache";
import { logAdminAction } from "./admin-audit";
import { BETA_HAND_LIMIT_CENTS, BETA_PIQUE_LIMIT_ERROR, TABLE_AMOUNT_STEP_CENTS } from "@/config/table-presets";

// ── Valid chip denominations (in centavos) ──
const VALID_CHIP_DENOMS = [100000, 200000, 500000, 1000000, 2000000, 5000000] as const;
const TABLE_NAME_MAX_LENGTH = 80;

// ── Types ───────────────────────────────────────────────────

export type TableCategory = "common" | "custom";

export type TableFinancials = {
  table_id: string;
  table_name: string;
  game_type: string;
  total_games: number;
  unique_players: number;
  total_winnings_cents: number;
  total_rake_cents: number;
  total_bets_cents: number;
  total_credits_cents: number;
  total_debits_cents: number;
  last_activity: string | null;
};

export type LobbyTable = {
  display_reference?: string;
  id: string;
  name: string;
  game_type: string;
  max_players: number;
  table_category: TableCategory;
  lobby_slot: number | null;
  min_entry_cents: number;
  min_pique_cents: number;
  disabled_chips: number[];
  sort_order: number;
};

// Ensure admin

function normalizeTableName(name: string) {
  const normalizedName = name.trim();
  if (!normalizedName) throw new Error("El nombre de la mesa es requerido.");
  if (normalizedName.length > TABLE_NAME_MAX_LENGTH) throw new Error("El nombre de la mesa es demasiado largo.");
  return normalizedName;
}

function normalizeMaxPlayers(maxPlayers: number | undefined, defaultValue = 7) {
  const normalizedMaxPlayers = maxPlayers ?? defaultValue;
  if (!Number.isInteger(normalizedMaxPlayers) || normalizedMaxPlayers < 3 || normalizedMaxPlayers > 7) {
    throw new Error("La capacidad debe estar entre 3 y 7 jugadores.");
  }
  return normalizedMaxPlayers;
}

function tableCreationError(errorCode: string | undefined, common: boolean, transport = false) {
  const code = transport ? 'transport' : typeof errorCode === 'string' && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(errorCode)
    ? errorCode
    : 'unknown';
  console.error('[admin_create_table] Error RPC', { category: common ? 'common' : 'custom', code });
  if (!transport && common && errorCode === 'P7501') {
    return new Error('La posición del lobby ya está ocupada.');
  }
  return new Error('No se pudo crear la mesa. Inténtalo de nuevo.');
}

function verifyCreatedTableId(id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('No se pudo confirmar la creación. Revisa la lista de mesas antes de repetir la operación.');
  }
}

function validateCustomTableFinancials(minEntryCents: number, minPiqueCents: number) {
  const amounts = [minEntryCents, minPiqueCents];

  if (!amounts.every(Number.isSafeInteger)) {
    throw new Error("Los montos deben ser números enteros seguros.");
  }
  if (minEntryCents <= 0) {
    throw new Error("El saldo mínimo de ingreso debe ser mayor a 0.");
  }
  if (minPiqueCents > BETA_HAND_LIMIT_CENTS) {
    throw new Error(BETA_PIQUE_LIMIT_ERROR);
  }
  if (minPiqueCents <= 0) {
    throw new Error("El pique mínimo debe ser mayor a 0.");
  }
  if (amounts.some((amount) => amount % TABLE_AMOUNT_STEP_CENTS !== 0)) {
    throw new Error("Los montos deben ser múltiplos de 1.000 fichas.");
  }
  if (minEntryCents < minPiqueCents) {
    throw new Error("El saldo mínimo debe ser mayor o igual al pique mínimo.");
  }
}

export async function getTablesList(category?: TableCategory, page?: number) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  let query = supabase
    .from("tables")
    .select(`
      id, name, min_bet, max_players, game_type, created_at,
      table_category, lobby_slot, min_entry_cents, min_pique_cents,
      disabled_chips, is_active, sort_order,
      games:games(count) 
    `)
    .order("sort_order", { ascending: true });

  if (category) {
    query = query.eq("table_category", category);
  }

  if (page !== undefined) {
    query = query.order("id", { ascending: true }).range(...adminPageRange(page));
  }
  const { data: tables, error } = await query;

  if (error) throw error;
  const numbered = await tracked(supabase, 'table', tables ?? [], t => t.id);
  return numbered.map(t => ({
    ...t,
    active_games: Array.isArray(t.games) ? (t.games[0] as any)?.count || 0 : (t.games as any)?.count || 0
  }));
}

const roomKey = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const roomOverview = z.object({
  id: roomKey, gameId: roomKey, name: z.string(),
  display_reference: z.string().optional(), table_reference: z.string().optional(),
  status: z.enum(["waiting", "playing", "paused", "review"]),
  max_players: z.number().int().positive(),
  min_bet_cents: z.number().int().nonnegative(),
  players: z.array(z.object({
    id: roomKey, display_name: z.string(), seat_number: z.number().int().positive(), status: z.string(),
  })),
});

export type AdminGameView = z.infer<typeof roomOverview>;

async function engineRequest(command: Record<string, string>) {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);
  const origin = process.env.GAME_SERVER_URL;
  const secret = process.env.INTERNAL_API_SECRET;
  if (!origin || !secret) throw new Error("Motor de mesas no configurado.");
  const endpoint = new URL("/api/internal/admin/rooms", origin);
  const local = (process.env.NODE_ENV !== "production" || isLocalSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL))
    && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.protocol !== "https:" && !(local && endpoint.protocol === "http:")) {
    throw new Error("El motor de mesas requiere HTTPS fuera del entorno local.");
  }
  const { checkDistributedRateLimit } = await import("@/utils/redis");
  const budget = await checkDistributedRateLimit(`rate_limit:admin-rooms:${adminId}`, 60, 60);
  if (!budget.success) throw new Error("No se puede procesar la solicitud en este momento.");
  const { data: ticket, error } = await supabase.rpc('admin_issue_room_command', { p_command: command });
  if (error || !z.uuid().safeParse(ticket).success) throw new Error("No se pudo autorizar la operación de mesa.");
  const response = await fetch(endpoint, {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(command.action === "list" ? 5_000 : 35_000),
    headers: { "Content-Type": "application/json", "x-internal-secret": secret, "x-room-ticket": ticket },
    body: JSON.stringify(command),
  }).catch(() => null);
  const receipt = response?.ok || response?.status === 409 ? await response.json().catch(() => null) : null;
  if (response?.status === 409 && (command.action === "close" || command.action === "kick")) {
    const partial = z.object({ ok: z.literal(false), handCancelled: z.literal(true), auditPending: z.boolean() }).safeParse(receipt);
    if (partial.success) return partial.data;
  }
  if (!response?.ok) throw new Error("Operación no confirmada. No repitas la orden sin revisar la sala y la auditoría.");
  const result = z.object({ ok: z.literal(true), complete: z.boolean().optional(), rooms: z.array(roomOverview).optional(),
    voicePending: z.boolean().optional(), auditPending: z.boolean().optional() }).safeParse(receipt);
  if (!result.success) throw new Error("Operación no confirmada. No repitas la orden sin revisar la sala y la auditoría.");
  return result.data;
}

export async function getActiveGames(options: { requireComplete?: boolean } = {}): Promise<AdminGameView[]> {
  const result = await engineRequest({ action: "list" });
  if (!result.ok || !result.rooms) throw new Error("No se recibió la lista de salas.");
  const { rooms, complete } = result;
  if (options.requireComplete && complete !== true) throw new Error("Lista de salas incompleta.");
  return rooms;
}

// La mutación ya fue confirmada. Un fallo posterior de auditoría no debe
// invitar a repetir el cambio ni dejar el panel con el estado anterior.
async function recordAppliedChange(...entry: Parameters<typeof logAdminAction>): Promise<{ success: true; warning?: string }> {
  const result: { success: true; warning?: string } = { success: true };
  try {
    await logAdminAction(...entry);
  } catch {
    result.warning = "Cambio aplicado. No se confirmó el registro de auditoría. No repitas la operación.";
  }
  revalidatePath('/admin/tables');
  revalidatePath('/lobby');
  return result;
}

async function controlRoom(target: string, action: "pause" | "resume" | "close" | "kick", playerId?: string) {
  const [roomId, gameId] = z.tuple([roomKey, roomKey]).parse(target.split(":"));
  const command: Record<string, string> = { action, roomId, gameId };
  if (action === "kick") command.playerId = roomKey.parse(playerId);
  const result = await engineRequest(command);
  revalidatePath('/admin/tables');
  if (!result.ok) {
    const pending = action === "kick" ? "la expulsión" : "el cierre de la sala";
    const audit = result.auditPending ? " El registro de auditoría está pendiente." : "";
    return { success: false, warning: `La mano fue cancelada, pero no se confirmó ${pending}.${audit} No repitas la orden. Revisa la sala y la auditoría.` };
  }
  const notices = [];
  if (result.voicePending) notices.push("No se confirmó la desconexión de voz.");
  if (result.auditPending) notices.push("El resultado final está pendiente de auditoría.");
  return notices.length
    ? { success: true, warning: `Cambio aplicado. ${notices.join(" ")} No repitas la orden.` }
    : { success: true };
}

export async function setGameStatus(target: string, status: "playing" | "paused" | "closed_by_admin") {
  const action = z.enum(["playing", "paused", "closed_by_admin"]).parse(status);
  return controlRoom(target, action === "playing" ? "resume" : action === "paused" ? "pause" : "close");
}

export async function kickPlayer(target: string, playerId: string) {
  return controlRoom(target, "kick", playerId);
}

export async function createTable(data: { name: string, max_players?: number, game_type?: string, lobby_slot?: number }) {
  const name = normalizeTableName(data.name);
  const maxPlayers = normalizeMaxPlayers(data.max_players);

  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  let result;
  try {
    result = await supabase.rpc('admin_create_table', {
      p_name: name,
      p_max_players: maxPlayers,
      p_game_type: data.game_type || 'primera_28',
      p_category: 'common',
      p_min_entry_cents: 5000000,
      p_min_pique_cents: 500000,
      p_disabled_chips: [],
      ...(data.lobby_slot == null ? {} : { p_lobby_slot: data.lobby_slot }),
    });
  } catch {
    throw tableCreationError(undefined, true, true);
  }

  if (result.error) throw tableCreationError(result.error.code, true);
  verifyCreatedTableId(result.data);

  revalidatePath('/admin/tables');
  return { success: true };
}

export async function createCustomTable(data: {
  name: string;
  max_players: number;
  min_entry_cents: number;
  min_pique_cents: number;
  disabled_chips: number[];
  game_type?: string;
}) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  // Validation
  if (!data.name || !data.name.trim()) {
    throw new Error("El nombre de la mesa es requerido.");
  }
  if (data.max_players < 3 || data.max_players > 7) {
    throw new Error("La capacidad debe estar entre 3 y 7 jugadores.");
  }
  validateCustomTableFinancials(data.min_entry_cents, data.min_pique_cents);
  normalizeTableName(data.name);
  normalizeMaxPlayers(data.max_players);
  // At least one chip denomination must remain enabled
  const enabledCount = VALID_CHIP_DENOMS.length - data.disabled_chips.filter(d => (VALID_CHIP_DENOMS as readonly number[]).includes(d)).length;
  if (enabledCount < 1) {
    throw new Error("Debe haber al menos 1 ficha habilitada.");
  }

  tablePatch.parse({ disabled_chips: data.disabled_chips });
  let result;
  try {
    result = await supabase.rpc('admin_create_table', {
      p_name: data.name.trim(),
      p_max_players: data.max_players,
      p_game_type: data.game_type || 'primera_28',
      p_category: 'custom',
      p_min_entry_cents: data.min_entry_cents,
      p_min_pique_cents: data.min_pique_cents,
      p_disabled_chips: data.disabled_chips,
    });
  } catch {
    throw tableCreationError(undefined, false, true);
  }

  if (result.error) throw tableCreationError(result.error.code, false);
  verifyCreatedTableId(result.data);

  revalidatePath('/admin/tables');
  return { success: true };
}

const tablePatch = z.object({
  name: z.string().trim().min(1).max(TABLE_NAME_MAX_LENGTH),
  max_players: z.number().int().min(3).max(7),
  min_entry_cents: z.number().int().positive(),
  min_pique_cents: z.number().int().positive(),
  disabled_chips: z.array(z.number().int()).refine(chips =>
    new Set(chips).size === chips.length && chips.length < VALID_CHIP_DENOMS.length &&
    chips.every(value => VALID_CHIP_DENOMS.some(denom => denom === value))),
  sort_order: z.number().int(),
  is_active: z.boolean(),
}).partial().strict();

export async function updateTable(tableId: string, input: z.input<typeof tablePatch>) {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);
  const data = tablePatch.parse(input);
  if (!Object.keys(data).length) throw new Error("No hay cambios.");

  // Fetch the table to check category
  const { data: table, error: fetchError } = await supabase
    .from("tables")
    .select("id, table_category, is_active, min_entry_cents, min_pique_cents")
    .eq("id", tableId)
    .single();

  if (fetchError || !table) throw new Error("Mesa no encontrada.");

  // Common tables cannot change entry/pique/chips
  if (table.table_category === 'common') {
    const forbiddenFields = ['min_entry_cents', 'min_pique_cents', 'disabled_chips'] as const;
    for (const field of forbiddenFields) {
      if (data[field] !== undefined) {
        throw new Error("No se pueden modificar los parámetros financieros de una mesa común.");
      }
    }
  }

  const isUpdatingFinancials = data.min_entry_cents !== undefined || data.min_pique_cents !== undefined;
  if (table.table_category === 'custom' && isUpdatingFinancials) {
    const minEntryCents = data.min_entry_cents ?? table.min_entry_cents;
    const minPiqueCents = data.min_pique_cents ?? table.min_pique_cents;

    if (typeof minEntryCents === 'number' && typeof minPiqueCents === 'number') {
      validateCustomTableFinancials(minEntryCents, minPiqueCents);
    }
  }

  let update = supabase.from("tables").update(data).eq("id", tableId);
  if (isUpdatingFinancials) {
    // Ambos límites forman una sola condición, aunque el operador solo cambie uno.
    update = update.match({ min_entry_cents: table.min_entry_cents, min_pique_cents: table.min_pique_cents });
  }
  const { error } = await update.select("id").single();
  if (error?.code === "PGRST116") throw new Error("La mesa cambió. Recarga sus datos y vuelve a revisar los límites.");
  if (error) throw error;

  return recordAppliedChange(adminId, 'table_updated', 'table', tableId, { fields: Object.keys(data) }, { context: 'tables' });
}

export async function toggleTableActive(tableId: string, isActive: boolean) {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  const { error, count } = await supabase
    .from("tables")
    .update({ is_active: isActive }, { count: 'exact' })
    .eq("id", tableId);

  if (error) throw error;
  if (count !== 1) throw new Error('Mesa no encontrada.');

  return recordAppliedChange(adminId, 'table_updated', 'table', tableId, { is_active: isActive }, { context: 'tables' });
}

export async function deleteTable(tableId: string) {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  // Check if there are active games for this table
  const { data: activeGames, error: lookupError } = await supabase
    .from("games")
    .select("id")
    .eq("table_id", tableId)
    .in("status", ["waiting", "in_progress"]);

  if (lookupError || !Array.isArray(activeGames)) throw new Error("No se pudo verificar si la mesa está ocupada.");
  if (activeGames.length > 0) {
    throw new Error("No se puede eliminar una mesa con juegos activos.");
  }

  const { error, count } = await supabase
    .from("tables")
    .delete({ count: 'exact' })
    .eq("id", tableId);

  if (error) throw error;
  if (count !== 1) throw new Error('Mesa no encontrada.');

  return recordAppliedChange(adminId, 'table_deleted', 'table', tableId, {}, { context: 'tables' });
}

export async function cleanupStaleGames() {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { data, error } = await supabase.rpc('admin_cleanup_waiting_games');
  if (error) throw error;
  if (!Number.isSafeInteger(data) || data < 0) throw new Error('La base no confirmó la limpieza.');
  revalidatePath('/admin/tables');
  return { success: true, cleaned: data };
}

export async function getTableFinancials(page?: number): Promise<TableFinancials[]> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  let query = supabase.rpc('get_table_financials');
  if (page !== undefined) {
    query = query
      .order("last_activity", { ascending: false, nullsFirst: false })
      .order("table_id", { ascending: true })
      .range(...adminPageRange(page));
  }
  const { data, error } = await query;

  if (error) throw error;
  return (data || []) as TableFinancials[];
}

export async function getLobbyTables(): Promise<{ common: LobbyTable[]; custom: LobbyTable[] }> {
  const supabase = await createClient();

  // Try RPC first, fall back to direct query if RPC not yet deployed
  let tables: LobbyTable[] = [];
  const { data: rpcData, error: rpcError } = await supabase.rpc('get_lobby_tables');

  if (!rpcError && rpcData) {
    tables = rpcData as LobbyTable[];
  } else {
    // Fallback: direct table query
    const { data, error } = await supabase
      .from('tables')
      .select('id, name, game_type, max_players, table_category, lobby_slot, min_entry_cents, min_pique_cents, disabled_chips, sort_order')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (error) throw error;
    tables = (data || []) as LobbyTable[];
  }

  tables = await tracked(supabase, 'table', tables, t => t.id);
  return {
    common: tables.filter(t => t.table_category === 'common'),
    custom: tables.filter(t => t.table_category === 'custom'),
  };
}
