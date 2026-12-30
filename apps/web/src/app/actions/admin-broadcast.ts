"use server";

import { ensureAdminWithAal2 } from './admin-guard'

import { tracked } from '@/lib/tracking'
import { createClient } from "@/utils/supabase/server";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { BROADCAST_TYPES, type BroadcastInput, type BroadcastResult } from "@/lib/broadcast";

const playerNotice = z.object({
  playerId: z.string().uuid(),
  body: z.string().trim().min(1).max(1000),
});

export async function sendPlayerNotice(playerId: string, body: string) {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const parsed = playerNotice.safeParse({ playerId, body });
  if (!parsed.success) throw new Error("Mensaje o destinatario inválido.");
  // La RPC limita frecuencia y audita en la misma transacción que la bandeja.
  const { data, error } = await supabase.rpc("notify_user", {
    p_user_id: parsed.data.playerId,
    p_type: "admin_message",
    p_title: "Mensaje de administración",
    p_body: parsed.data.body,
  });
  if (error || !data) throw new Error("No se pudo confirmar el mensaje.");
  return { success: true };
}

export type BroadcastHistoryRow = {
  display_reference?: string;
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  audience_count: number;
  read_count: number;
  push_sent_count: number;
  push_failed_count: number;
};

const BROADCAST_TITLE_MAX_LENGTH = 120;
const BROADCAST_BODY_MAX_LENGTH = 5000;

function isBroadcastType(type: string): type is BroadcastInput["type"] {
  return BROADCAST_TYPES.includes(type as BroadcastInput["type"]);
}

function normalizeBroadcastInput(data: BroadcastInput): BroadcastInput {
  const title = data.title.trim();
  const body = data.body.trim();

  if (!title) throw new Error("El título es obligatorio");
  if (!body) throw new Error("El mensaje es obligatorio");
  if (title.length > BROADCAST_TITLE_MAX_LENGTH) throw new Error("El título es demasiado largo");
  if (body.length > BROADCAST_BODY_MAX_LENGTH) throw new Error("El mensaje es demasiado largo");

  return { ...data, title, body };
}

export async function sendBroadcast(data: BroadcastInput): Promise<BroadcastResult> {
  if (!isBroadcastType(data.type)) {
    throw new Error("Tipo inválido");
  }

  const input = normalizeBroadcastInput(data);

  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);
  const { data: receipt, error } = await supabase.rpc("admin_send_broadcast", {
    p_type: input.type, p_title: input.title, p_body: input.body,
  });
  if (error) throw new Error(error.message);
  if (!receipt?.broadcastId || !Number.isSafeInteger(receipt.audienceCount) || receipt.audienceCount < 1 || !receipt.createdAt) {
    throw new Error("No se pudo confirmar el envío. Revisa el historial.");
  }
  const { broadcastId, audienceCount, createdAt } = receipt;

  // Emit via game server Socket.IO (best-effort, don't block on failure)
  try {
    const gameServerUrl = process.env.GAME_SERVER_URL || "http://localhost:2567";
    const internalSecret = process.env.INTERNAL_API_SECRET;
    if (internalSecret) {
      await fetch(`${gameServerUrl}/api/internal/broadcast`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: {
          "Content-Type": "application/json",
          "x-internal-secret": internalSecret,
        },
        body: JSON.stringify({
          broadcastId,
          type: input.type,
          title: input.title,
          body: input.body,
          createdAt,
        }),
      });
    }
  } catch (err) {
    console.error("[sendBroadcast] Failed to notify game server:", err);
  }

  revalidatePath('/admin');
  revalidatePath('/admin/broadcast');

  return { success: true, broadcastId, audienceCount };
}

export async function getBroadcastHistory(limit = 50, id?: string): Promise<BroadcastHistoryRow[]> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  if (id !== undefined && !z.uuid().safeParse(id).success) return [];
  const { data, error } = await supabase.rpc("admin_broadcast_history", {
    p_limit: limit, ...(id && { p_id: id }),
  });
  if (error) throw error;
  return tracked(supabase, 'broadcast', (data ?? []) as BroadcastHistoryRow[], row => row.id);
}
