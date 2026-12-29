"use server";

import { findReference, normalizeReference, tracked, type Tracked } from '@/lib/tracking'
import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";
import { ensureAdminWithAal2 } from "./admin-guard";
import { z } from "zod";

const cursor = z.strictObject({ id: z.uuid(), created_at: z.iso.datetime({ offset: true }).nullable() });
const filters = z.strictObject({
  query: z.string().trim().max(160).default(""),
  sharedOnly: z.boolean().default(false),
  before: cursor.optional(),
});
const user = cursor.extend({
  username: z.string(), display_name: z.string(), phone: z.string(), role: z.enum(["player", "admin"]),
  balance_cents: z.int().nonnegative().nullable(), games_played: z.int().nonnegative(),
  is_banned: z.boolean(), ban_reason: z.string().nullable(), sharesDevice: z.boolean(),
});
const directory = z.strictObject({ items: z.array(user).max(50), more: z.boolean() })
  .refine(({ items, more }) => (!more || items.length === 50) && new Set(items.map(item => item.id)).size === items.length);

export type AdminUserView = z.infer<typeof user> & Tracked;

export async function getUsersList(input: z.input<typeof filters> = {}) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { query, sharedOnly, before } = filters.parse(input);
  const code = normalizeReference(query)
  const player = code?.startsWith('J-') ? await findReference(supabase, code) : null
  const { data, error } = await supabase.rpc("admin_user_directory", {
    p_query: player?.kind === "player" ? player.id : query,
    p_shared_only: sharedOnly,
    p_before_id: before?.id ?? null,
    p_before_at: before?.created_at ?? null,
  });
  const result = directory.safeParse(data);
  if (error || !result.success || (sharedOnly && result.data.items.some(item => !item.sharesDevice))) {
    throw new Error("No se pudo verificar el directorio");
  }
  const items = await tracked(supabase, 'player', result.data.items, row => row.id);
  return { ...result.data, items };
}

export async function adjustUserBalance(userId: string, deltaCents: number, reason: string, operationId: string) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  if (!Number.isSafeInteger(deltaCents)) throw new Error('Monto no válido');
  if (deltaCents === 0) throw new Error("El monto debe ser diferente de cero");
  if (!reason.trim()) throw new Error("El motivo del ajuste es obligatorio");

  if (typeof operationId !== 'string' || !operationId.trim()) throw new Error("Falta la referencia de la operación.");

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
  await ensureAdminWithAal2(supabase);

  const { error } = await supabase.rpc("set_player_ban", {
    p_user_id: userId,
    p_banned: is_banned,
    p_reason: is_banned ? ban_reason || "Violación de términos del local." : null,
  });

  if (error) throw error;

  revalidatePath('/admin/users');
  return { success: true };
}
