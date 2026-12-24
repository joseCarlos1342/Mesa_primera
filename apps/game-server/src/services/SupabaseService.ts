import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { ReplayFileService, type ReplayData } from './ReplayFileService';
import { redis } from './redis';
import { EXTERNAL_WALLET_MOVEMENT_TYPES } from './wallet-movements';
import { REPLAY_VERSION, type ReplayFrame } from './ReplayV2';
import { IncompleteRecoveryBatch } from './RecoveryCoordination';
import { assertSuccessorInput, readDiscardReceipt, readSuccessorReceipt, type LoadedSuccessorDiscard, type PreparedRecoverySuccessor, type RecoveredDiscardCommand, type RecoveredReplacementsCommand, type RecoverySuccessorInput, type SuccessorCheck } from './RecoverySuccessor';

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

let supabase: any = null;

if (!supabaseKey) {
  console.error('[SupabaseService] SUPABASE_SERVICE_ROLE_KEY is required; database writes are disabled.');
} else {
  try {
    supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
  } catch (err) {
    console.error('[SupabaseService] Failed to init Supabase client.');
  }
}

const catalogFields = 'id,name,is_active,game_type,table_category,max_players,min_entry_cents,min_pique_cents,disabled_chips';
const FOUR_CARD_LEDGER_TIMEOUT_MS = 10_000;

function matchesLedgerMovement(receipt: unknown, expectedDelta: number): boolean {
  if (!receipt || typeof receipt !== 'object') return false;
  const { success, ledger_id, balance_before, balance_after } = receipt as Record<string, unknown>;
  return success === true && typeof ledger_id === 'string' && ledger_id.length > 0
    && typeof balance_before === 'number' && Number.isSafeInteger(balance_before) && balance_before >= 0
    && typeof balance_after === 'number' && Number.isSafeInteger(balance_after) && balance_after >= 0
    && balance_after - balance_before === expectedDelta;
}

export interface PiqueRestartPayer {
  userId: string;
  /** Banda que corresponde pagar. */
  owedCents: number;
  /** Lo que realmente se cobra (fichas disponibles en la mesa). */
  chargedCents: number;
}

export interface PiqueRestartSettlementInput {
  operationId: string;
  gameId: string;
  roundNo: number;
  winnerUserId: string;
  refundCents: number;
  payers: PiqueRestartPayer[];
  roomId?: string;
  tableName?: string;
}

export type PiqueRestartSettlementResult =
  | { status: "confirmed"; idempotent: boolean; refundCents: number; bandaTotalCents: number; pendingTotalCents: number }
  | { status: "rejected"; errorCode: string; error: string }
  | { status: "uncertain"; error: string };

export type BandaDebtCollectionResult =
  | { status: "confirmed"; idempotent: boolean; remainingCents: number; collected: { debtId?: string; creditorUserId: string; amountCents: number }[] }
  | { status: "rejected"; errorCode: string; error: string }
  | { status: "uncertain"; error: string };

export interface RecoveryFinancialExpectation {
  potCents: number;
  players: { userId: string; chips: number; contributedCents: number; handBetCents: number }[];
}

export interface RecoveryFinancialEvidence {
  verified: boolean;
  gameId: string;
  digest?: string;
  mismatches?: unknown[];
  errorCode?: string;
}

export interface RecoveryCheckpointInput {
  gameId: string;
  roomId: string;
  checkpointVersion: number;
  stateHash: string;
  privateState: Record<string, unknown>;
  rosterUserIds: string[];
}

export interface RecoveryRosterCheckpointInput extends Omit<RecoveryCheckpointInput, 'checkpointVersion'> {
  ownerId: string;
  fence: number;
  baseVersion: number;
  baseStateHash: string;
}

export interface PendingRecoveryCheckpoint {
  gameId: string;
  roomId: string;
  checkpointVersion: number;
  stateHash: string;
  privateState: unknown;
  rosterUserIds: string[];
  recoveryDeadlineAt?: Date;
  recoveredRoomId?: string;
}

export interface RecoveredRoomMappingInput {
  gameId: string;
  originalRoomId: string;
  recoveredRoomId: string;
  ownerId: string;
  fence: number;
}

export interface RecoveryClaimInput {
  gameId: string;
  ownerId: string;
}

export interface RecoveryResolutionInput {
  gameId: string;
  recoveredRoomId: string;
  ownerId: string;
  fence: number;
}

export interface RecoveryIncidentInput {
  gameId: string;
  roomId: string;
  detectedAt: Date;
  causeCode: string;
}

export interface RecoveryRefundInput {
  userId: string;
  amountCents: number;
  operationId: string;
}

export interface DerivedRecoveryRefund {
  userId: string;
  amountCents: number;
}

export interface ExpireRecoveryIncidentInput {
  gameId: string;
  refunds: RecoveryRefundInput[];
}

export interface SocketIdentity {
  userId: string;
  role: 'admin' | 'player';
  aal?: 'aal1' | 'aal2' | null;
  exp?: number;
}

export interface WalletSnapshot {
  balanceCents: number;
  /** `ledger.sequence` de la última fila incluida en `balanceCents` (0 si no hay ledger). */
  cursor: number;
}

export interface BetaTransferRequest {
  operationId: string;
  senderId: string;
  recipientId: string;
  recipientAlias: string;
  senderLease: string;
  recipientLease: string;
  roomId: string;
  amountCents: number;
  minEntry: number;
}

type BetaTransferResult =
  | { success: true; idempotent: boolean; display_reference?: string; sender: WalletSnapshot; recipient: WalletSnapshot }
  | { success: false; error: string; retryable: boolean };

export interface WalletMovement {
  sequence: number;
  type: string;
  direction: 'credit' | 'debit';
  amount_cents: number;
}


export interface SupportMessageEvent {
  messageId: string;
  ticketId: string;
  message: string;
  timestamp: string;
  from: 'admin' | 'player';
}

export interface SupportTicketEventState {
  status: 'pending' | 'attended' | 'finalized';
  closedByRole: 'admin' | 'player' | null;
  lastMessageFrom: 'admin' | 'player';
}

export interface TransferFromTableResult {
  success: boolean;
  error?: string;
  /** true si es un fallo transitorio: se puede reintentar con el mismo operationId. */
  retryable?: boolean;
  idempotent?: boolean;
  recipientName?: string;
  senderBalanceAfter?: number;
}

function betaTarget() {
  const target = process.env.MESA_BETA_TARGET ?? (process.env.NODE_ENV !== 'production' ? 'local' : undefined);
  return target === 'local' || target === 'beta1-demo' ? target : null;
}

export class SupabaseService {
  static async claimRoomCommand(ticket: string, command: Record<string, string>): Promise<boolean> {
    const { data, error } = await supabase.rpc('admin_claim_room_command', { p_ticket: ticket, p_command: command });
    return error === null && data === true;
  }

  static async finishRoomCommand(ticket: string, outcome: 'applied' | 'voice_pending' | 'hand_cancelled' | 'rejected' | 'unconfirmed'): Promise<boolean> {
    try {
      const { data, error } = await supabase.rpc('admin_finish_room_command', { p_ticket: ticket, p_outcome: outcome });
      return error === null && data === true;
    } catch {
      return false;
    }
  }


  static async trackingRoom(roomId: string, tableId: string, gameId?: string) {
    if (!supabase) throw new Error('Mesa sin referencia');
    const { data, error } = await supabase.rpc('tracking_room', {
      p_room: roomId, p_table: tableId, p_game: gameId ?? null,
    }).abortSignal(AbortSignal.timeout(5000));
    if (error || !/^M-[1-9]\d*$/.test(data?.table) || !/^SAL-[1-9]\d*$/.test(data?.room)
        || (gameId && !/^MAN-[1-9]\d*$/.test(data?.game))) throw new Error('Mesa sin referencia');
    return { table: String(data.table), room: String(data.room), game: gameId ? String(data.game) : undefined };
  }

  static async getBetaTable(tableName: string): Promise<unknown> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.from('tables').select(catalogFields)
        .eq('name', tableName).eq('is_active', true)
        .abortSignal(AbortSignal.timeout(5_000)).maybeSingle();
      return error ? null : data;
    } catch {
      return null;
    }
  }

  static async getRecoveryTable(gameId: string): Promise<unknown> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.from('games').select(`tables(${catalogFields})`)
        .eq('id', gameId).abortSignal(AbortSignal.timeout(5_000)).single();
      return error ? null : data?.tables;
    } catch {
      return null;
    }
  }

  static async isBetaCampaignActive(): Promise<boolean> {
    if (!supabase) return false;
    const target = betaTarget();
    if (!target) return false;
    try {
      const { data, error } = await supabase.rpc('beta_campaign_active', { p_target: target })
        .abortSignal(AbortSignal.timeout(5_000));
      return !error && data === true;
    } catch {
      return false;
    }
  }

  /** Solo para asientos nuevos. Una sesión recuperada conserva su mano aun en pausa. */
  static async canJoinBeta(userId: string): Promise<boolean> {
    if (!userId || !await this.isBetaCampaignActive()) return false;
    try {
      const { data, error } = await supabase.from('ledger').select('id')
        .eq('user_id', userId).eq('type', 'demo_welcome')
        .eq('reference_id', 'beta1:welcome:' + userId)
        .abortSignal(AbortSignal.timeout(5_000)).maybeSingle();
      return !error && typeof data?.id === 'string' && data.id.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Indica si el jugador tiene una recarga enviada que el admin aún no resolvió.
   * Devuelve null si no se pudo consultar: la sala no debe tratarlo como "no hay".
   */
  static async hasPendingDepositRequest(userId: string): Promise<boolean | null> {
    if (!supabaseKey) return null;
    try {
      const { count, error } = await supabase
        .from('deposit_requests')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('status', 'pending');
      if (error || typeof count !== 'number') return null;
      return count > 0;
    } catch {
      return null;
    }
  }

  static async getWalletBalance(userId: string): Promise<number | null> {
    if (!supabaseKey) return null;
    const { data, error } = await supabase
      .from('wallets')
      .select('balance_cents')
      .eq('user_id', userId)
      .single();
    if (error || typeof data?.balance_cents !== 'number') return null;
    return data.balance_cents;
  }

  /**
   * Saldo y cursor del ledger leídos de la misma fila, para que la sala no
   * cuente dos veces un movimiento que ya está incluido en el saldo inicial.
   */
  static async getWalletSnapshot(userId: string): Promise<WalletSnapshot | null> {
    if (!supabaseKey) return null;
    const { data, error } = await supabase
      .from('ledger')
      .select('sequence, balance_after_cents')
      .eq('user_id', userId)
      .order('sequence', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return null;
    if (data && typeof data.sequence === 'number' && typeof data.balance_after_cents === 'number') {
      return { balanceCents: data.balance_after_cents, cursor: data.sequence };
    }
    const balance = await SupabaseService.getWalletBalance(userId);
    return balance === null ? null : { balanceCents: balance, cursor: 0 };
  }

  /** Recargas y ajustes del admin posteriores al cursor, en orden del ledger. */
  static async getExternalWalletMovements(userId: string, afterSequence: number): Promise<WalletMovement[] | null> {
    if (!supabaseKey) return null;
    const { data, error } = await supabase
      .from('ledger')
      .select('sequence, type, direction, amount_cents')
      .eq('user_id', userId)
      .gt('sequence', afterSequence)
      .in('type', [...EXTERNAL_WALLET_MOVEMENT_TYPES])
      .eq('status', 'completed')
      .order('sequence', { ascending: true })
      .limit(100);
    if (error || !Array.isArray(data)) return null;
    return (data as Array<Record<string, unknown>>).filter((row) =>
      typeof row.sequence === 'number'
      && typeof row.amount_cents === 'number'
      && (row.direction === 'credit' || row.direction === 'debit')
      && typeof row.type === 'string') as unknown as WalletMovement[];
  }

  /** El cliente nunca aporta la identidad, la sala ni las reservas privadas de la mesa. */
  static async transferBetaTable(input: BetaTransferRequest): Promise<BetaTransferResult> {
    const target = betaTarget();
    if (!supabase || !target) return { success: false, error: 'Envío no disponible', retryable: false };
    const uncertain = { success: false, error: 'No pudimos confirmar el envío.', retryable: true } as const;
    try {
      const { data, error } = await supabase.rpc('transfer_beta_table', {
        p_operation_id: input.operationId, p_target: target, p_room_id: input.roomId,
        p_sender_id: input.senderId, p_recipient_id: input.recipientId,
        p_recipient_alias: input.recipientAlias,
        p_sender_lease: input.senderLease, p_recipient_lease: input.recipientLease,
        p_amount_cents: input.amountCents, p_min_entry: input.minEntry,
      }).abortSignal(AbortSignal.timeout(5_000));
      if (error) {
        const known = ['Envío ya utilizado', 'Saldo insuficiente', 'Envío no disponible', 'Solicitud inválida', 'Operación en conflicto'];
        return known.includes(error.message) ? { success: false, error: error.message, retryable: false } : uncertain;
      }
      if (data?.success !== true || typeof data.idempotent !== 'boolean'
        || data.operation_id !== input.operationId || data.amount_cents !== input.amountCents
        || data.sender_id !== input.senderId || data.recipient_id !== input.recipientId
        || !Number.isSafeInteger(data.sender_balance_after) || data.sender_balance_after < input.minEntry
        || !Number.isSafeInteger(data.recipient_balance_after) || data.recipient_balance_after < input.amountCents
        || !Number.isSafeInteger(data.sender_cursor) || data.sender_cursor <= 0
        || !Number.isSafeInteger(data.recipient_cursor) || data.recipient_cursor <= 0
        || data.sender_cursor === data.recipient_cursor) return uncertain;
      return {
        success: true, idempotent: data.idempotent,
        display_reference: typeof data.display_reference === 'string' && /^TRF-[1-9]\d*$/.test(data.display_reference) ? data.display_reference : undefined,
        sender: { balanceCents: data.sender_balance_after, cursor: data.sender_cursor },
        recipient: { balanceCents: data.recipient_balance_after, cursor: data.recipient_cursor },
      };
    } catch {
      return uncertain;
    }
  }

  /** El saldo de entrada y el cursor se confirman en la misma transacción que la plaza. */
  static async reserveBetaSeat(userId: string, roomId: string, minEntry: number, leaseId: string): Promise<WalletSnapshot | null> {
    const target = betaTarget();
    if (!supabase || !target || !Number.isSafeInteger(minEntry) || minEntry <= 0) return null;
    try {
      const { data, error } = await supabase.rpc('reserve_beta_seat', {
        p_user_id: userId, p_room_id: roomId, p_target: target, p_min_entry: minEntry, p_lease_id: leaseId,
      }).abortSignal(AbortSignal.timeout(5_000));
      if (error || !data || data.user_id !== userId || data.room_id !== roomId || data.lease_id !== leaseId
        || !Number.isSafeInteger(data.balance_cents) || data.balance_cents < minEntry
        || !Number.isSafeInteger(data.cursor) || data.cursor <= 0) return null;
      return { balanceCents: data.balance_cents, cursor: data.cursor };
    } catch {
      return null;
    }
  }

  /** false indica sustitución o baja. null impide decidir mientras no responda la base. */
  static async recoverBetaSeat(userId: string, roomId: string, leaseId: string, device: string): Promise<boolean | null> {
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.rpc('recover_beta_seat', {
        p_user_id: userId, p_room_id: roomId, p_lease_id: leaseId, p_device: device,
      }).abortSignal(AbortSignal.timeout(5_000));
      return !error && typeof data === 'boolean' ? data : null;
    } catch {
      return null;
    }
  }

  /** Solo confirma reservas vigentes de esta sala. Nunca crea ni recupera una plaza perdida. */
  static async renewTableSeats(roomId: string, userIds: string[]): Promise<boolean> {
    if (!supabase || userIds.length === 0) return false;
    try {
      const { data, error } = await supabase.rpc('renew_beta_seats', { p_room_id: roomId, p_user_ids: userIds })
        .abortSignal(AbortSignal.timeout(5_000));
      return !error && data === true;
    } catch {
      return false;
    }
  }

  /** Libera asientos de esta sala; no toca un asiento que ya pertenece a otra. */
  static async releaseTableSeats(roomId: string, userIds?: string[], leaseId?: string): Promise<boolean> {
    if (!supabaseKey) return false;
    if (userIds && userIds.length === 0) return true;
    let query = supabase.from('table_seats').delete().eq('room_id', roomId);
    if (userIds) query = query.in('user_id', userIds);
    if (leaseId) query = query.eq('beta_lease_id', leaseId);
    const { error } = await query;
    return !error;
  }

  /** Asientos normales y recuperados: la supervisión usa otro camino, sin cartas. */
  static async validateRecoveryIdentity(accessToken: unknown, userId: string): Promise<boolean> {
    if (!userId) return false;
    const identity = await SupabaseService.getSocketIdentity(accessToken);
    return identity?.role === 'player' && identity.userId === userId;
  }

  /** Un lote por mesa. Una respuesta vacía revoca el acceso, un error solo corta el transporte. */
  static async getPlayerDevices(ids: string[]): Promise<Map<string, string> | null> {
    if (!supabase || !ids.length) return null;
    try {
      const { data, error } = await supabase.from('profiles').select('id,last_device_id')
        .eq('role', 'player').in('id', ids).abortSignal(AbortSignal.timeout(5_000));
      if (error || !Array.isArray(data)) return null;
      const devices = new Map<string, string>();
      for (const row of data) {
        if (typeof row.last_device_id === 'string' && row.last_device_id) devices.set(row.id, row.last_device_id);
      }
      return devices;
    } catch {
      return null;
    }
  }

  /** Misma huella que rotate_my_profile_device. El navegador no elige el dispositivo. */
  static async getVerifiedPlayerDevice(accessToken: unknown, userId: string): Promise<string | null> {
    if (!supabase || typeof accessToken !== 'string' || !userId) return null;
    try {
      const { data, error } = await supabase.auth.getUser(accessToken);
      if (error || data.user?.id !== userId) return null;
      const { sessionId } = this.readVerifiedJwtClaims(accessToken, userId);
      if (!sessionId) return null;
      const digest = createHash('sha256').update(`mesa-b1:${userId}:${sessionId}`).digest('hex').slice(0, 32);
      const current = (await this.getPlayerDevices([userId]))?.get(userId);
      return current?.replaceAll('-', '') === digest ? current : null;
    } catch {
      return null;
    }
  }

  /** Solo se leen claims del mismo JWT validado por Supabase Auth. */
  private static readVerifiedJwtClaims(accessToken: string, expectedUserId: string): Pick<SocketIdentity, 'aal' | 'exp'> & { sessionId?: string } {
    const parts = accessToken.split('.');
    if (parts.length !== 3) return { aal: null };
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        aal?: unknown;
        sub?: unknown;
        session_id?: unknown;
        exp?: unknown;
      };
      if (payload.sub !== expectedUserId) return { aal: null };
      return {
        sessionId: typeof payload.session_id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(payload.session_id)
          ? payload.session_id : undefined,
        aal: payload.aal === 'aal2' || payload.aal === 'aal1' ? payload.aal : null,
        exp: typeof payload.exp === 'number' && Number.isSafeInteger(payload.exp) ? payload.exp : undefined,
      };
    } catch {
      return { aal: null };
    }
  }

  /** Valida la identidad y el rol para namespaces Socket.IO protegidos. */
  static async getSocketIdentity(accessToken: unknown): Promise<SocketIdentity | null> {
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY || typeof accessToken !== 'string' || !supabase) return null;

    try {
      const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);
      const userId = authData.user?.id;
      if (authError || !userId) return null;

      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', userId)
        .single();
      if (profileError || (profile?.role !== 'admin' && profile?.role !== 'player')) return null;

      const { aal, exp } = SupabaseService.readVerifiedJwtClaims(accessToken, userId);
      return { userId, role: profile.role, aal, exp };
    } catch (error) {
      console.error('[SupabaseService] Error validating Socket.IO identity.');
      return null;
    }
  }

  private static publicAlias(userId: string, data: { username: unknown; avatar_url: unknown }) {
    const name = typeof data.username === 'string' ? data.username.trim() : '';
    // Un alta incompleta puede llevar un correo o teléfono como nombre provisional.
    if (!name || name.includes('@') || /^\+|^\d{7,}$/.test(name)) return null;
    const avatar = typeof data.avatar_url === 'string' ? data.avatar_url : '';
    const folder = supabaseUrl.replace(/\/$/, '') + '/storage/v1/object/public/avatars/' + userId + '/';
    const allowed = /^[a-z0-9_-]{1,48}$/i.test(avatar) || (avatar.startsWith(folder)
      && /^[a-z0-9_-]{1,72}\.(jpg|png|webp)$/i.test(avatar.slice(folder.length)));
    return { name: name.slice(0, 48), avatar: allowed ? avatar : null };
  }

  static async directoryPlayers(userId: string, filter: { id: string } | { page: number; query: string }) {
    if (!supabase) throw new Error('Directorio no disponible');
    let request = supabase.from('profiles').select('id,username,avatar_url')
      .eq('role', 'player').neq('id', userId).or('is_banned.is.null,is_banned.eq.false')
      .not('username', 'match', '(@|^\\+|^[0-9]{7,}$|^$)');
    if ('id' in filter) request = request.eq('id', filter.id).limit(1);
    else {
      if (filter.query) request = request.ilike('username', '%' + filter.query.replaceAll('_', '\\_') + '%');
      const start = filter.page * 20;
      request = request.order('username').order('id').range(start, start + 20);
    }
    const { data, error } = await request.abortSignal(AbortSignal.timeout(5_000));
    if (error || !Array.isArray(data)) throw new Error('No se pudo consultar el directorio');
    return data.flatMap(row => {
      const alias = this.publicAlias(row.id, row);
      return alias && typeof row.id === 'string' && row.id !== userId ? [{ id: row.id as string, ...alias }] : [];
    });
  }

  /** El apodo y el avatar publicados proceden exclusivamente del perfil del jugador. */
  static async communityProfile(userId: string, token: unknown) {
    if (!supabase || !userId || (await this.checkTableAccess(userId)).blocked) return null;
    if (!await this.getVerifiedPlayerDevice(token, userId) || !await this.canJoinBeta(userId)) return null;
    const { data, error } = await supabase.from('profiles').select('username,avatar_url')
      .eq('id', userId).eq('role', 'player').abortSignal(AbortSignal.timeout(5_000)).maybeSingle();
    return error || !data ? null : this.publicAlias(userId, data);
  }

  static async canAccessSupportTicket(ticketId: string, identity: SocketIdentity): Promise<boolean> {
    if (identity.role === 'admin') return identity.aal === 'aal2';
    if (!supabase) return false;

    const { data, error } = await supabase
      .from('support_tickets')
      .select('user_id')
      .eq('id', ticketId)
      .abortSignal(AbortSignal.timeout(5_000)).single();

    return !error && data?.user_id === identity.userId;
  }

  static async getSupportTicketEventState(ticketId: string): Promise<SupportTicketEventState | null> {
    if (!supabase) return null;

    const { data, error } = await supabase
      .from('support_tickets')
      .select('status, closed_by_role, last_message_from')
      .eq('id', ticketId)
      .abortSignal(AbortSignal.timeout(5_000)).single();
    if (error || !data) return null;

    return {
      status: data.status,
      closedByRole: data.closed_by_role,
      lastMessageFrom: data.last_message_from,
    };
  }

  static async getSupportMessageEvent(
    messageId: string,
    ticketId: string,
    identity: SocketIdentity,
  ): Promise<SupportMessageEvent | null> {
    if (!supabase) return null;

    const { data, error } = await supabase
      .from('support_messages')
      .select('id, ticket_id, message, created_at, from_admin, user_id')
      .eq('id', messageId)
      .eq('ticket_id', ticketId)
      .abortSignal(AbortSignal.timeout(5_000)).single();
    if (error || !data) return null;

    const expectedFromAdmin = identity.role === 'admin';
    if (data.from_admin !== expectedFromAdmin || data.id !== messageId || data.ticket_id !== ticketId
        || typeof data.message !== 'string' || typeof data.created_at !== 'string') return null;
    if (!expectedFromAdmin && data.user_id !== identity.userId) return null;

    return {
      messageId: data.id,
      ticketId: data.ticket_id,
      message: data.message,
      timestamp: data.created_at,
      from: expectedFromAdmin ? 'admin' : 'player',
    };
  }

  static async ownsSupportAttachment(attachmentId: string, ticketId: string, userId: string): Promise<boolean> {
    if (!supabase) return false;
    const { data, error } = await supabase.from('support_attachments').select('id')
      .eq('id', attachmentId).eq('ticket_id', ticketId).eq('uploaded_by', userId)
      .abortSignal(AbortSignal.timeout(5_000)).maybeSingle();
    return !error && data?.id === attachmentId;
  }

  static async claimRecoverySuccessor(request: RecoverySuccessorInput): Promise<PreparedRecoverySuccessor | null> {
    const input = { ...request };
    assertSuccessorInput(input);
    let data: unknown;
    try {
      const reply = await supabase.rpc('claim_recovery_successor', {
        p_game_id: input.gameId, p_source_fence: input.sourceFence, p_checkpoint_version: input.checkpointVersion,
        p_owner_id: input.ownerId, p_room_id: input.roomId,
      });
      if (reply.error !== null) throw new Error();
      data = reply.data;
    } catch {
      // Los detalles del transporte/servidor pueden incluir el estado privado.
      throw new Error('No se confirmó la reserva del sucesor');
    }
    return readSuccessorReceipt(input, data);
  }

  /** Un error de transporte es incierto; el llamador debe conservar el mismo operationId. */
  static async acceptSuccessorCheck(input: SuccessorCheck, witness?: {connected: string[]; canonical: string}): Promise<boolean> {
    const {gameId, roomId, ownerId, fence, checkpointVersion, stateHash, actorId, operationId} = input;
    try {
      const {data, error} = await supabase.rpc(witness ? 'accept_witnessed_successor_check' : 'accept_successor_check', {
        p_game_id:gameId, p_room_id:roomId, p_owner_id:ownerId, p_fence:fence,
        p_checkpoint_version:checkpointVersion, p_state_hash:stateHash, p_actor_id:actorId, p_operation_id:operationId,
        ...(witness ? {p_connected:witness.connected,p_canonical_state:witness.canonical} : {}),
      });
      if (error === null && data && typeof data === 'object') {
        if (data.accepted === false && Object.keys(data).length === 1) return false;
        if (data.accepted === true && Object.keys(data).length === 3 &&
            data.operation_id === operationId && data.checkpoint_version === checkpointVersion) return true;
      }
    } catch { /* No propagar datos internos de la RPC. */ }
    throw new Error('No se confirmó el paso del sucesor');
  }

  static async reserveExpiredResumedReviews(reviewerId: string): Promise<number> {
    if (!supabaseKey || !supabase) throw new Error('No hay conexión autorizada para revisar permisos vencidos');
    const { data, error } = await supabase.rpc('reserve_expired_resumed_reviews', { p_reviewer_id: reviewerId });
    if (error || !Number.isSafeInteger(data) || data < 0 || data > 64) throw new Error('No se confirmó la revisión de permisos vencidos');
    return data;
  }

  static async materializeSuccessorDiscards(): Promise<number> {
    try {
      const { data, error } = await supabase.rpc('materialize_successor_discards');
      if (error === null && Number.isSafeInteger(data) && data >= 0 && data <= 64) return data;
    } catch { /* El error RPC puede contener estado privado. */ }
    throw new Error('No se confirmó la materialización de descartes');
  }

  static async applyRecoveredDiscard(cmd: RecoveredDiscardCommand): Promise<boolean> {
    return SupabaseService.recoveredDiscard('apply_recovered_discard', cmd);
  }

  static async applyNextRecoveredDiscard(cmd: RecoveredDiscardCommand): Promise<boolean> {
    return SupabaseService.recoveredDiscard('apply_next_recovered_discard', cmd);
  }

  private static async recoveredDiscard(rpc: string, cmd: RecoveredDiscardCommand): Promise<boolean> {
    const {gameId,roomId,sourceFence,baseVersion,ownerId,actorId,operationId,cards,connected} = cmd;
    return SupabaseService.recoveredHandAck(rpc, {
      p_game_id:gameId,p_room_id:roomId,p_source_fence:sourceFence,p_base_version:baseVersion,
      p_owner_id:ownerId,p_actor_id:actorId,p_operation_id:operationId,p_cards:cards,p_connected:connected,
    }, operationId, 'No se confirmó el descarte');
  }

  static async dealRecoveredReplacements(cmd: RecoveredReplacementsCommand): Promise<boolean> {
    const {gameId,roomId,sourceFence,baseVersion,ownerId,operationId,connected} = cmd;
    return SupabaseService.recoveredHandAck('deal_recovered_replacements', {
      p_game_id:gameId,p_room_id:roomId,p_source_fence:sourceFence,p_base_version:baseVersion,
      p_owner_id:ownerId,p_operation_id:operationId,p_connected:connected,
    }, operationId, 'No se confirmó el reparto');
  }

  private static async recoveredHandAck(rpc: string, args: Record<string, unknown>, operationId: string, uncertain: string): Promise<boolean> {
    try {
      const {data,error} = await supabase.rpc(rpc, args);
      if (error === null && data && typeof data === 'object') {
        if (data.accepted === false && Object.keys(data).length === 1) return false;
        if (data.accepted === true && Object.keys(data).length === 2 && data.operation_id === operationId) return true;
      }
    } catch { /* Una respuesta perdida no equivale a rechazo. No filtrar detalles privados. */ }
    throw new Error(uncertain);
  }

  static async loadSuccessorDiscard(request: RecoverySuccessorInput): Promise<LoadedSuccessorDiscard | null> {
    const input = { ...request };
    assertSuccessorInput(input);
    if (input.checkpointVersion === Number.MAX_SAFE_INTEGER) throw new Error('Versión de descarte inválida');
    let data: unknown;
    try {
      const reply = await supabase.rpc('load_successor_discard', {
        p_game_id: input.gameId, p_source_fence: input.sourceFence, p_checkpoint_version: input.checkpointVersion,
        p_owner_id: input.ownerId, p_room_id: input.roomId,
      });
      if (reply.error !== null) throw new Error();
      data = reply.data;
    } catch {
      throw new Error('No se confirmó la carga del descarte');
    }
    return readDiscardReceipt(input, data);
  }

  static async loadPendingRecoveryCheckpoints(): Promise<PendingRecoveryCheckpoint[]> {
    if (!supabaseKey || !supabase) throw new Error('Supabase service_role no configurado o cliente no disponible para recovery');

    try {
      const { data, error } = await supabase.rpc("load_pending_game_recovery_checkpoints_v2");
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Recovery: respuesta inválida de checkpoints; se esperaba un array');
      const validString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
      const validRow = (value: unknown): boolean => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const row = value as Record<string, unknown>;
        return validString(row.game_id) && validString(row.room_id)
          && typeof row.checkpoint_version === 'number' && Number.isSafeInteger(row.checkpoint_version) && row.checkpoint_version > 0
          && validString(row.state_hash)
          && typeof row.private_state === 'object' && row.private_state !== null && !Array.isArray(row.private_state)
          && Array.isArray(row.roster_user_ids) && row.roster_user_ids.length > 0
          && row.roster_user_ids.every(validString) && new Set(row.roster_user_ids).size === row.roster_user_ids.length
          && (row.recovery_deadline_at == null || (typeof row.recovery_deadline_at === 'string' && !Number.isNaN(Date.parse(row.recovery_deadline_at))))
          && (row.recovered_room_id == null || validString(row.recovered_room_id));
      };
      if (!data.every(validRow)) {
        const affected = new Map<string, { gameId: string; roomId: string }>();
        for (const row of data) {
          if (validString(row?.game_id) && validString(row?.room_id)) {
            affected.set(row.game_id, { gameId: row.game_id, roomId: row.room_id });
          }
        }
        throw new IncompleteRecoveryBatch([...affected.values()]);
      }

      return data.map((checkpoint: {
        game_id: string;
        room_id: string;
        checkpoint_version: number;
        state_hash: string;
        private_state: unknown;
        roster_user_ids: string[];
        recovery_deadline_at: string | null;
        recovered_room_id: string | null;
      }) => ({
        gameId: checkpoint.game_id,
        roomId: checkpoint.room_id,
        checkpointVersion: checkpoint.checkpoint_version,
        stateHash: checkpoint.state_hash,
        privateState: checkpoint.private_state,
        rosterUserIds: checkpoint.roster_user_ids,
        recoveryDeadlineAt: checkpoint.recovery_deadline_at
          ? new Date(checkpoint.recovery_deadline_at)
          : undefined,
        recoveredRoomId: checkpoint.recovered_room_id ?? undefined,
      }));
    } catch (error) {
      console.error("[SupabaseService] Error loading recovery checkpoints.");
      throw error;
    }
  }

  static async saveRecoveredRoomMapping(
    input: RecoveredRoomMappingInput,
  ): Promise<{ success: boolean; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Supabase service_role no configurado' };

    try {
      const { data, error } = await supabase.rpc("save_game_recovery_room_mapping", {
        p_game_id: input.gameId,
        p_original_room_id: input.originalRoomId,
        p_recovered_room_id: input.recoveredRoomId,
        p_owner_id: input.ownerId,
        p_claim_fence: input.fence,
      });
      // Error de transporte o de PostgREST: resultado desconocido, el llamador lo trata como incierto.
      if (error) throw new Error(`mapping incierto: ${error.message}`);
      // data.error: la RPC rechazó sin escribir (rechazo confirmado).
      if (data?.error) return { success: false, error: String(data.error) };
      if (data?.success !== true) throw new Error("mapping incierto: respuesta no reconocida");
      return { success: true };
    } catch (error) {
      console.error("[SupabaseService] Mapping de recovery con resultado incierto.");
      throw error;
    }
  }

  static async claimRecoveryIncident(
    input: RecoveryClaimInput,
  ): Promise<{ claimed: boolean; fence?: number; error?: string }> {
    if (!supabaseKey) return { claimed: false, error: 'Supabase service_role no configurado' };

    try {
      const { data, error } = await supabase.rpc("claim_game_recovery_incident", {
        p_game_id: input.gameId,
        p_owner_id: input.ownerId,
      });
      // Error de transporte: no se sabe si el claim quedó registrado.
      if (error) throw new Error(`claim incierto: ${error.message}`);
      if (data?.error) return { claimed: false, error: String(data.error) };
      if (typeof data?.claimed !== "boolean") throw new Error("claim incierto: respuesta no reconocida");
      return {
        claimed: data.claimed,
        fence: typeof data?.fence === "number" ? data.fence : undefined,
      };
    } catch (error) {
      console.error("[SupabaseService] Claim de recovery con resultado incierto.");
      throw error;
    }
  }

  static async renewResumedGameLease(
    identity: Pick<RecoveredRoomMappingInput, 'gameId' | 'recoveredRoomId' | 'ownerId' | 'fence'>,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!supabaseKey || !supabase) return false;
    try {
      const { data, error } = await supabase.rpc('renew_resumed_game_lease', {
        p_game_id: identity.gameId, p_recovered_room_id: identity.recoveredRoomId,
        p_owner_id: identity.ownerId, p_claim_fence: identity.fence,
      }).abortSignal(signal);
      return !error && !data?.error && data?.renewed === true;
    } catch { return false; }
  }

  static async renewRecoveredRoomMappingLease(
    input: RecoveredRoomMappingInput,
  ): Promise<{ renewed: boolean; error?: string }> {
    if (!supabaseKey) return { renewed: false, error: 'Supabase service_role no configurado' };

    try {
      const { data, error } = await supabase.rpc("renew_game_recovery_room_mapping_lease", {
        p_game_id: input.gameId,
        p_recovered_room_id: input.recoveredRoomId,
        p_owner_id: input.ownerId,
        p_claim_fence: input.fence,
      });
      if (error) throw error;
      if (data?.error) return { renewed: false, error: String(data.error) };
      return { renewed: data?.renewed === true };
    } catch (error) {
      console.error("[SupabaseService] Error renewing recovered room mapping lease.");
      return { renewed: false, error: String(error) };
    }
  }

  static async createRecoveryIncident(input: RecoveryIncidentInput): Promise<{ success: boolean; recoveryDeadlineAt?: Date; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Supabase service_role no configurado' };

    try {
      const { data, error } = await supabase.rpc("open_game_recovery_incident", {
        p_game_id: input.gameId,
        p_room_id: input.roomId,
        p_detected_at: input.detectedAt.toISOString(),
        p_cause_code: input.causeCode,
      });

      if (error) throw error;
      if (data?.error) return { success: false, error: String(data.error) };
      const recoveryDeadlineAt = data?.recovery_deadline_at
        ? new Date(data.recovery_deadline_at)
        : undefined;
      return { success: true, recoveryDeadlineAt };
    } catch (error) {
      console.error("[SupabaseService] Error creating recovery incident.");
      return { success: false, error: String(error) };
    }
  }

  static async expireRecoveryIncidentAndRefund(
    input: ExpireRecoveryIncidentInput,
  ): Promise<{ success: boolean; status?: string; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Supabase service_role no configurado' };

    try {
      const { data, error } = await supabase.rpc("expire_game_recovery_incident", {
        p_game_id: input.gameId,
        p_refunds: input.refunds.map((refund) => ({
          user_id: refund.userId,
          amount_cents: refund.amountCents,
          operation_id: refund.operationId,
        })),
      });

      if (error) throw error;
      if (data?.error) return { success: false, error: String(data.error) };
      return { success: true, status: data?.status };
    } catch (error) {
      console.error("[SupabaseService] Error expiring recovery incident.");
      return { success: false, error: String(error) };
    }
  }

  static async deriveRecoveryRefunds(gameId: string): Promise<{ success: boolean; refunds?: DerivedRecoveryRefund[]; error?: string }> {
    if (!supabaseKey) return { success: false, error: "Supabase service_role no configurado" };

    try {
      const { data, error } = await supabase.rpc("derive_game_recovery_refunds", {
        p_game_id: gameId,
      });
      if (error) throw error;
      if (!Array.isArray(data)) return { success: false, error: "Refunds persistidos inválidos" };

      const refunds = data.map((refund: { user_id: string; amount_cents: number }) => ({
        userId: refund.user_id,
        amountCents: refund.amount_cents,
      }));
      if (refunds.some((refund) => !refund.userId || !Number.isSafeInteger(refund.amountCents) || refund.amountCents <= 0)) {
        return { success: false, error: "Refunds persistidos inválidos" };
      }
      return { success: true, refunds };
    } catch (error) {
      console.error("[SupabaseService] Error deriving recovery refunds.");
      return { success: false, error: String(error) };
    }
  }

  static async markRecoveryIncidentManualReview(input: { gameId: string; reason: string }): Promise<{ success: boolean; status?: string; updated?: boolean; error?: string }> {
    if (!supabaseKey) return { success: false, error: "Supabase service_role no configurado" };

    try {
      const { data, error } = await supabase.rpc("mark_game_recovery_incident_manual_review", {
        p_game_id: input.gameId,
        p_reason: input.reason,
      });
      if (error) throw error;
      if (data?.error) return { success: false, error: String(data.error) };
      const result: { success: boolean; status?: string; updated?: boolean } = { success: true };
      if (typeof data?.status === "string") result.status = data.status;
      if (data?.updated === true) result.updated = true;
      return result;
    } catch (error) {
      console.error("[SupabaseService] Error marking recovery incident for manual review.");
      return { success: false, error: String(error) };
    }
  }

  static async recordRecoveryRosterCheckpoint(input: RecoveryRosterCheckpointInput): Promise<boolean> {
    return this.writeRecoveryEvidence('record_recovery_roster_checkpoint', input);
  }

  static async recordRecoveryNextTurn(input: RecoveryRosterCheckpointInput): Promise<boolean> {
    return this.writeRecoveryEvidence('record_recovery_next_turn', input);
  }

  private static async writeRecoveryEvidence(rpc: 'record_recovery_roster_checkpoint' | 'record_recovery_next_turn', input: RecoveryRosterCheckpointInput): Promise<boolean> {
    if (!supabaseKey) return false;
    const args = {
      p_game_id: input.gameId, p_room_id: input.roomId, p_owner_id: input.ownerId, p_fence: input.fence,
      p_base_version: input.baseVersion, p_base_state_hash: input.baseStateHash, p_state_hash: input.stateHash,
      p_private_state: input.privateState, p_roster_user_ids: input.rosterUserIds,
    };
    // RPC idempotente. Ante transporte incierto se reenvía la misma captura, nunca una nueva.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { data, error } = await supabase.rpc(rpc, args);
        if (!error) return data?.saved === true && data.checkpoint_version === input.baseVersion + 1;
        if (error.code) return false;
      } catch { /* Puede haberse perdido la respuesta tras el commit. */ }
    }
    return false;
  }

  /** Consulta el resultado durable del comando sin volver a ejecutarlo ni tocar el ledger. */
  static async confirmRecoveryResumed(input: RecoveryResolutionInput, checkpointVersion: number, stateHash: string): Promise<boolean> {
    if (!supabaseKey) return false;
    try {
      const { data, error } = await supabase.rpc('confirm_recovery_resumed', {
        p_game_id: input.gameId, p_recovered_room_id: input.recoveredRoomId,
        p_owner_id: input.ownerId, p_claim_fence: input.fence,
        p_checkpoint_version: checkpointVersion, p_state_hash: stateHash,
      });
      return !error && !data?.error && data?.confirmed === true;
    } catch { return false; }
  }

  static async resolveRecoveryIncident(input: RecoveryResolutionInput): Promise<{ success: boolean; updated: boolean; uncertain?: boolean; error?: string }> {
    if (!supabaseKey) return { success: false, updated: false, error: "Supabase service_role no configurado" };

    try {
      const { data, error } = await supabase.rpc("resolve_game_recovery_incident", {
        p_game_id: input.gameId,
        p_recovered_room_id: input.recoveredRoomId,
        p_owner_id: input.ownerId,
        p_claim_fence: input.fence,
      });
      if (error) throw error;
      if (data?.error && data.success !== true && data.updated !== true) return { success: false, updated: false, error: String(data.error) };
      if (!data?.error && data?.success === true && typeof data.updated === 'boolean') return { success: true, updated: data.updated };
    } catch { /* Un error de transporte no demuestra rollback. */ }
    return { success: false, updated: false, uncertain: true };
  }

  /**
   * Persiste el último estado recuperable de una mano. Este payload es privado
   * del motor: RLS no permite que el panel administrativo lo consulte.
   */
  static async saveRecoveryCheckpoint(input: RecoveryCheckpointInput): Promise<{ success: boolean; error?: string }> {
    if (!supabaseKey) return { success: false, error: "service_role_unconfigured" };
    if (input.checkpointVersion < 1 || input.rosterUserIds.length === 0) {
      return { success: false, error: "Checkpoint de recuperación inválido" };
    }

    try {
      const { data, error } = await supabase.rpc("save_game_recovery_checkpoint", {
        p_game_id: input.gameId,
        p_room_id: input.roomId,
        p_checkpoint_version: input.checkpointVersion,
        p_state_hash: input.stateHash,
        p_private_state: input.privateState,
        p_roster_user_ids: input.rosterUserIds,
      });
      if (error) throw error;
      if (data?.error) return { success: false, error: String(data.error) };
      if (data?.success !== true || data.saved !== true) return { success: false, error: "checkpoint_not_confirmed" };
      return { success: true };
    } catch (error) {
      console.error("[SupabaseService] Error saving recovery checkpoint.");
      return { success: false, error: String(error) };
    }
  }

  /**
   * Distributes the pot to the winner and records the rake atomically
   * via the `award_pot` database RPC. This guarantees that the ledger
   * entries (win credit + rake debit) are created in a single transaction.
   *
   * Returns a structured result so callers can detect persistence failures.
   */
  static async awardPot(
    userId: string,
    payout: number,
    rake: number,
    gameId?: string,
    tableId?: string,
    meta?: { roomId?: string; tableName?: string; operationId?: string; requireReceipt?: boolean; playersPresent?: { odisplayName: string; odisplayAvatar?: string }[] }
  ): Promise<{ success: boolean; balance_after?: number; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Ledger no disponible' };
    try {
      const potDetails = {
        operation_id: meta?.operationId || `${gameId || 'unknown'}-${userId}-${payout}-${rake}`,
        payout,
        rake,
        total: payout + rake,
        table_id: tableId || null,
        room_id: meta?.roomId || null,
        table_name: meta?.tableName || null,
        players_present: meta?.playersPresent || [],
        commission_pct: 0.05
      };

      const request = supabase.rpc('award_pot', {
        p_winner_id: userId,
        p_payout: payout,
        p_rake: rake,
        p_game_id: gameId || null,
        p_table_id: tableId || null,
        p_pot_details: potDetails
      });
      const { data, error } = await (meta?.requireReceipt
        ? request.abortSignal(AbortSignal.timeout(FOUR_CARD_LEDGER_TIMEOUT_MS)) : request);

      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (meta?.requireReceipt && (data?.success !== true || !matchesLedgerMovement(data.win_result, payout + rake)
          || (rake > 0
            ? !matchesLedgerMovement(data.rake_result, -rake)
              || data.win_result.ledger_id === data.rake_result.ledger_id
              || data.win_result.balance_after !== data.rake_result.balance_before
              || data.balance_after !== data.rake_result.balance_after
            : data.balance_after !== data.win_result.balance_after))) {
        return { success: false, error: 'Acuse incompleto del premio' };
      }

      return { success: true, balance_after: data?.balance_after };
    } catch (e) {
      console.error('[SupabaseService] CRITICAL: Failed to persist pot award.');
      return { success: false, error: String(e) };
    }
  }

  /**
   * Records a bet deduction from a player's balance through the immutable ledger.
   */
  static async recordBet(
    userId: string,
    amount: number,
    gameId?: string,
    tableId?: string,
    meta?: { roomId?: string; tableName?: string; phase?: string; operationId?: string }
  ) {
    const mainBet = meta?.phase !== undefined
      && ['APUESTA_4_CARTAS', 'JUEGO_VALIDACION', 'GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL'].includes(meta.phase);
    const durable = meta?.phase === 'PIQUE' || mainBet;
    if (!supabaseKey) {
      return { success: false, error: 'Ledger no disponible', requiresReview: true };
    }
    try {
      const request = supabase.rpc('process_ledger_entry', {
        p_user_id: userId,
        p_amount_cents: amount,
        p_type: 'bet',
        p_direction: 'debit',
        p_game_id: gameId || null,
        p_table_id: tableId || null,
        p_description: meta?.phase ? `Apuesta en mesa (${meta.phase})` : 'Apuesta en mesa',
        p_reference_id: meta?.operationId || `bet-${gameId}-${Date.now()}`,
        p_metadata: {
          room_id: meta?.roomId || null,
          table_name: meta?.tableName || null,
          phase: meta?.phase || null
        }
      });
      const { data, error } = await (mainBet
        ? request.abortSignal(AbortSignal.timeout(FOUR_CARD_LEDGER_TIMEOUT_MS)) : request);

      if (error) throw error;
      if (data?.error) {
        console.warn(`[SupabaseService] Bet rejected.`);
        if (durable && data.error === 'La referencia ya pertenece a otra operación') {
          return { success: false, error: data.error, requiresReview: true };
        }
        return { success: false, error: data.error, isBalanceError: String(data.error).includes('insuficiente') };
      }
      if (durable && !matchesLedgerMovement(data, -amount)) {
        return { success: false, error: 'Acuse incompleto del ledger', uncertain: true };
      }

      return { success: true, balance_after: data?.balance_after };
    } catch (e) {
      console.error('[SupabaseService] Error recording bet.');
      if (durable) return { success: false, error: String(e), uncertain: true };
      return { success: false, error: String(e), isBalanceError: false };
    }
  }

  /**
   * Transfers banda (pique penalty) from losers to the winner atomically
   * via the `transfer_pique_banda` PostgreSQL RPC.
   * This replaces individual recordBet + awardPot calls with a single
   * idempotent transaction to prevent ledger inconsistencies on crashes.
   */
  static async transferPiqueBanda(
    winnerId: string,
    losers: { userId: string; amountCents: number }[],
    gameId: string,
    meta?: { roomId?: string; tableName?: string }
  ): Promise<{ success: boolean; totalBanda?: number; payout?: number; rake?: number; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Supabase service_role no configurado' };
    if (losers.length === 0) return { success: true, totalBanda: 0, payout: 0, rake: 0 };
    try {
      const { data, error } = await supabase.rpc('transfer_pique_banda', {
        p_transfer_id: gameId,
        p_winner_id: winnerId,
        p_losers: losers.map(l => ({ user_id: l.userId, amount_cents: l.amountCents })),
        p_game_id: gameId,
        p_metadata: {
          room_id: meta?.roomId || null,
          table_name: meta?.tableName || null,
          reason: 'banda'
        }
      });

      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      return {
        success: true,
        totalBanda: data?.total_banda,
        payout: data?.payout,
        rake: data?.rake
      };
    } catch (e) {
      console.error('[SupabaseService] transfer_pique_banda failed; no non-atomic fallback will be attempted.');
      return { success: false, error: String(e) };
    }
  }

  /**
   * Liquida el reinicio de pique en una sola transacción: devolución del aporte
   * del único "voy" + banda sin comisión. Distingue tres resultados:
   * - confirmed: la base confirmó (o ya había confirmado) la liquidación.
   * - rejected: la base rechazó sin escribir nada.
   * - uncertain: no hay respuesta fiable; reintentar con el mismo operationId.
   */
  static async settlePiqueRestart(input: PiqueRestartSettlementInput): Promise<PiqueRestartSettlementResult> {
    if (!supabaseKey) return { status: "rejected", errorCode: "service_role_unconfigured", error: "Ledger no disponible" };
    try {
      const { data, error } = await supabase.rpc("settle_pique_restart", {
        p_operation_id: input.operationId,
        p_game_id: input.gameId,
        p_round_no: input.roundNo,
        p_winner_id: input.winnerUserId,
        p_refund_cents: input.refundCents,
        p_payers: input.payers.map((p) => ({ user_id: p.userId, owed_cents: p.owedCents, charged_cents: p.chargedCents })),
        p_metadata: { room_id: input.roomId ?? null, table_name: input.tableName ?? null },
      }).abortSignal(AbortSignal.timeout(10_000));
      if (error) return { status: "uncertain", error: error.message };
      if (!data || typeof data !== "object") return { status: "uncertain", error: "respuesta vacía" };
      const result = data as Record<string, unknown>;
      if (result.success === true) {
        const { refund_cents: refund, banda_total_cents: banda, pending_total_cents: pending } = result;
        if (result.operation_id !== input.operationId || typeof result.idempotent !== "boolean"
          || typeof refund !== "number" || !Number.isSafeInteger(refund) || refund <= 0
          || typeof banda !== "number" || !Number.isSafeInteger(banda) || banda < 0
          || typeof pending !== "number" || !Number.isSafeInteger(pending) || pending < 0) {
          return { status: "uncertain", error: "Acuse de liquidación incompleto o de otra operación" };
        }
        return {
          status: "confirmed",
          idempotent: result.idempotent,
          refundCents: refund,
          bandaTotalCents: banda,
          pendingTotalCents: pending,
        };
      }
      if (result.success === false && typeof result.error_code === "string") {
        return { status: "rejected", errorCode: result.error_code, error: String(result.error ?? "") };
      }
      return { status: "uncertain", error: "respuesta no reconocida" };
    } catch (e) {
      return { status: "uncertain", error: String(e) };
    }
  }

  /**
   * Cobra la banda pendiente del jugador (deudas de pique_banda_debts) en una
   * transacción, con el mismo operationId en cada reintento.
   */
  static async collectPiqueBandaDebts(userId: string, operationId: string): Promise<BandaDebtCollectionResult> {
    if (!supabaseKey) return { status: "rejected", errorCode: "service_role_unconfigured", error: "Ledger no disponible" };
    try {
      const { data, error } = await supabase.rpc("collect_pique_banda_debts", { p_payer_id: userId, p_operation_id: operationId });
      if (error) return { status: "uncertain", error: error.message };
      const result = (data ?? null) as Record<string, unknown> | null;
      if (result?.success === true && Array.isArray(result.collected)) {
        const { idempotent, remaining_cents: remainingCents } = result;
        if (result.error != null || result.error_code != null
          || result.operation_id !== operationId || typeof idempotent !== "boolean"
          || typeof remainingCents !== "number" || !Number.isSafeInteger(remainingCents) || remainingCents < 0) {
          return { status: "uncertain", error: "Acuse de cobro incompleto o de otra operación" };
        }
        // La sala aplica el lote entero al recibirlo. No entregar un prefijo sin validar el resto.
        const seen = new Set<string>();
        const collected = [];
        for (const row of result.collected as unknown[]) {
          const { debt_id: debtId, creditor_id: creditorUserId, amount_cents: amountCents } = (row ?? {}) as Record<string, unknown>;
          if (typeof debtId !== "string" || !debtId.trim() || seen.has(debtId)
            || typeof creditorUserId !== "string" || !creditorUserId.trim() || creditorUserId === userId
            || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
            return { status: "uncertain", error: "Cobro de banda inválido o duplicado" };
          }
          seen.add(debtId);
          collected.push({ debtId, creditorUserId, amountCents });
        }
        return { status: "confirmed", idempotent, remainingCents, collected };
      }
      if (result?.success === false && typeof result.error_code === "string") {
        return { status: "rejected", errorCode: result.error_code, error: String(result.error ?? "") };
      }
      return { status: "uncertain", error: "respuesta no reconocida" };
    } catch (e) {
      return { status: "uncertain", error: String(e) };
    }
  }

  /**
   * Verifica contra el ledger durable que el snapshot de una mano es coherente
   * antes de restaurarla. Lanza si no hay respuesta fiable (el llamador reintenta).
   */
  static async verifyRecoveryFinancials(gameId: string, expected: RecoveryFinancialExpectation): Promise<RecoveryFinancialEvidence> {
    if (!supabaseKey) return { verified: false, gameId, errorCode: "service_role_unconfigured" };
    const { data, error } = await supabase.rpc("verify_game_recovery_financials", {
      p_game_id: gameId,
      p_expected: {
        pot_cents: expected.potCents,
        players: expected.players.map((p) => ({ user_id: p.userId, chips: p.chips, contributed_cents: p.contributedCents, hand_bet_cents: p.handBetCents })),
      },
    });
    if (error) throw new Error(`verificación de recovery incierta: ${error.message}`);
    const result = (data ?? null) as Record<string, unknown> | null;
    if (!result || typeof result.verified !== "boolean") throw new Error("verificación de recovery incierta: respuesta no reconocida");
    return {
      verified: result.verified,
      gameId,
      digest: typeof result.digest === "string" ? result.digest : undefined,
      mismatches: Array.isArray(result.mismatches) ? result.mismatches : undefined,
      errorCode: typeof result.error_code === "string" ? result.error_code : undefined,
    };
  }

  /**
   * Updates player statistics at the end of a match.
   */
  static async updatePlayerStats(userId: string, isWin: boolean, payout: number = 0, rakePaid: number = 0, specialPlay: string | null = null) {
    if (!supabaseKey) return;
    try {
      const { data: stat } = await supabase
        .from('player_stats')
        .select('*')
        .eq('user_id', userId)
        .single();

      const incrementSpecial = (current: number, type: string, targetType: string) =>
        type === targetType ? (current || 0) + 1 : (current || 0);

      const now = new Date().toISOString();

      if (stat) {
        const newCurrentStreak = isWin ? (stat.current_streak || 0) + 1 : 0;
        const newBestStreak = Math.max(stat.best_streak || 0, newCurrentStreak);

        await supabase
          .from('player_stats')
          .update({
            games_played: (stat.games_played || 0) + 1,
            games_won: isWin ? (stat.games_won || 0) + 1 : (stat.games_won || 0),
            total_won_cents: (stat.total_won_cents || 0) + Math.max(0, payout),
            total_lost_cents: isWin ? stat.total_lost_cents : (stat.total_lost_cents || 0) + Math.abs(payout),
            total_rake_paid_cents: (stat.total_rake_paid_cents || 0) + rakePaid,
            current_streak: newCurrentStreak,
            best_streak: newBestStreak,
            primeras_count: incrementSpecial(stat.primeras_count, specialPlay || '', 'primera'),
            chivos_count: incrementSpecial(stat.chivos_count, specialPlay || '', 'chivo'),
            segundas_count: incrementSpecial(stat.segundas_count, specialPlay || '', 'segunda'),
            last_game_at: now
          })
          .eq('user_id', userId);
      } else {
        await supabase
          .from('player_stats')
          .insert({
            user_id: userId,
            games_played: 1,
            games_won: isWin ? 1 : 0,
            total_won_cents: payout > 0 ? payout : 0,
            total_lost_cents: payout < 0 ? Math.abs(payout) : 0,
            total_rake_paid_cents: rakePaid,
            current_streak: isWin ? 1 : 0,
            best_streak: isWin ? 1 : 0,
            primeras_count: specialPlay === 'primera' ? 1 : 0,
            chivos_count: specialPlay === 'chivo' ? 1 : 0,
            segundas_count: specialPlay === 'segunda' ? 1 : 0,
            last_game_at: now
          });
      }
    } catch (e) {
      console.error('[SupabaseService] Error updating stats.');
    }
  }

  /**
   * Saves a replay of the game hand timeline and RNG seed.
   * Writes to both the VPS filesystem (primary) and Supabase (for querying).
   * If one storage fails, the other still persists the data.
   */
  static async saveReplay(
    gameId: string,
    seed: string,
    playerTimeline: any[],
    players: any[],
    adminTimeline?: any[],
    potBreakdown?: Record<string, any>,
    finalHands?: Record<string, any>,
    roomId?: string,
    tableName?: string,
    frames?: ReplayFrame[],
  ) {
    const replayData: ReplayData = {
      version: REPLAY_VERSION,
      game_id: gameId,
      round_number: 1,
      rng_seed: seed,
      timeline: playerTimeline,
      admin_timeline: adminTimeline || playerTimeline,
      players,
      pot_breakdown: potBreakdown || {},
      final_hands: finalHands || {},
      room_id: roomId || null,
      table_name: tableName || null,
      created_at: new Date().toISOString(),
      frames: frames || [],
    };

    // 1. Siempre guardar en filesystem (VPS) — es la fuente primaria de almacenamiento
    const fileSaved = ReplayFileService.save(replayData);
    if (!fileSaved) {
      console.error(`[SupabaseService] CRITICAL: Failed to save replay to filesystem for game: ${gameId}`);
    }

    // 2. Guardar en Supabase para consultas y RLS
    if (!supabaseKey) {
      console.warn(`[SupabaseService] saveReplay: Supabase skipped (no key), filesystem ${fileSaved ? 'OK' : 'FAILED'} — game: ${gameId}`);
      return;
    }

    try {
      // Insertar la grabación
      const { error: replayErr } = await supabase.from('game_replays').insert({
        game_id: gameId,
        round_number: 1,
        rng_seed: seed,
        timeline: playerTimeline,
        admin_timeline: adminTimeline || playerTimeline,
        players,
        pot_breakdown: potBreakdown || {},
        final_hands: finalHands || {},
        room_id: roomId || null,
        table_name: tableName || null,
      });

      if (replayErr) throw replayErr;

      // Frames v2: tabla cerrada a service_role para que el tablero de la
      // repetición no dependa del disco del VPS ni de su retención de 7 días.
      if (frames && frames.length > 0) {
        const { error: framesErr } = await supabase
          .from('game_replay_frames')
          .upsert({ game_id: gameId, version: REPLAY_VERSION, frames });
        if (framesErr) {
          console.error(`[SupabaseService] replay frames save failed (non-fatal, fs=${fileSaved}).`);
        }
      }

    } catch (e: any) {
      console.error(`[SupabaseService] Supabase replay save failed (filesystem ${fileSaved ? 'has backup' : 'ALSO FAILED'}).`);
    }
  }

  /** El cierre se confirma por fila y es independiente de la disponibilidad del replay. */
  static async finishGameSession(gameId: string): Promise<boolean> {
    if (!supabase || !gameId) return false;
    try {
      const { data, error } = await supabase.from('games').update({ status: 'finished' })
        .eq('id', gameId).in('status', ['in_progress', 'finished']).select('id,status')
        .abortSignal(AbortSignal.timeout(5_000)).maybeSingle();
      return !error && data?.id === gameId && data.status === 'finished';
    } catch {
      return false;
    }
  }

  /**
   * Initializes a game session with 'in_progress' status in the database.
   */
  static async createGameSession(gameId: string, tableId: string | undefined): Promise<boolean> {
    if (!supabase || !tableId) return false;
    try {
      const { error: gameErr } = await supabase.from('games').upsert({ id: gameId, table_id: tableId, status: 'in_progress' });
      if (gameErr) throw gameErr;
      return true;
    } catch (e) {
      console.error('[SupabaseService] Error creating game session.');
      return false;
    }
  }

  /**
   * Refunds a player's unsettled bets when a room closes mid-game.
   * Records a 'refund' credit in the immutable ledger.
   */
  /**
   * E-010: cancela la mano y devuelve los aportes netos desde el ledger, en una
   * transacción. Cualquier respuesta no reconocida o perdida es `uncertain`:
   * el llamador debe reintentar con la misma operación, nunca asumir rechazo.
   */
  static async cancelActiveHand(input: { gameId: string; operationId: string; offenderUserId: string | null; reason: string }): Promise<
    | { status: 'cancelled'; refunds: Array<{ userId: string; amountCents: number }>; balances: Array<{ userId: string; balanceCents: number; sequence: number }> }
    | { status: 'manual_review' | 'rejected'; reason: string }
    | { status: 'uncertain' }
  > {
    const safe = (n: unknown, min: number) => Number.isSafeInteger(n) && (n as number) >= min;
    try {
      const { data, error } = await supabase.rpc('cancel_active_hand', {
        p_game_id: input.gameId,
        p_operation_id: input.operationId,
        p_offender_id: input.offenderUserId,
        p_reason: input.reason,
      });
      if (error === null && data && typeof data === 'object') {
        if ((data.status === 'manual_review' || data.status === 'rejected') && typeof data.reason === 'string') {
          return { status: data.status, reason: data.reason };
        }
        // Un reintento idempotente devuelve la operación original.
        if (data.status === 'cancelled' && data.operation_id === input.operationId
            && Array.isArray(data.refunds) && Array.isArray(data.balances)) {
          const refunds = data.refunds.map((r: { user_id?: unknown; amount_cents?: unknown }) => ({ userId: r?.user_id, amountCents: r?.amount_cents }));
          const balances = data.balances.map((b: { user_id?: unknown; balance_cents?: unknown; sequence?: unknown }) =>
            ({ userId: b?.user_id, balanceCents: b?.balance_cents, sequence: b?.sequence }));
          if (refunds.every((r: { userId: unknown; amountCents: unknown }) => typeof r.userId === 'string' && safe(r.amountCents, 1))
              && balances.every((b: { userId: unknown; balanceCents: unknown; sequence: unknown }) =>
                typeof b.userId === 'string' && safe(b.balanceCents, 0) && safe(b.sequence, 1))) {
            return {
              status: 'cancelled',
              refunds: refunds as Array<{ userId: string; amountCents: number }>,
              balances: balances as Array<{ userId: string; balanceCents: number; sequence: number }>,
            };
          }
        }
      }
      console.error('[SupabaseService] Cancelación de mano sin confirmación reconocible');
    } catch (e) {
      console.error('[SupabaseService] Error cancelando la mano.');
    }
    return { status: 'uncertain' };
  }

  static async refundPlayer(
    userId: string,
    amount: number,
    gameId?: string,
    meta?: { roomId?: string; tableName?: string; reason?: string; operationId?: string; requireReceipt?: boolean }
  ) {
    if (!supabaseKey) return { success: false, error: 'Ledger no disponible' };
    if (amount <= 0) return { success: true };
    try {
      const request = supabase.rpc('process_ledger_entry', {
        p_user_id: userId,
        p_amount_cents: amount,
        p_type: 'refund',
        p_direction: 'credit',
        p_game_id: gameId || null,
        p_table_id: null,
        p_description: meta?.reason || 'Reembolso por cierre de sala',
         p_reference_id: meta?.operationId || `refund-${gameId}-${userId}-${meta?.reason || 'room_disposed'}`,
        p_metadata: {
          room_id: meta?.roomId || null,
          table_name: meta?.tableName || null,
          reason: meta?.reason || 'room_disposed'
        }
      });
      const { data, error } = await (meta?.requireReceipt
        ? request.abortSignal(AbortSignal.timeout(FOUR_CARD_LEDGER_TIMEOUT_MS)) : request);

      if (error) throw error;
      if (data?.error) {
        console.warn(`[SupabaseService] Refund failed.`);
        return { success: false, error: data.error };
      }
      if (meta?.requireReceipt && !matchesLedgerMovement(data, amount)) {
        return { success: false, error: 'Acuse incompleto de la devolución' };
      }

      return { success: true, balance_after: data?.balance_after };
    } catch (e) {
      console.error('[SupabaseService] Error refunding player.');
      return { success: false, error: String(e) };
    }
  }

  /**
   * Transferencia desde la mesa vía `transfer_from_table` (idempotente por
   * operationId). Distingue error de negocio (no reintentar) de fallo de red o
   * de base (`retryable`: el cliente reintenta con el mismo operationId).
   */
  static async transferFromTable(input: {
    operationId: string;
    senderId: string;
    roomId: string;
    recipientId: string;
    amountCents: number;
  }): Promise<TransferFromTableResult> {
    if (!supabaseKey) return { success: false, error: 'Supabase no configurado', retryable: false };
    try {
      const { data, error } = await supabase.rpc('transfer_from_table', {
        p_operation_id: input.operationId,
        p_sender_id: input.senderId,
        p_room_id: input.roomId,
        p_recipient_id: input.recipientId,
        p_amount_cents: input.amountCents,
      });
      if (error) {
        console.error('[SupabaseService] transfer_from_table falló.');
        return { success: false, error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true };
      }
      if (typeof data?.error === 'string') return { success: false, error: data.error, retryable: false };
      if (data?.success !== true ||
          data.operation_id !== input.operationId.toLowerCase() ||
          data.recipient_id !== input.recipientId.toLowerCase() ||
          data.amount_cents !== input.amountCents ||
          !Number.isSafeInteger(data.sender_balance_after) || data.sender_balance_after < 0 ||
          typeof data.idempotent !== 'boolean') {
        return { success: false, error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true };
      }
      return {
        success: true,
        idempotent: data.idempotent,
        recipientName: typeof data.recipient_name === 'string' ? data.recipient_name : undefined,
        senderBalanceAfter: data.sender_balance_after,
      };
    } catch (e) {
      console.error('[SupabaseService] transfer_from_table falló.');
      return { success: false, error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true };
    }
  }

  /**
   * Normaliza un teléfono colombiano a formato E.164 (+57...).
   */
  private static normalizePhone(phone: string): string {
    const cleaned = phone.replace(/[^\d+]/g, '');
    if (!cleaned.startsWith('+')) {
      if (cleaned.startsWith('57') && cleaned.length >= 12) return `+${cleaned}`;
      return `+57${cleaned}`;
    }
    return cleaned;
  }

  /**
   * Look up a user by phone number using the `lookup_user_by_phone` RPC.
   * Used by the in-game transfer modal to find recipients without going through HTTP/cookies.
   */
  static async lookupUserByPhone(
    phone: string
  ): Promise<{ success: boolean; userId?: string; name?: string; avatar_url?: string | null; error?: string }> {
    if (!supabaseKey) return { success: false, error: 'Supabase no configurado' };
    try {
      const normalized = this.normalizePhone(phone);
      const { data, error } = await supabase.rpc('lookup_user_by_phone', {
        p_phone: normalized,
      });
      if (error) throw error;
      if (!data || !data.found) {
        return { success: false, error: data?.error || 'Usuario no encontrado' };
      }
      return {
        success: true,
        userId: data.user_id,
        name: data.username,
        avatar_url: data.avatar_url ?? null,
      };
    } catch (e) {
      console.error('[SupabaseService] Error looking up user by phone.');
      return { success: false, error: String(e) };
    }
  }

  /**
   * Validates a short-lived supervision token stored in Redis.
   * Tokens are single-use: consumed (deleted) after successful validation.
   */
  static async validateSupervisionToken(
    token: string,
    roomId: string
  ): Promise<{ valid: boolean; adminId?: string }> {
    if (!token) return { valid: false };
    try {
      // GETDEL makes validation and one-time consumption a single Redis
      // operation, so two concurrent joins cannot reuse the same token.
      const raw = await redis.getdel(`supervision:${roomId}:${token}`);
      if (!raw) return { valid: false };

      const payload = JSON.parse(raw);
      if (payload.roomId !== roomId) return { valid: false };

      return { valid: true, adminId: payload.adminId };
    } catch (e) {
      console.error('[SupabaseService] Error validating supervision token.');
      return { valid: false };
    }
  }

  /**
   * Checks if a user has an active sanction that blocks table access.
   * Access is denied when the sanction check cannot be completed.
   */
  static async checkTableAccess(
    userId: string
  ): Promise<{ blocked: boolean; sanctionType?: string; reason?: string; expiresAt?: string }> {
    const unavailable = {
      blocked: true,
      sanctionType: 'access_check_unavailable',
      reason: 'No se pudo verificar el acceso a la mesa',
    } as const;

    if (!supabaseKey || !userId) return unavailable;
    try {
      const { data, error } = await supabase.rpc('check_table_access', {
        p_user_id: userId,
      });
      if (error) throw error;
      // La RPC es un SELECT ... LIMIT 1: sin sanción activa devuelve `null`.
      // Un error sigue cerrando el acceso; solo una respuesta exitosa vacía lo permite.
      if (data === null) return { blocked: false };
      if (typeof data?.blocked !== 'boolean') throw new Error('Respuesta inválida de check_table_access');
      if (data && data.blocked) {
        return {
          blocked: true,
          sanctionType: data.sanction_type,
          reason: data.reason,
          expiresAt: data.expires_at,
        };
      }
      return { blocked: false };
    } catch (e) {
      console.error('[SupabaseService] Error checking table access (fail-closed).');
      return unavailable;
    }
  }
}
