"use server";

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
}> {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  if (!roomId) throw new Error("roomId es obligatorio");

  const token = crypto.randomUUID();
  const payload = JSON.stringify({ adminId, roomId });

  await redis.setex(`supervision:${roomId}:${token}`, TOKEN_TTL_SECONDS, payload);

  await logAdminAction(adminId, "supervision_token_generated", "room", roomId, {
    token_ttl: TOKEN_TTL_SECONDS,
  });

  return { token };
}
