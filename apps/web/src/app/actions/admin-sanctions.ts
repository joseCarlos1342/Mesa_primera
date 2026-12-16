"use server";

import { tracked } from '@/lib/tracking'
import { ensureAdminWithAal2 } from './admin-guard'

import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";

// ─── Types ──────────────────────────────────────────────

export type SanctionType = 'full_suspension' | 'game_suspension' | 'permanent_ban';

export type SanctionRecord = {
  display_reference?: string;
  id: string;
  user_id: string;
  sanction_type: SanctionType;
  reason: string;
  applied_by: string;
  source_room_id: string | null;
  starts_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type SanctionInput = {
  userId: string;
  sanctionType: SanctionType;
  reason: string;
  expiresAt?: string;
  sourceRoomId?: string;
  metadata?: Record<string, unknown>;
};

// ─── Helpers ────────────────────────────────────────────


// ─── Actions ────────────────────────────────────────────

/**
 * Crea una nueva sanción para un usuario.
 */
export async function createSanction(
  input: SanctionInput
): Promise<{ success: boolean; sanction?: SanctionRecord }> {
  const { userId, sanctionType, reason, expiresAt, sourceRoomId, metadata } = input;

  if (!reason.trim()) throw new Error("El motivo es obligatorio");

  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  const { data, error } = await supabase
    .from("user_sanctions")
    .insert({
      user_id: userId,
      sanction_type: sanctionType,
      reason: reason.trim(),
      applied_by: adminId,
      source_room_id: sourceRoomId || null,
      expires_at: expiresAt || null,
      metadata: metadata || {},
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  // El trigger audit_admin_sanction confirmó la auditoría en la misma transacción.

  revalidatePath("/admin/users");
  return { success: true, sanction: (await tracked(supabase, 'sanction', [data as SanctionRecord], r => r.id))[0]! };
}

/**
 * Revoca una sanción existente.
 */
export async function revokeSanction(
  sanctionId: string
): Promise<{ success: boolean; sanction?: SanctionRecord }> {
  const supabase = await createClient();
  const adminId = await ensureAdminWithAal2(supabase);

  const { data, error } = await supabase
    .from("user_sanctions")
    .update({
      revoked_at: new Date().toISOString(),
      revoked_by: adminId,
    })
    .eq("id", sanctionId)
    .is("revoked_at", null)
    .select()
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) {
    // Otra solicitud pudo confirmar la revocación antes de nuestra escritura.
    const existing = await supabase.from("user_sanctions").select().eq("id", sanctionId).maybeSingle();
    if (existing.error || !existing.data?.revoked_at) throw new Error("No se pudo confirmar la revocación.");
    revalidatePath("/admin/users");
    return { success: true, sanction: (await tracked(supabase, 'sanction', [existing.data as SanctionRecord], r => r.id))[0]! };
  }

  // El trigger audit_admin_sanction confirmó la auditoría en la misma transacción.

  revalidatePath("/admin/users");
  return { success: true, sanction: (await tracked(supabase, 'sanction', [data as SanctionRecord], r => r.id))[0]! };
}

/**
 * Obtiene las sanciones activas de un usuario via RPC.
 */
export async function getActiveSanctions(userId: string): Promise<SanctionRecord[]> {
  const supabase = await createClient();
  await ensureAdminWithAal2(supabase);

  const { data, error } = await supabase.rpc("get_active_sanctions", {
    p_user_id: userId,
  });

  if (error) throw new Error(error.message);
  return tracked(supabase, 'sanction', (data || []) as SanctionRecord[], r => r.id);
}

/**
 * Verifica si una cuenta está bloqueada (para uso en auth flow).
 * No requiere rol admin — puede llamarse durante login.
 */
export async function checkAccountEligibility(userId: string): Promise<{
  blocked: boolean;
  sanctionType?: string;
  reason?: string;
  expiresAt?: string | null;
}> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("check_account_eligibility", {
    p_user_id: userId,
  });

  if (error) throw new Error(error.message);

  if (!data) return { blocked: false };

  return {
    blocked: true,
    sanctionType: data.sanction_type,
    reason: data.reason,
    expiresAt: data.expires_at,
  };
}

/**
 * Verifica si un usuario puede unirse a mesas (para uso en game server).
 * No requiere rol admin.
 */
export async function checkTableAccess(userId: string): Promise<{
  blocked: boolean;
  sanctionType?: string;
  reason?: string;
  expiresAt?: string | null;
}> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("check_table_access", {
    p_user_id: userId,
  });

  if (error) throw new Error(error.message);

  if (!data) return { blocked: false };

  return {
    blocked: true,
    sanctionType: data.sanction_type,
    reason: data.reason,
    expiresAt: data.expires_at,
  };
}
