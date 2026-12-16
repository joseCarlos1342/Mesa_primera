"use server";

import { labels } from "@/lib/tracking";
import { createClient } from "@/utils/supabase/server";
import { redis } from "@/utils/redis";
import { logAdminAction } from "./admin-audit";
import { ensureAdminWithAal2 } from "./admin-guard";

const TOKEN_TTL_SECONDS = 60; // 1 minute — just enough for the client to connect

/**
 * Genera un token de supervisión de corta vida para que el admin
 * pueda unirse como espectador a una sala específica de Colyseus.
 * El token se almacena en Redis con TTL de 60 segundos.
 */
export async function generateSupervisionToken(roomId: string): Promise<{
  token: string;
  display_reference?: string;
}> {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  if (!roomId) throw new Error("roomId es obligatorio");
  if (typeof roomId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(roomId)) {
    throw new Error("Identificador de sala no válido.");
  }

  const code = (await labels(supabase, 'room', [roomId])).get(roomId);
  const token = crypto.randomUUID();
  const payload = JSON.stringify({ adminId, roomId });

  const reserved = await redis.setex(`supervision:${roomId}:${token}`, TOKEN_TTL_SECONDS, payload);

  if (reserved !== "OK") throw new Error("No se pudo confirmar la supervisión de la sala.");

  await logAdminAction(adminId, "supervision_token_generated", "room", roomId, {
    token_ttl: TOKEN_TTL_SECONDS,
  });

  return { token, ...(code && { display_reference: code }) };
}
