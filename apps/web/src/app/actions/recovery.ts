"use server";

import { createClient } from "@/utils/supabase/server";
import { z } from "zod";

const roomIdSchema = z.string().trim().min(1).max(128);
const recoveryResultSchema = z.object({
  status: z.enum(["recovery_pending", "resumed"]),
  recovered_room_id: z.string().trim().min(1).max(128),
  recovery_deadline_at: z.string().datetime({ offset: true }),
});

export type RecoveredRoom = {
  status: "recovery_pending" | "resumed";
  recoveredRoomId: string;
  deadline: string;
};

const receiptSchema = z.object({
  status: z.literal("cancelled_crash"),
  refund_cents: z.number().int().positive().nullable(),
});

export type RecoveryReceipt = { refundCents: number | null };

/** Una consulta sin confirmación nunca equivale a una devolución. */
export async function readRecoveryReceipt(room: string, expectedUser: string): Promise<RecoveryReceipt | null> {
  const roomId = roomIdSchema.safeParse(room);
  if (!roomId.success || !z.uuid().safeParse(expectedUser).success) return null;
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || user?.id !== expectedUser) return null;

    const { data, error } = await supabase.rpc("read_my_recovery_receipt", { p_room_id: roomId.data });
    if (error || !Array.isArray(data) || data.length !== 1) return null;
    const receipt = receiptSchema.safeParse(data[0]);
    return receipt.success ? { refundCents: receipt.data.refund_cents } : null;
  } catch {
    return null;
  }
}

export async function resolveRecoveredRoom(roomIdInput: string): Promise<RecoveredRoom | null> {
  const roomId = roomIdSchema.safeParse(roomIdInput);
  if (!roomId.success) return null;

  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return null;

  const { data, error } = await supabase.rpc("resolve_player_recovery_room", {
    p_original_room_id: roomId.data,
  });
  if (error || !Array.isArray(data)) return null;

  const result = recoveryResultSchema.safeParse(data[0]);
  if (!result.success) return null;

  return {
    status: result.data.status,
    recoveredRoomId: result.data.recovered_room_id,
    deadline: result.data.recovery_deadline_at,
  };
}
