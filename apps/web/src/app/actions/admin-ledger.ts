"use server";

import { labels, tracked, findReference, normalizeReference } from '@/lib/tracking';
import { z } from 'zod';
import { hasAal2 } from './admin-guard'

import { adminDemoBalance } from "@/lib/admin-format";
import { createClient } from "@/utils/supabase/server";

export type AdminLedgerEntry = {
  id: string;
  display_reference?: string;
  game_id: string | null;
  user_id: string | null;
  amount_cents: number;
  direction: "credit" | "debit";
  balance_after_cents: number;
  balance_before_cents?: number;
  type: string;
  status: string;
  reference_id: string | null;
  description: string | null;
  metadata: any;
  created_at: string;
  user?: {
    display_name: string;
  } | null;
};

export type UserWithBalance = {
  id: string;
  display_reference?: string;
  display_name: string;
  username: string | null;
  balance: number;
  total_credits: number;
  total_debits: number;
  last_activity: string | null;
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
  return supabase;
}

export async function getLedgerEntries(limit = 100, entryId?: string): Promise<AdminLedgerEntry[]> {
  const supabase = await verifyAdmin();

  const baseQuery = supabase
    .from("ledger")
    .select(`
      id, game_id, user_id, amount_cents, type, direction, balance_before_cents, balance_after_cents,
      reference_id, description, metadata, status, created_at,
      user:profiles!ledger_user_id_fkey(full_name, username)
    `);

  const code = normalizeReference(entryId ?? '')
  if (code) {
    const hit = await findReference(supabase, code)
    if (!hit) return []
    if (hit.entries.length) baseQuery.in('id', hit.entries)
    else if (hit.kind === 'game') baseQuery.eq('game_id', hit.id)
    else return []
  } else if (entryId) {
    if (z.uuid().safeParse(entryId).success) {
      baseQuery.or(`id.eq.${entryId},reference_id.eq.${entryId},game_id.eq.${entryId}`)
    } else baseQuery.eq('reference_id', entryId)
  }
  const { data: entries, error } = await baseQuery.order("sequence", { ascending: false }).limit(limit);

  if (error) throw error;

  const rows = await tracked(supabase, 'ledger', entries ?? [], e => e.id)
  return rows.map((en) => {
    const pInfo = en.user ? (Array.isArray(en.user) ? en.user[0] : en.user) : null;
    return {
      ...en,
      game_id: en.game_id ?? null,
      user: pInfo ? { display_name: pInfo.full_name || pInfo.username || 'Desconocido' } : null
    };
  }) as AdminLedgerEntry[];
}

export async function getUsersWithBalances(): Promise<UserWithBalance[]> {
  const supabase = await verifyAdmin();

  const { data, error } = await supabase.rpc('get_admin_ledger_summary');

  if (error) throw error;

  const numbered = await tracked(supabase, 'player', (data || []) as UserWithBalance[], row => row.id);
  return numbered.map((row) => ({
    display_reference: row.display_reference,
    id: row.id,
    display_name: row.display_name || 'Desconocido',
    username: row.username || null,
    balance: row.balance || 0,
    total_credits: row.total_credits || 0,
    total_debits: row.total_debits || 0,
    last_activity: row.last_activity || null,
  }));
}

export async function getUserLedger(userId: string, limit = 200): Promise<AdminLedgerEntry[]> {
  const supabase = await verifyAdmin();

  const { data: entries, error } = await supabase
    .from("ledger")
    .select(`
      id, game_id, user_id, amount_cents, type, direction, balance_before_cents, balance_after_cents,
      reference_id, description, metadata, status, created_at
    `)
    .eq("user_id", userId)
    .order("sequence", { ascending: false })
    .limit(limit);

  if (error) throw error;

  const rows = await tracked(supabase, 'ledger', entries ?? [], e => e.id)
  return rows.map((en) => ({
    ...en,
    game_id: en.game_id ?? null,
    user: null
  })) as AdminLedgerEntry[];
}

export async function getUserProfile(userId: string) {
  const supabase = await verifyAdmin();

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, full_name, username, role, created_at")
    .eq("id", userId)
    .single();

  const { data: wallet, error } = await supabase
    .from("wallets")
    .select("balance_cents, currency")
    .eq("user_id", userId)
    .maybeSingle();

  const reference = (await labels(supabase, 'player', [userId])).get(userId);
  return {
    ...profile,
    ...(reference && { display_reference: reference }),
    balance: error ? null : adminDemoBalance(wallet)
  };
}
