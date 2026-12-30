import type { Client } from 'colyseus';
import { BetaSessionGuard } from '../services/SessionEnforcer';
import { recordRoomEvent } from '../services/RoomObservability';
import { MesaRoom } from './MesaRoom';
import { cancelPendingPlayerReconnection, reapplyVoiceMute } from './core/ConnectionManager';
import { HAND_LIMIT_CENTS } from './core/hand-budget';
import { MIN_BALANCE_CENTS } from './core/constants';
import { SupabaseService } from '../services/SupabaseService';
import { recoveryPermit } from '../services/RecoveryPolicy';
import { isDraining, isEngineReady } from '../runtime-state';

const denoms = [100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000];
const invalidTable = 'Mesa no disponible. Actualiza el lobby.';

function readCatalogRow(row: unknown, expectedName?: string) {
  if (!row || typeof row !== 'object') throw new Error(invalidTable);
  const {
    id, name, is_active, game_type, table_category, max_players: maxPlayers,
    min_entry_cents: minEntry, min_pique_cents: minPique, disabled_chips: disabledChips,
  } = row as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
      || typeof name !== 'string' || !name.trim() || name.length > 80
      || (expectedName !== undefined && (name !== expectedName || is_active !== true))
      || (game_type !== 'primera_28' && game_type !== 'primera')
      || (table_category !== 'common' && table_category !== 'custom')
      || typeof maxPlayers !== 'number' || !Number.isInteger(maxPlayers) || maxPlayers < 3 || maxPlayers > 7
      || typeof minPique !== 'number' || !Number.isSafeInteger(minPique) || minPique <= 0 || minPique > HAND_LIMIT_CENTS
      || typeof minEntry !== 'number' || !Number.isSafeInteger(minEntry) || minEntry < minPique
      || minPique % 100_000 !== 0 || minEntry % 100_000 !== 0
      || !Array.isArray(disabledChips) || disabledChips.length >= denoms.length
      || new Set(disabledChips).size !== disabledChips.length || !disabledChips.every(chip => denoms.includes(chip))
      || (table_category === 'common' && (minEntry !== MIN_BALANCE_CENTS || minPique !== 500_000 || disabledChips.length))) {
    throw new Error(invalidTable);
  }
  return { id, tableName: name, maxPlayers, minEntry, minPique, disabledChips, isCustom: table_category === 'custom' };
}

async function authorizeCreation(options: Record<string, unknown>) {
  const { tableName, userId, accessToken, recovery, recoveryContext } = options;
  // Una sustitución interna puede rescatar la mano aunque la mesa se haya
  // desactivado. La autorización no viaja en JSON ni la concede el cliente.
  if (options.recoveryPermit === recoveryPermit && recovery && typeof recovery === 'object'
      && 'currentGameId' in recovery && typeof recovery.currentGameId === 'string') {
    const table = readCatalogRow(await SupabaseService.getRecoveryTable(recovery.currentGameId));
    return { ...table, recovery, recoveryContext };
  }
  if (!isEngineReady() || isDraining()) throw new Error(invalidTable);
  if (recovery !== undefined || recoveryContext !== undefined || options.spectator
      || typeof tableName !== 'string' || !tableName.trim() || tableName.length > 80
      || typeof userId !== 'string' || !userId || typeof accessToken !== 'string' || !accessToken
      || !await SupabaseService.getVerifiedPlayerDevice(accessToken, userId)
      || !await SupabaseService.canJoinBeta(userId)) throw new Error('Acceso denegado a la mesa de Beta 1.');
  return readCatalogRow(await SupabaseService.getBetaTable(tableName), tableName);
}

// Beta 1 despliega un único proceso de Colyseus. Comprobar y reservar sin
// await entre ambos pasos incluye las altas concurrentes aún no publicadas.
const openTables = new Set<string>();
export class BetaMesaRoom extends MesaRoom {
  private admissionClosed = false;
  private readonly joining = new Set<string>();
  private readonly joiningSpectators = new Set<string>();
  override readonly sessions: BetaSessionGuard = new BetaSessionGuard(this, reapplyVoiceMute);

  override async onAuth(client: Client, options: Record<string, unknown>) {
    if (options?.spectator === true) return super.onAuth(client, options);
    const userId = options?.userId;
    if (typeof userId !== 'string' || (this.recoveryLocked && !this.recoveryRosterUserIds.includes(userId))) {
      throw new Error('Identidad de jugador no verificada');
    }
    const device = await SupabaseService.getVerifiedPlayerDevice(options.accessToken, userId);
    if (!device) throw new Error('Sesión de jugador no verificada');
    options.deviceId = device;
    return true;
  }

  override async onJoin(client: Client, options: Record<string, unknown>) {
    // El token corto puede haberse consumido aunque la plaza siga en gracia.
    // Reservar antes del primer await y contar cada identidad una sola vez.
    const occupied = new Set(this.joining);
    for (const player of this.state.players.values()) occupied.add(player.supabaseUserId);
    // Los transportes temporales solo sustituyen conexiones de titulares.
    const observers = new Set([...this.joiningSpectators, ...this.spectators.keys()]);
    const full = occupied.size + observers.size >= this.state.maxPlayers + 1;
    if (options?.spectator === true) {
      if (full) throw new Error('Mesa completa');
      this.joiningSpectators.add(client.sessionId);
      try {
        return await super.onJoin(client, options);
      } finally {
        this.joiningSpectators.delete(client.sessionId);
      }
    }
    const id = options?.userId;
    if (typeof id !== 'string' || !id || this.joining.has(id)) throw new Error('Ingreso no disponible');
    if (options.returnOnly === true && !occupied.has(id)) throw new Error('No hay una reserva vigente para tu cuenta.');
    if (!occupied.has(id) && (full || occupied.size >= this.state.maxPlayers)) throw new Error('Mesa completa');
    this.joining.add(id);
    try {
      await super.onJoin(client, options);
    } finally {
      this.joining.delete(id);
    }
  }

  // Colyseus resuelve allowReconnection antes de llamar a este método.
  // Ambos caminos esperan la misma lectura antes de aceptar mensajes o cartas.
  async onReconnect(client: Client) {
    if (!await this.sessions.canRestore(client)) throw new Error('Sesión de jugador no verificada');
  }

  override async onCreate(options: Record<string, unknown>) {
    const config = await authorizeCreation(options);
    if (isDraining() || this.admissionClosed) throw new Error(invalidTable);
    if (openTables.has(config.id)) throw new Error('Esta mesa ya está abierta. Actualiza el lobby.');
    if (openTables.size >= 5) throw new Error('Capacidad completa. Ya hay cinco mesas abiertas. Únete a una mesa disponible.');
    openTables.add(config.id);
    this.catalogTableId = config.id;
    this.maxClients = config.maxPlayers;
    try {
      const recovered = 'recovery' in config ? config.recovery : undefined;
      const game = recovered && 'currentGameId' in recovered && typeof recovered.currentGameId === 'string'
        ? recovered.currentGameId : undefined;
      this.references = await SupabaseService.trackingRoom(this.roomId, config.id, game);
      if (isDraining() || this.admissionClosed) throw new Error(invalidTable);
      await super.onCreate(config);
      // Conservar un transporte de supervisión o sustitución en caliente.
      // ConnectionManager añade temporalmente los de las reservas en gracia.
      this.maxClients = config.maxPlayers + 1;
      this.sessionHeartbeat = this.clock.setInterval(() => void this.sessions.reconcile(), 10_000);
      recordRoomEvent(this, 'room_created');
    } catch (error) {
      this.releaseSlot();
      throw error;
    }
  }

  private releaseSlot() {
    if (this.catalogTableId) openTables.delete(this.catalogTableId);
    this.catalogTableId = undefined;
  }

  override onDispose() {
    this.admissionClosed = true;
    if (this.catalogTableId && this.state) recordRoomEvent(this, 'room_disposed');
    this.releaseSlot();
    // Colyseus también descarta las solicitudes rechazadas antes de crear estado.
    if (this.state) {
      for (const id of this.state.players.keys()) cancelPendingPlayerReconnection(this, id);
      return super.onDispose();
    }
  }
}
