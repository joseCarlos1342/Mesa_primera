import { updateCommunityTable } from "../services/community-tables";
import { Room, Client, SchemaSerializer } from "colyseus";
import { GameState, LateralAward, Player } from "../schemas/GameState";
import { SupabaseService, type RecoveryWriter, type RecoveryFinancialEvidence, type RecoveryFinancialExpectation } from "../services/SupabaseService";
import { AlertService } from "../services/AlertService";
import { createRedisSubscriber } from "../services/redis";
import type Redis from "ioredis";
import * as crypto from "crypto";
import { evaluateHand, compareHands, resolveHandWinners } from "./combinations";
import { createDeck as createDeckPure, shuffleDeck as shuffleDeckPure } from "./core/DeckManager";
import {
  calculateSidePots as calculateSidePotsPure, contributionLevels, mainDepartureRequiresReview, planPotAwards,
  separatePiqueDepartureRequiresReview, winnerStakeAtLevel,
} from "./core/PotManager";
import { activeDealContains, discardDepartureRequiresReview, lockInterruptedDeal, startDealGeneration } from "./core/DealParticipants";
import { removeModeratedPlayer, handleAdminKick, handleAdminMute, handleAdminUnmute, handleAdminBan, handleDeleteRoom, handleAdminResolvePlayer, handleSanctionKick } from "./commands/AdminCommand";
import { handleProposePique, handleVotePique } from "./commands/PiqueVotingCommand";
import { handleLookupPlayer } from "./commands/LookupCommand";
import { handleTransfer } from "./commands/TransferCommand";
import { handleToggleReady, handleAbandon, handleRequestResync, connectedPlayer } from "./commands/RoomLifecycleCommand";
import { handleDismissShowdown, handleShowMuck, handleDeclararJuego, handleDismissReveal, handleLlevoJuego, handlePasoJuegoResponse, handleJuegoValidationResponse } from "./commands/ShowdownCommand";
import { canBetAll, handlePlayerAction } from "./commands/PlayerActionCommand";
import { setupSessionKickListener, handleSessionKick } from "../services/SessionEnforcer";
import { WALLET_CREDIT_CHANNEL, clearWalletCursor, hasPendingWalletSync, setWalletCursor, syncAllSeatedWallets } from "./core/WalletSync";
import {
  checkPendingRecharges, clearWaitingRoomTimers, collectBandaDebts, createWaitingRoomState, handleBrokeChoice, handleRechargeWaitVote,
  handleSpectatorVote, isWaitingForRecharge, markBrokePlayers, onPlayerChipsChanged, onWaitingRoomPlayerRemoved,
} from "./core/WaitingRoom";
import { releaseAllTableSeats, releaseTableSeat, startTableSeatHeartbeat } from "./core/TableSeats";
import { handleConnectionJoin, handleConnectionLeave } from "./core/ConnectionManager";
import {
  revealBottomCardPhase,
  canticosPhase,
  reemplazoDescartePhase,
  completarPhase,
  descartePhase,
  declararJuegoPhase,
  apuesta4CartasPhase,
  guerraJuegoPhase,
  guerraPhase,
  showdownPhase,
  sorteoPhase,
  piquePhase,
  enterPhase,
} from "./phases";
import { SnapshotBuilder, type AnimationHint, type StateLike } from "../services/ReplayV2";
import { MIN_BALANCE_CENTS, COLYSEUS_CONSENTED_CLOSE_CODE, TURN_TIMEOUT_SECONDS, SHOWDOWN_TIMEOUT_SECONDS, MAX_LEDGER_ENTRY_CENTS } from "./core/constants";
import { isRecoverableGamePhase, stableJson, type RecoveryRoomContext } from "../services/RecoveryPolicy";
import { isRecoverySnapshotV1 } from "./core/RecoverySnapshot";
import { rememberDepartedVoice, resolveVoiceAuthorization, type VoiceAuthorizationResult } from "./voice-authorization";

type CancellationReceipt = { outcome?: "hand_cancelled" | "unconfirmed" };

export interface MesaMetadata {
  tableName: string;
  minPlayers: number;
  maxPlayers: number;
  activePlayers: number;
  totalReservedSeats: number;
  /** Mínimo de saldo para entrar a la mesa (en centavos). 0 = usa el default global. */
  minEntry: number;
  /** Pique mínimo configurado por el admin (en centavos). */
  minPique: number;
  /** Fichas deshabilitadas (denominaciones en centavos). Lista vacía = todas habilitadas. */
  disabledChips: number[];
  /** Si fue creada como mesa personalizada por el admin. */
  isCustom: boolean;
}

export interface RecoveryPlayerSnapshot {
  sessionId: string;
  publicState: Pick<Player, "id" | "nickname" | "avatarUrl" | "isFolded" | "hasActed" | "isReady" | "isWaiting" | "isAllIn" | "passedWithJuego" | "chips" | "roundBet" | "turnOrder" | "cardCount" | "revealedCards">;
  serverState: Pick<Player, "cards" | "deviceId" | "pendingDiscardCards" | "supabaseUserId" | "totalMainBet" | "declaredJuego" | "declinedGuerraJuegoBet">
    & Partial<Pick<Player, "declinedApuesta4Bet">>;
}

export interface RecoverySnapshotV1 {
  recoveryProtocol?: 2;
  table?: Pick<MesaMetadata, "tableName" | "minEntry" | "minPique" | "disabledChips" | "isCustom">;
  version: 1;
  gameState: Omit<Pick<GameState, "phase" | "dealerId" | "activeManoId" | "pot" | "piquePot" | "turnPlayerId" | "minPlayers" | "maxPlayers" | "countdown" | "lastSeed" | "lastAction" | "showdownTimer" | "currentMaxBet" | "highestBetPlayerId" | "isFirstGame" | "bottomCard" | "minPique" | "proposedPique" | "proposedPiqueBy" | "piqueVotesFor" | "piqueVotesAgainst" | "piqueVotersTotal">, "players">;
  players: RecoveryPlayerSnapshot[];
  deck: string[];
  seatOrder: string[];
  currentGameId: string;
  rosterUserIds: string[];
  runtime: {
    apuesta4OriginalManoId: string;
    pasoPendienteIds: string[];
    currentTimeline: unknown[];
    rngCounter: number;
    juegoCallers: string[];
    pendingPiqueWinnerId: string;
    pendingPiqueWinnerIds: string[];
    pendingPiqueContestantIds: string[];
    pendingPiqueContinuation: "DESCARTE" | "CLEANUP" | "REOPEN_BETTING";
    pendingPiqueReopenCallers: { playerId: string; amount: number }[];
    pendingLlevoJuegoPlayerId: string;
    piqueVoters: Array<[string, boolean]>;
    piqueProposerId: string;
    piquePassPlayerIds: string[];
    piquePreBetPasserIds: string[];
    piqueReopenActive: boolean;
    piqueReopenPendingIds: string[];
    dealerRotatedThisGame: boolean;
    piqueRestartCount: number;
    piqueFoldCount: Array<[string, number]>;
    forcedShowdownRevealWinnerId: string;
    pendingPasoJuegoPlayerId: string;
    pendingPasoJuegoPhase: string;
    phaseBeforePiqueReveal: string;
    /** Ausentes en checkpoints de versiones anteriores del motor. */
    piqueRoundNo?: number;
    piqueContributions?: Array<[string, number]>;
    piqueStaked?: Array<[string, number]>;
    pendingPiqueSettlement?: PendingPiqueSettlement | null;
  };
}

export interface PendingPiqueSettlement {
  operationId: string;
  gameId: string;
  roundNo: number;
  winnerSessionId: string;
  winnerUserId: string;
  refundCents: number;
  payers: { sessionId: string; userId: string; owedCents: number; chargedCents: number }[];
  aborting: boolean;
  attempts: number;
}

type ClosingRefund = { userId: string; amount: number; origin: 'main' | 'pique' };

// Un cambio de transporte es válido. Los valores que determinaron el reparto
// deben permanecer estables mientras se esperan los recibos del ledger.
function betSnapshot(player: Player) {
  const { id, supabaseUserId, roundBet, totalMainBet, chips, cards, isAllIn, declaredJuego,
    hasActed, declinedGuerraJuegoBet } = player;
  return { id, supabaseUserId, roundBet, totalMainBet, chips, cards, isAllIn, declaredJuego,
    hasActed, declinedGuerraJuegoBet };
}

export class MesaRoom extends Room<{ state: GameState, metadata: MesaMetadata }> {
  maxClients = 7;
  public countdownTimer?: any;
  /** Timer de auto-acción: al expirar, el servidor ejecuta la acción por defecto del jugador. */
  public turnTimer?: any;
  /** Timer de showdown: al expirar (30s), el servidor avanza automáticamente a LOBBY. */
  public showdownAutoTimer?: any;
  public currentGameId: string = crypto.randomUUID();
  public references?: { room: string; table?: string; game?: string };

  private async publishReferences(gameId?: string) {
    try {
      const refs = await SupabaseService.trackingRoom(this.roomId, this.metadata?.tableName ?? 'Mesa VIP', gameId);
      if (!refs || this.roomDisposed || (gameId && gameId !== this.currentGameId)) return;
      if (!gameId && this.references?.game) return;
      this.references = refs;
      for (const [sessionId, client] of this.clientMap) {
        if (this.state.players.has(sessionId) && !this.spectators.has(sessionId)) {
          client.send('room-references', { ...refs, game: this.state.phase === 'LOBBY' ? undefined : refs.game });
        }
      }
    } catch {
      // Una etiqueta no confirma ni reintenta un pago o una mano.
    }
  }
  public currentTimeline: any[] = [];
  /** Versión monotónica del último checkpoint durable de recuperación. */
  private recoveryCheckpointVersion = 0;
  private recoveryGameSessionReady = false;
  private closedGameId?: string;
  private introBeforeGameCreation?: string;
  public transfersInFlight = 0;
  /** Usuarios con una transferencia de mesa en vuelo (una por usuario). */
  public transferringUserIds = new Set<string>();
  private recoveryGameCreation?: Promise<void>;
  private discardRecoveryReplacementWithoutRefund = false;
  private recoveryContext?: RecoveryRoomContext;
  private verifiedRecovery = false;

  public get recoveryWriter(): RecoveryWriter | undefined {
    if (!this.verifiedRecovery || !this.recoveryContext || this.restoredGameId !== this.currentGameId) return;
    const { ownerId, fence } = this.recoveryContext;
    return { roomId: this.roomId, ownerId, fence };
  }
  private recoveryBaseHash?: string;
  private restoredSeats?: { users: string[]; mano: number; turn: number; phase: string };
  private recoveredTurnBase?: { gameId: string; version: number; hash: string };
  private restoredGameId?: string;
  private roomDisposed = false;
  private preservingHandOnShutdown = false;
  public get isDisposedForJoin(): boolean { return this.roomDisposed || this.preservingHandOnShutdown; }
  private leaseTimer?: ReturnType<typeof setTimeout>;
  private leaseRequest?: AbortController;
  private recoveryRosterGeneration = 0;
  private recoveryRosterInFlight?: Promise<void>;
  public recoveryRosterUserIds: string[] = [];
  /** Impide continuar la mano hasta que el roster del checkpoint vuelva a la mesa. */
  public recoveryLocked = false;
  /** Bloqueo local, no durable: requiere revisión financiera manual. */
  private financialLockState = false;
  /** Cuenta cada bloqueo financiero, venga de donde venga, para no levantar uno ajeno. */
  private financialLockEpoch = 0;
  public get financialReviewLocked(): boolean { return this.financialLockState; }
  public set financialReviewLocked(value: boolean) {
    if (value) this.financialLockEpoch += 1;
    this.financialLockState = value;
  }
  private recoveryCheckpointQueue: Promise<boolean> = Promise.resolve(false);
  /** Snapshots normalizados por evento para reconstruir visualmente la partida (Replay v2). */
  public snapshotBuilder = new SnapshotBuilder();
  /** RNG state tracker: incremented per action for admin audit trail */
  public rngCounter: number = 0;
  /**
   * Orden estable de asientos (por orden de entrada).
   * Garantiza que la rotación de La Mano sea siempre "al jugador de la derecha",
   * independientemente del orden interno del MapSchema.
   */
  public seatOrder: string[] = [];
  /** Mazo privado del servidor (nunca sincronizado a los clientes). */
  public deck: string[] = [];
  /** Mapa de clientes conectados para el envío de mensajes privados. */
  public clientMap = new Map<string, Client>();
  /** Cola única de acciones async para evitar carreras dentro de una sala. */
  public actionQueue: Promise<void> = Promise.resolve();
  /** Escrituras de apuesta fuera de la cola de acciones (validación de juego). */
  public ledgerWritesInFlight = 0;
  public openingBetInFlightUserId = '';
  public closingAwardsInFlight = false;
  private closingRefundInFlight = false;
  private closingRefundTask?: Promise<void>;
  private earlyAwardsPublished = false;
  private uncalledRefundInFlight = false;
  /** E-010: operación de cancelación pendiente; se reutiliza al reintentar. */
  private pendingHandCancellation: { gameId: string; operationId: string; target: string | null; reason: string } | null = null;
  private handCancellationInFlight: { run: Promise<boolean>; receipt: CancellationReceipt } | null = null;
  /** Espectadores admin (no reciben cartas, solo observan estado público). */
  public spectators = new Map<string, Client>();
  /** Identidad Supabase de cada espectador admin activo, indexada por sesión. */
  public spectatorAdminIds = new Map<string, string>();
  /** Jugadores silenciados por moderación durante la vida de la sala. */
  public mutedPlayerIds = new Set<string>();

  public authorizeVoiceParticipant(userId: string): VoiceAuthorizationResult {
    return resolveVoiceAuthorization(
      this.state.players.values(),
      this.spectatorAdminIds.values(),
      userId,
    );
  }
  /** Jugadores que ganaron el pique por doble-paso con juego. */
  public juegoCallers: string[] = [];
  /** ID del ganador del pique pendiente de decidir mostrar/ocultar cartas. */
  public pendingPiqueWinnerId: string = "";
  /** Ganadores pendientes del pique diferido de APUESTA_4_CARTAS (1 o varios en empate). */
  public pendingPiqueWinnerIds: string[] = [];
  /** Contestants revelados del pique diferido de APUESTA_4_CARTAS. */
  public pendingPiqueContestantIds: string[] = [];
  /** Continuación tras cerrar el reveal del pique diferido. */
  public pendingPiqueContinuation: "DESCARTE" | "CLEANUP" | "REOPEN_BETTING" = "DESCARTE";
  /** Callers pendientes de aplicar cuando el pique se resolvió visualmente primero. */
  public pendingPiqueReopenCallers: { playerId: string; amount: number }[] = [];
  private apuesta4PiqueClosing = false;
  public apuesta4CleanupPending = false;
  private readonly apuesta4CreditsInFlight = new Set<string>();
  public hasPendingApuesta4Credit(userId: string): boolean {
    return this.apuesta4CreditsInFlight.has(userId);
  }
  public get apuesta4DismissBlocked(): boolean {
    return this.apuesta4PiqueClosing || this.apuesta4CleanupPending || this.closingRefundInFlight;
  }
  /** ID del jugador que declaró "llevo juego" en DESCARTE, pendiente de dismiss. */
  public pendingLlevoJuegoPlayerId: string = "";
  public pendingShowdownData: { overallWinnerId: string; potWinners: any[]; totalPayout: number; totalRake: number; activePlayers: Player[]; persisted?: boolean } | null = null;
  /** H2: el principal queda reservado; el lateral se apuesta aparte, sin cobrar hasta el cierre. */
  private declarationLateral: {
    gameId: string;
    principalUserId: string;
    lateralUserIds: string[];
    principalAmount: number;
    principalStake: number;
    integratedPique: number;
    readyToFinish?: boolean;
    settlement?: { winnerId: string; userId: string; potAmount: number; payout: number; rake: number; operationId: string }[];
    settled?: boolean;
  } | null = null;
  public get hasDeclarationLateral(): boolean { return this.declarationLateral !== null; }
  /** Votación democrática del pique fijo. */
  public piqueVoters = new Map<string, boolean>();
  public piqueProposerId: string = "";
  /** Jugadores que dijeron "paso" en la ronda de PIQUE actual (para cobro de Banda). */
  public piquePassPlayerIds = new Set<string>();
  /** Jugadores que pasaron ANTES de que hubiera apuesta fija (candidatos a reapertura). */
  public piquePreBetPasserIds = new Set<string>();
  /** Indica si estamos en reapertura de PIQUE (passers previos deben reconfirmar). */
  public piqueReopenActive = false;
  /** IDs de jugadores pendientes de reconfirmar durante la reapertura de PIQUE. */
  public piqueReopenPendingIds = new Set<string>();
  /** Bandera para evitar doble rotación si la Mano Definitiva ya rotó durante la partida */
  public dealerRotatedThisGame = false;
  /** Contador de reinicios consecutivos del pique para evitar bucle infinito */
  public piqueRestartCount = 0;
  private static readonly MAX_PIQUE_RESTARTS = 10;
  /** Plazos de la sala de espera para jugadores sin saldo (configurables en tests). */
  public static WAITING_ROOM_TIMEOUTS_MS = {
    brokeChoice: 60_000, spectatorVote: 30_000, rechargeWaitVote: 30_000, minuteMs: 60_000, rechargePoll: 15_000,
    debtRetry: 1_000,
  };
  public waitingRoom = createWaitingRoomState();
  public waitingRoomTimeouts() { return MesaRoom.WAITING_ROOM_TIMEOUTS_MS; }
  public onPlayerChipsChanged(sessionId: string) { return onPlayerChipsChanged(this, sessionId); }
  public collectBandaDebts(sessionId: string, operationId?: string) { return collectBandaDebts(this, sessionId, operationId); }
  public checkPendingRecharges() { return checkPendingRecharges(this); }
  public clearWaitingRoomTimers() { clearWaitingRoomTimers(this); }
  /** Esperas entre reintentos de una liquidación de pique con resultado incierto. */
  public static PIQUE_SETTLEMENT_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
  /** Número de reparto de pique dentro de la partida (identidad durable de ronda). */
  public piqueRoundNo = 0;
  /** Aportes de pique confirmados por el ledger en la ronda actual, por sesión. */
  public piqueContributions = new Map<string, number>();
  /** Aporte acumulado de cada sesión al pique de esta mano; base de la comisión sobre lo ganado. */
  public piqueStaked = new Map<string, number>();
  /** Liquidación de reinicio de pique enviada y aún no confirmada. */
  public pendingPiqueSettlement: PendingPiqueSettlement | null = null;
  private piqueSettlementInFlight?: Promise<void>;
  /** Tabla de transiciones puras entre fases de apuesta (consumida por getNextPhaseCallback). */
  private static readonly NEXT_PHASE_TRANSITIONS: Record<string, string> = {
    GUERRA: "CANTICOS",
    CANTICOS: "DECLARAR_JUEGO",
    GUERRA_JUEGO: "SHOWDOWN",
  };
  /** Contador de veces que cada jugador se botó en PIQUE (persistente entre reinicios) */
  public piqueFoldCount = new Map<string, number>();
  /** Jugadores con "paso provisional" en APUESTA_4_CARTAS cuando quedan jugadores detrás por actuar */
  public pasoPendienteIds = new Set<string>();
  /** Ganador único que debe mostrar obligatorio por llegar a showdown con juego declarado. */
  public forcedShowdownRevealWinnerId: string = "";
  /** Jugador pendiente de decidir Llevo Juego / No Llevo en resolución inmediata */
  public pendingPasoJuegoPlayerId: string = "";
  /** Fase en la que se inició la resolución inmediata de paso-juego */
  public pendingPasoJuegoPhase: string = "";
  /** Fase desde la que se entró a PIQUE_REVEAL para saber a dónde volver */
  public phaseBeforePiqueReveal: string = "";
  /** La Mano original al entrar a APUESTA_4_CARTAS, usada para desempates del pique. */
  public apuesta4OriginalManoId: string = "";
  // ── JUEGO_VALIDACION: re-pregunta a todos tras all-check con juego ──
  /** Jugadores pendientes de responder en la fase JUEGO_VALIDACION. */
  public juegoValidationPendingIds = new Set<string>();

  private getPlayers(): Player[] {
    return Array.from(this.state.players.values() as IterableIterator<Player>);
  }

  private getPlayerEntries(): Array<[string, Player]> {
    return Array.from(this.state.players.entries() as IterableIterator<[string, Player]>);
  }

  private getPlayerIds(): string[] {
    return Array.from(this.state.players.keys() as IterableIterator<string>);
  }
  /** Respuestas recibidas: playerId → { action, amount? } */
  public juegoValidationResponses = new Map<string, { action: string; amount?: number; userId?: string }>();
  /** IDs de jugadores con juego (para saber quiénes ven el botón "Cantar"). */
  public juegoValidationPlayersWithJuego: string[] = [];
  /** Timer de timeout para la fase JUEGO_VALIDACION. */
  public juegoValidationTimer?: any;
  /** Apuesta efectiva (minPique) del caller con juego en Caso B. */
  public juegoValidationEffectiveBet: number = 0;
  /** ID del caller que ganó el pique implícitamente en Caso B. */
  public juegoValidationCallerId: string = "";
  /** Redis subscriber for single-session kick events */
  public redisSub?: Redis;

  async onCreate(options: any) {
    this.setState(new GameState());

    // Configuración personalizada del admin
    const customMinPique = options.minPique ? Number(options.minPique) : 500_000;
    const customMinEntry = options.minEntry ? Number(options.minEntry) : MIN_BALANCE_CENTS;
    const disabledChips: number[] = Array.isArray(options.disabledChips) ? options.disabledChips : [];
    const isCustom = !!options.isCustom;

    // Aplicar pique mínimo personalizado al estado
    this.state.minPique = customMinPique;

    // Configurar metadatos para el Lobby
    this.setMetadata({
      tableName: options.tableName || "Mesa VIP",
      minPlayers: (this.state as any).minPlayers,
      maxPlayers: (this.state as any).maxPlayers,
      activePlayers: 0,
      totalReservedSeats: 0,
      minEntry: customMinEntry,
      minPique: customMinPique,
      disabledChips,
      isCustom,
    });

    // Inicializar baraja de 28 cartas
    // Primera usa: 1 (As), 3, 4, 5, 6, 7, y figuras (10, 11, o 12) para completar 7 por palo
    // O según la variante más común de 28: 1, 2, 3, 4, 5, 6, 7
    this.createDeck();

    if (options.recovery) {
      // Solo se restaura un snapshot que el ledger durable confirma.
      if (!isRecoverySnapshotV1(options.recovery)) throw new Error("Snapshot de recuperación inválido");
      const context: unknown = options.recoveryContext;
      if (context !== undefined && !this.isRecoveryRoomContext(context)) throw new Error("Contexto de recuperación inválido");
      this.verifiedRecovery = options.recovery.recoveryProtocol === 2;
      if (options.requireRecoveryClaim && !this.verifiedRecovery) throw new Error("Captura sin autorización");
      const baseHash = crypto.createHash('sha256').update(stableJson(options.recovery)).digest('hex');
      if (this.verifiedRecovery) {
        if (!context || !await SupabaseService.validateGameRecoveryClaim(options.recovery.currentGameId,
            context.checkpointVersion, baseHash, context.ownerId, context.fence)) throw new Error("Recuperación sin permiso vigente");
        if (options.recovery.table) await this.setMetadata(options.recovery.table);
        await this.setPrivate(true);
      }
      const evidence = await SupabaseService.verifyRecoveryFinancials(
        options.recovery.currentGameId, MesaRoom.recoveryFinancialExpectation(options.recovery));
      if (this.roomDisposed) throw new Error("Sala cerrada durante la recuperación");
      if (!evidence.verified) {
        console.error(`[MesaRoom] Recuperación sin evidencia financiera: ${evidence.errorCode ?? 'ledger_mismatch'}`);
      }
      this.restoreFromRecoverySnapshot(options.recovery, evidence);
      if (context !== undefined) {
        this.recoveryContext = context;
        this.recoveryBaseHash = baseHash;
        this.recoveryCheckpointVersion = context.checkpointVersion;
      }
    }

    void this.publishReferences(this.restoredGameId || undefined);

    // ── Subscribe to single-session kick events ──
    setupSessionKickListener(this);
    this.seatHeartbeat = startTableSeatHeartbeat(this);

    this.onMessage("delete-room", async (client, message) => {
      if (this.recoveryLocked || (this.financialReviewLocked && !this.hasPendingHandCancellation())) return;
      await handleDeleteRoom(this, client, message);
    });

    // Un transporte anterior puede conservar el mismo sessionId tras el regreso.
    const canPlay = (client: Client) => !this.state.adminPaused && !this.recoveryLocked
      && !this.financialReviewLocked && !!connectedPlayer(this, client);

    this.onMessage("toggleReady", (client, message) => {
      if (!canPlay(client)) return;
      handleToggleReady(this, client, message);
    });

    // ── Pique Fijo: Propuesta y Votación Democrática ──

    this.onMessage("propose_pique", (client, message) => {
      if (!canPlay(client)) return;
      handleProposePique(this, client, message);
    });

    this.onMessage("vote_pique", (client, message) => {
      if (!canPlay(client)) return;
      handleVotePique(this, client, message);
    });

    // ── Sala de espera: jugador sin saldo ──
    this.onMessage("broke-choice", (client, message) => {
      if (!canPlay(client)) return;
      void handleBrokeChoice(this, client, message);
    });
    this.onMessage("spectator-vote", (client, message) => {
      if (!canPlay(client)) return;
      handleSpectatorVote(this, client, message);
    });
    this.onMessage("recharge-wait-vote", (client, message) => {
      if (!canPlay(client)) return;
      handleRechargeWaitVote(this, client, message);
    });

    // Abandono explícito: el jugador decidió irse voluntariamente
    this.onMessage("abandon", (client) => {
      if (!canPlay(client)) return;
      handleAbandon(this, client);
    });

    this.onMessage("action", async (client, message) => {
      if (!canPlay(client)) return;
      await handlePlayerAction(this, client, message);
    });

    this.onMessage("dismiss-reveal", (client, message?: { playerId?: string }) => {
      if (!canPlay(client)) return;
      // Los clientes anteriores no indicaban qué muestra estaban viendo.
      if (message?.playerId !== undefined && message.playerId !== this.state.turnPlayerId) return;
      handleDismissReveal(this, client);
    });

    // ── Llevo Juego: jugador que pasó con juego reclama el pique durante DESCARTE ──
    this.onMessage("llevo-juego", (client) => {
      if (!canPlay(client)) return;
      handleLlevoJuego(this, client);
    });

    // ── Resolución inmediata de Llevo Juego / No Llevo en cualquier fase de apuestas ──
    this.onMessage("paso-juego-response", (client, message) => {
      if (!canPlay(client)) return;
      handlePasoJuegoResponse(this, client, message);
    });

    // ── Respuesta a la re-pregunta de juego tras all-check con juego detectado ──
    this.onMessage("juego-validation-response", (client, message) => {
      if (!canPlay(client)) return;
      handleJuegoValidationResponse(this, client, message);
    });

    this.onMessage("dismiss-showdown", (client) => {
      if (!canPlay(client)) return;
      handleDismissShowdown(this, client);
    });

    this.onMessage("declarar-juego", (client, message) => {
      if (!canPlay(client)) return;
      handleDeclararJuego(this, client, message);
    });

    this.onMessage("show-muck", (client, message) => {
      if (!canPlay(client)) return;
      handleShowMuck(this, client, message);
    });

    // ── Admin Moderation (spectator-only) ──

    this.onMessage("admin:request-overview", (client) => {
      if (this.spectators.get(client.sessionId) === client) this.sendOverview(client);
    });
    this.onMessage("admin:resolve-player", async (client, message) => {
      await handleAdminResolvePlayer(this, client, message);
    });
    this.onMessage("admin:sanction-kick", async (client, message) => {
      await handleSanctionKick(this, client, message);
    });

    this.onMessage("admin:kick", async (client, message) => {
      // Con una cancelación incierta pendiente se permite reintentarla.
      if (this.recoveryLocked || (this.financialReviewLocked && !this.hasPendingHandCancellation())) return;
      await handleAdminKick(this, client, message);
    });

    this.onMessage("admin:mute", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      await handleAdminMute(this, client, message);
    });

    this.onMessage("admin:unmute", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      await handleAdminUnmute(this, client, message);
    });

    this.onMessage("admin:ban", async (client, message) => {
      // Con una cancelación incierta pendiente se permite reintentarla.
      if (this.recoveryLocked || (this.financialReviewLocked && !this.hasPendingHandCancellation())) return;
      await handleAdminBan(this, client, message);
    });

    // Durante recoveryLocked, solo se permiten estas lecturas: no mutan la mano
    // ni el roster y permiten que el jugador recupere su estado privado.
    // ── Resincronización silenciosa de cartas privadas ──
    this.onMessage("request-resync", (client) => {
      handleRequestResync(this, client);
    });

    // ── Lookup de jugador por teléfono (para transferencia en mesa sin HTTP) ──
    this.onMessage("lookup-player", async (client, message) => {
      if (connectedPlayer(this, client)) await handleLookupPlayer(this, client, message);
    });

    // ── Transferencia P2P entre jugadores ──
    this.onMessage("transfer", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked || !connectedPlayer(this, client)) return;
      await handleTransfer(this, client, message);
    });
  }

  /** Lo que el ledger debe confirmar para aceptar un snapshot: fichas, aportes y pozos. */
  public static recoveryFinancialExpectation(snapshot: RecoverySnapshotV1): RecoveryFinancialExpectation {
    const pique = new Map(snapshot.runtime.piqueContributions ?? []);
    return {
      potCents: snapshot.gameState.pot + snapshot.gameState.piquePot,
      players: snapshot.players.map((player) => ({
        userId: player.serverState.supabaseUserId,
        chips: player.publicState.chips,
        contributedCents: player.serverState.totalMainBet + (pique.get(player.sessionId) ?? 0),
      })),
    };
  }

  public restoreFromRecoverySnapshot(snapshot: unknown, evidence?: RecoveryFinancialEvidence): void {
    if (!isRecoverySnapshotV1(snapshot)) {
      throw new Error("Snapshot de recuperación inválido");
    }

    if (!this.hasVerifiedFinancialRecoverySnapshot(snapshot, evidence)) {
      throw new Error("Snapshot sin evidencia financiera durable: requiere revisión manual");
    }

    this.stopCountdown();
    this.clearTurnTimer();
    this.clearShowdownAutoTimer();

    Object.assign(this.state, snapshot.gameState);
    this.state.countdown = -1;
    this.state.players.clear();
    for (const playerSnapshot of snapshot.players) {
      const player = new Player();
      Object.assign(player, playerSnapshot.publicState, playerSnapshot.serverState);
      player.connected = false;
      player.pendingDiscardCards = [...playerSnapshot.serverState.pendingDiscardCards];
      this.state.players.set(playerSnapshot.sessionId, player);
    }

    this.deck = [...snapshot.deck];
    this.seatOrder = [...snapshot.seatOrder];
    this.currentGameId = snapshot.currentGameId;
    this.restoredGameId = snapshot.currentGameId;
    this.recoveryRosterUserIds = [...snapshot.rosterUserIds];
    // Los sessionId cambian al volver. La posición y el titular de cada
    // asiento deben seguir siendo los de la partida verificada.
    this.restoredSeats = {
      users: this.seatOrder.map(id => this.state.players.get(id)!.supabaseUserId),
      mano: this.seatOrder.indexOf(snapshot.gameState.activeManoId),
      turn: this.seatOrder.indexOf(snapshot.gameState.turnPlayerId),
      phase: snapshot.gameState.phase,
    };
    this.apuesta4OriginalManoId = snapshot.runtime.apuesta4OriginalManoId;
    this.pasoPendienteIds = new Set(snapshot.runtime.pasoPendienteIds);
    this.currentTimeline = [...snapshot.runtime.currentTimeline];
    this.rngCounter = snapshot.runtime.rngCounter;
    this.juegoCallers = [...snapshot.runtime.juegoCallers];
    this.pendingPiqueWinnerId = snapshot.runtime.pendingPiqueWinnerId;
    this.pendingPiqueWinnerIds = [...snapshot.runtime.pendingPiqueWinnerIds];
    this.pendingPiqueContestantIds = [...snapshot.runtime.pendingPiqueContestantIds];
    this.pendingPiqueContinuation = snapshot.runtime.pendingPiqueContinuation;
    this.pendingPiqueReopenCallers = snapshot.runtime.pendingPiqueReopenCallers.map((caller) => ({ ...caller }));
    this.pendingLlevoJuegoPlayerId = snapshot.runtime.pendingLlevoJuegoPlayerId;
    this.piqueVoters = new Map(snapshot.runtime.piqueVoters);
    this.piqueProposerId = snapshot.runtime.piqueProposerId;
    this.piquePassPlayerIds = new Set(snapshot.runtime.piquePassPlayerIds);
    this.piquePreBetPasserIds = new Set(snapshot.runtime.piquePreBetPasserIds);
    this.piqueReopenActive = snapshot.runtime.piqueReopenActive;
    this.piqueReopenPendingIds = new Set(snapshot.runtime.piqueReopenPendingIds);
    this.dealerRotatedThisGame = snapshot.runtime.dealerRotatedThisGame;
    this.piqueRestartCount = snapshot.runtime.piqueRestartCount;
    this.piqueFoldCount = new Map(snapshot.runtime.piqueFoldCount);
    this.forcedShowdownRevealWinnerId = snapshot.runtime.forcedShowdownRevealWinnerId;
    this.pendingPasoJuegoPlayerId = snapshot.runtime.pendingPasoJuegoPlayerId;
    this.pendingPasoJuegoPhase = snapshot.runtime.pendingPasoJuegoPhase;
    this.phaseBeforePiqueReveal = snapshot.runtime.phaseBeforePiqueReveal;
    // Sin aportes registrados, un reinicio con dinero queda en revisión (no se infiere el importe).
    this.piqueRoundNo = snapshot.runtime.piqueRoundNo ?? 0;
    this.piqueContributions = new Map(snapshot.runtime.piqueContributions ?? []);
    this.piqueStaked = new Map(snapshot.runtime.piqueStaked ?? []);
    this.pendingPiqueSettlement = snapshot.runtime.pendingPiqueSettlement
      ? { ...snapshot.runtime.pendingPiqueSettlement, payers: snapshot.runtime.pendingPiqueSettlement.payers.map((payer) => ({ ...payer })) }
      : null;
    this.state.recoveryLocked = this.recoveryLocked = true;
    // A rejected outsider must not make Colyseus dispose the replacement before its roster returns.
    this.autoDispose = false;
    this.updateLobbyMetadata();
  }

  /** Solo con confirmación del ledger para esta misma partida (verify_game_recovery_financials). */
  private hasVerifiedFinancialRecoverySnapshot(snapshot: RecoverySnapshotV1, evidence?: RecoveryFinancialEvidence): boolean {
    return evidence?.verified === true && evidence.gameId === snapshot.currentGameId && typeof evidence.digest === "string";
  }

  public noteRecoveryRosterChange(): void { this.recoveryRosterGeneration++; }

  private hasExactRecoveryRoster(): boolean {
    const players = this.getPlayers();
    if (this.verifiedRecovery && players.some(player => {
      const client = this.clientMap.get(player.id);
      return !client || !this.clients.includes(client) || !('readyState' in client.ref) || client.ref.readyState !== WebSocket.OPEN;
    })) return false;
    const connected = new Set(players.filter(p => p.connected).map(p => p.supabaseUserId));
    return players.length === this.recoveryRosterUserIds.length && connected.size === players.length
      && players.length > 0 && this.recoveryRosterUserIds.every(id => connected.has(id));
  }

  public async unlockRecoveryWhenRosterReturns(): Promise<void> {
    if (this.roomDisposed || this.financialReviewLocked || !this.recoveryLocked || this.discardRecoveryReplacementWithoutRefund || !this.hasExactRecoveryRoster()) return;
    if (this.recoveryRosterInFlight) return this.recoveryRosterInFlight;
    const context = this.recoveryContext;
    const baseStateHash = this.recoveryBaseHash;
    if (!context || !baseStateHash) { this.discardFailedRecoveryReplacement(); return; }
    const generation = this.recoveryRosterGeneration;
    const seats = this.restoredSeats;
    const sameSeats = () => seats && this.currentGameId === this.restoredGameId && this.state.phase === seats.phase
      && this.seatOrder.length === seats.users.length
      && this.seatOrder[seats.mano] === this.state.activeManoId && this.seatOrder[seats.turn] === this.state.turnPlayerId
      && this.seatOrder.every((id, i) => this.state.players.get(id)?.supabaseUserId === seats.users[i]);
    const stillCurrent = () => generation === this.recoveryRosterGeneration && this.hasExactRecoveryRoster()
      && sameSeats() && !this.roomDisposed && !this.financialReviewLocked
      && !this.discardRecoveryReplacementWithoutRefund && this.recoveryLocked;
    const work = async () => {
      // Congelar los valores tal como JSON los transporta a PostgreSQL.
      const snapshot = this.captureCheckpointPayload();
      if (!isRecoverySnapshotV1(snapshot) || !sameSeats()) {
        this.discardFailedRecoveryReplacement();
        return;
      }
      const stateHash = crypto.createHash('sha256').update(stableJson(snapshot)).digest('hex');
      const rosterCapture = {
        gameId: this.currentGameId, roomId: this.roomId, ownerId: context.ownerId, fence: context.fence,
        baseVersion: context.checkpointVersion, baseStateHash, rosterUserIds: snapshot.rosterUserIds,
        privateState: snapshot as unknown as Record<string, unknown>,
        stateHash,
      };
      const saved = this.verifiedRecovery
        ? await SupabaseService.resumeVerifiedGame(rosterCapture)
        : await SupabaseService.recordRecoveryRosterCheckpoint(rosterCapture);
      if (!saved || !stillCurrent()) { this.discardFailedRecoveryReplacement(); return; }
      const identity = {
        gameId: this.currentGameId,
        recoveredRoomId: this.roomId,
        ownerId: context.ownerId,
        fence: context.fence,
      };
      // El protocolo 2 resuelve y guarda la captura en una única transacción.
      if (!this.verifiedRecovery) {
        const resolution = await SupabaseService.resolveRecoveryIncident(identity);
        const confirmed = resolution.uncertain
          ? await SupabaseService.confirmRecoveryResumed(identity, context.checkpointVersion + 1, stateHash)
          : resolution.success && resolution.updated;
        if (!confirmed || !stillCurrent()) {
          // Puede constar resumed aunque no sea seguro rearmar timers en esta sala.
          if (confirmed || resolution.uncertain) void AlertService.recoveryManualReview(identity.gameId, identity.recoveredRoomId).catch(() => undefined);
          this.discardFailedRecoveryReplacement();
          return;
        }
      }
      if (!await this.renewResumedLease(identity)) return;
      if (!stillCurrent()) { this.discardFailedRecoveryReplacement(); return; }
      this.recoveredTurnBase = { gameId: this.currentGameId, version: context.checkpointVersion + 1, hash: stateHash };
      if (this.verifiedRecovery) {
        this.recoveryCheckpointVersion = context.checkpointVersion + 1;
        this.recoveryGameSessionReady = true;
      }
      this.state.recoveryLocked = this.recoveryLocked = false;
      this.autoDispose = true;
      this.resumeRecoveryTimer();
    };
    this.recoveryRosterInFlight = work().catch(() => { this.discardFailedRecoveryReplacement(); });
    try { await this.recoveryRosterInFlight; } finally { this.recoveryRosterInFlight = undefined; }
  }

  /** Descarta una sala recuperada que no pudo publicarse sin reembolsar sus apuestas. */
  public discardFailedRecoveryReplacement(): void {
    if (this.roomDisposed || (this.recoveredTurnBase && !this.recoveryLocked)) return;
    this.discardRecoveryReplacementWithoutRefund = true;
    this.disconnect();
  }

  private async renewResumedLease(identity: {gameId: string; recoveredRoomId: string; ownerId: string; fence: number}): Promise<boolean> {
    const current = () => !this.roomDisposed && !this.discardRecoveryReplacementWithoutRefund
      && !this.financialReviewLocked && identity.gameId === this.currentGameId && this.closedGameId !== identity.gameId && this.state.phase !== 'LOBBY';
    if (!current()) return false;
    const request = new AbortController();
    this.leaseRequest = request;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<false>(resolve => {
      request.signal.addEventListener('abort', () => resolve(false), { once: true });
      timeout = setTimeout(() => request.abort(), 5_000);
    });
    let confirmed = false;
    try {
      const renewal = this.recoveryWriter
        ? SupabaseService.renewVerifiedGame(identity.gameId, this.recoveryWriter, request.signal)
        : SupabaseService.renewResumedGameLease(identity, request.signal);
      confirmed = await Promise.race([renewal, expired]);
    } catch { /* Una respuesta perdida no autoriza continuar. */ }
    finally {
      clearTimeout(timeout);
      if (this.leaseRequest === request) this.leaseRequest = undefined;
    }
    if (!current()) return false;
    if (!confirmed) {
      this.lockForFinancialReview('Mesa bloqueada: no se confirmó el permiso de la sala reanudada.');
      void AlertService.recoveryManualReview(identity.gameId, identity.recoveredRoomId).catch(() => undefined);
      return false;
    }
    this.leaseTimer = setTimeout(() => { void this.renewResumedLease(identity); }, 10_000);
    return true;
  }

  private isRecoveryRoomContext(context: unknown): context is RecoveryRoomContext {
    if (!context || typeof context !== "object" || Array.isArray(context)) return false;
    const value = context as Partial<RecoveryRoomContext>;
    return typeof value.ownerId === "string"
      && value.ownerId.trim().length > 0
      && typeof value.fence === "number"
      && Number.isSafeInteger(value.fence)
      && value.fence > 0
      && typeof value.checkpointVersion === "number"
      && Number.isSafeInteger(value.checkpointVersion)
      && value.checkpointVersion > 0 && value.checkpointVersion < Number.MAX_SAFE_INTEGER;
  }

  private resumeRecoveryTimer(): void {
    if (isRecoverableGamePhase(this.state.phase)) {
      this.startTurnTimer();
    }
  }

  async onJoin(client: Client, options: any) {
    if (options?.spectator === true) {
      this.observers.add(client);
      if (this.recoveryLocked || this.recoveryContext) throw new Error("Supervisión no disponible");
    }
    await handleConnectionJoin(this, client, options);
    if (this.observers.has(client)) this.lastOverview = "";
  }

  async onAuth(_client: Client, options: any) {
    const recovering = this.recoveryLocked || this.verifiedRecovery;
    if (!recovering && process.env.NODE_ENV !== "test" && !process.env.VITEST && options?.spectator !== true) {
      if (!options?.userId || !options?.accessToken) {
        throw new Error("Identidad de jugador no verificada");
      }
      const identityIsValid = await SupabaseService.validateRecoveryIdentity(options.accessToken, options.userId);
      if (!identityIsValid) {
        throw new Error("Identidad de jugador no verificada");
      }
    }

    if (recovering && options?.spectator !== true) {
      if (!options?.userId || !this.recoveryRosterUserIds.includes(options.userId)) {
        throw new Error("Sala en recuperación: solo puede volver el roster original");
      }
      const identityIsValid = await SupabaseService.validateRecoveryIdentity(options.accessToken, options.userId);
      if (!identityIsValid) {
        throw new Error("Sala en recuperación: identidad no verificada");
      }
    }
    return true;
  }

  public updateLobbyMetadata() {
    updateCommunityTable(this);
    const players = this.getPlayers();
    const activePlayers = players.filter(p => p.connected).length;
    const totalReservedSeats = players.length; // Includes disconnected but within grace period

    this.setMetadata({
      ...this.metadata,
      activePlayers,
      totalReservedSeats
    });
  }

  async onLeave(client: Client, code?: number) {
    const current = this.clientMap.get(client.sessionId);
    if (current && current !== client) return;
    if (this.preservingHandOnShutdown) {
      this.clientMap.delete(client.sessionId);
      return;
    }
    return handleConnectionLeave(this, client, code);
  }

  public get isLateDecisionPhase(): boolean {
    const { phase } = this.state;
    return phase === 'GUERRA' || phase === 'CANTICOS' || phase === 'DECLARAR_JUEGO'
      || phase === 'GUERRA_JUEGO' || phase === 'GUERRA_LATERAL';
  }

  public removePlayer(sessionId: string) {
    const leavingPlayer = this.state.players.get(sessionId);
    if (this.closingRefundInFlight && leavingPlayer
        && (leavingPlayer.totalMainBet > 0 || this.piqueContributions.has(sessionId))) {
      this.lockForFinancialReview('Mesa bloqueada: salida de un aportante durante la devolución.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    if (leavingPlayer && this.hasPendingPiqueSettlementForUser(leavingPlayer.supabaseUserId)) {
      this.lockForFinancialReview('Mesa bloqueada: salida durante la liquidación de pique.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    if (leavingPlayer && this.state.phase === 'STARTING') this.cancelUnwrittenIntro(leavingPlayer);
    if (leavingPlayer && (activeDealContains(this, leavingPlayer) || discardDepartureRequiresReview(this, leavingPlayer))) {
      lockInterruptedDeal(this);
      return;
    }
    const seatIdx = this.seatOrder.indexOf(sessionId);
    const lateDecision = this.isLateDecisionPhase;
    const leavingLateTurn = lateDecision && this.state.turnPlayerId === sessionId;
    const hasPot = this.state.pot > 0 || this.state.piquePot > 0;
    const leavingForcedWinner = hasPot && this.state.phase === 'SHOWDOWN' && this.forcedShowdownRevealWinnerId === sessionId;
    const lateDepartureLosesEvidence = leavingPlayer && lateDecision && !this.handAwardsPublished && (leavingPlayer.totalMainBet > 0
      || (!leavingPlayer.isWaiting && (this.ledgerWritesInFlight > 0
        || (hasPot && !this.getPlayers().some(p => p !== leavingPlayer && !p.isFolded && !p.isWaiting)))));
    if (leavingPlayer && (leavingForcedWinner || lateDepartureLosesEvidence
        || mainDepartureRequiresReview(this, leavingPlayer) || separatePiqueDepartureRequiresReview(this, sessionId))) {
      this.lockForFinancialReview('Mesa bloqueada: salida con evidencia de apuestas pendiente.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    const discarding = this.state.phase === 'DESCARTE' || this.state.phase === 'COMPLETAR_DESCARTE';
    const inPique = this.state.phase === 'PIQUE';
    const leavingPiqueTurn = inPique && this.state.turnPlayerId === sessionId;
    const leavingDiscardTurn = this.state.phase === 'DESCARTE' && this.state.turnPlayerId === sessionId;
    const leavingOpeningBetTurn = this.state.phase === 'APUESTA_4_CARTAS' && this.state.turnPlayerId === sessionId;
    const pendingCanto = this.state.phase === 'APUESTA_4_CARTAS' && this.pendingPasoJuegoPlayerId === sessionId;
    const nextSeat = (leavingPiqueTurn || pendingCanto || leavingOpeningBetTurn || leavingDiscardTurn || leavingLateTurn)
      && seatIdx !== -1 && this.seatOrder.length > 1
      ? this.seatOrder[(seatIdx + 1) % this.seatOrder.length] : undefined;
    if (pendingCanto) {
      this.pendingPasoJuegoPlayerId = "";
      this.pendingPasoJuegoPhase = "";
      if (leavingPlayer && leavingPlayer.totalMainBet > 0) {
        this.lockForFinancialReview('Mesa bloqueada: salida con un aporte pendiente durante la decisión de juego.');
        void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
        return;
      }
      this.collectPlayerCards(sessionId, this.state.activeManoId === sessionId && this.seatOrder.length === 7);
    } else if (leavingPlayer) {
      // Nadie con reemplazos pendientes llega aquí: la guarda conserva su asiento.
      // El bloque de un jugador que sí puede irse vuelve al tope, no desaparece con el asiento.
      this.collectPlayerCards(sessionId, false);
      if (lateDecision && this.pendingPasoJuegoPlayerId === sessionId) {
        this.pendingPasoJuegoPlayerId = "";
        this.pendingPasoJuegoPhase = "";
      }
    }
    if (inPique) {
      this.piquePassPlayerIds.delete(sessionId);
      this.piqueReopenPendingIds.delete(sessionId);
      this.piquePreBetPasserIds.delete(sessionId);
    }
    // Transferir mientras el asiento saliente aún ancla el orden circular.
    if (this.state.phase !== 'LOBBY' && this.state.activeManoId === sessionId) this.transferMano();
    const removedUserId = this.state.players.get(sessionId)?.supabaseUserId;
    if (leavingPlayer) rememberDepartedVoice(this, leavingPlayer);
    this.state.players.delete(sessionId);
    this.clientMap.delete(sessionId);
    if (removedUserId) {
      clearWalletCursor(this, removedUserId);
      void releaseTableSeat(this, removedUserId);
    }
    // Liberar el asiento del jugador del orden estable
    const finishPiqueReveal = this.state.phase === 'PIQUE_REVEAL' && this.state.turnPlayerId === sessionId
      && !this.juegoValidationCallerId && !this.pendingLlevoJuegoPlayerId
      && !this.financialReviewLocked && !this.recoveryLocked;
    const nextPiqueSeat = finishPiqueReveal && seatIdx !== -1 && this.seatOrder.length > 1
      ? this.seatOrder[(seatIdx + 1) % this.seatOrder.length] : undefined;
    if (seatIdx !== -1) this.seatOrder.splice(seatIdx, 1);
    this.updateLobbyMetadata();
    onWaitingRoomPlayerRemoved(this, sessionId);

    // ── Sanitizar IDs huérfanos tras remoción ──
    // dealerId
    if (this.state.dealerId === sessionId && this.state.players.size > 0) {
      const after = Math.max(seatIdx, 0);
      const rotated = [...this.seatOrder.slice(after), ...this.seatOrder.slice(0, after)];
      const dealer = rotated.find(id => this.state.players.get(id)?.connected)
        ?? this.getPlayers().find(p => p.connected)?.id;
      this.state.dealerId = dealer ?? this.seatOrder[0] ?? this.getPlayerIds()[0];
      if (dealer) this.dealerRotatedThisGame = true;
    }
    // activeManoId: si el jugador removido era La Mano, transferir al siguiente activo
    if (this.state.activeManoId === sessionId && this.state.players.size > 0 && this.state.phase !== "LOBBY") {
      // Ya se intentó la rotación antes de retirar el asiento del orden circular.
      this.state.activeManoId = this.state.dealerId;
    }
    // turnPlayerId: limpiar si corresponde al jugador removido
    if (this.state.turnPlayerId === sessionId) {
      this.state.turnPlayerId = "";
      this.clearTurnTimer();
    }

    // ── Ajustar votación de pique si hay propuesta activa ──
    if (this.state.proposedPique > 0) {
      if (this.piqueProposerId === sessionId) {
        this.clearPiqueProposal();
      } else {
        if (this.piqueVoters.has(sessionId)) {
          const wasFor = this.piqueVoters.get(sessionId)!;
          if (wasFor) this.state.piqueVotesFor--;
          else this.state.piqueVotesAgainst--;
          this.piqueVoters.delete(sessionId);
        }
        const voters = Array.from(this.state.players.values() as IterableIterator<Player>)
          .filter(p => p.connected && !p.isWaiting && p.id !== this.piqueProposerId);
        this.state.piqueVotersTotal = voters.length;
        if (this.state.piqueVotersTotal === 0) {
          this.state.minPique = this.state.proposedPique;
          this.broadcast("pique_approved", { amount: this.state.proposedPique });
          this.clearPiqueProposal();
        } else {
          this.resolvePiqueVoteIfReady();
        }
      }
    }

    this.checkStartCountdown();

    // Si nadie queda en la mesa, limpiar por si acaso
    if (this.state.players.size === 0) {
      this.resetRoomState();
    } else if (!this.financialReviewLocked && !this.recoveryLocked) {
      const emptyDiscard = discarding && !this.getPlayers().some(p => !p.isFolded && !p.isWaiting);
      if (!emptyDiscard && !finishPiqueReveal && !leavingPiqueTurn && !pendingCanto
          && !leavingOpeningBetTurn && !leavingDiscardTurn && !leavingLateTurn) return;
      const startFrom = nextPiqueSeat ?? nextSeat;
      if (this.state.adminPaused) {
        const start = Math.max(0, startFrom ? this.seatOrder.indexOf(startFrom) : 0);
        this.deferredDeparture = {
          hand: this.adminHandId, phase: this.state.phase,
          seats: [...this.seatOrder.slice(start), ...this.seatOrder.slice(0, start)]
            .map(sessionId => ({ sessionId, userId: this.state.players.get(sessionId)?.supabaseUserId })),
        };
        this.clearTurnTimer();
      } else this.resumeDeparture(startFrom);
    }
  }

  private resumeDeparture(nextSeat?: string) {
    const phase = this.state.phase;
    if ((phase === 'DESCARTE' || phase === 'COMPLETAR_DESCARTE')
        && !this.getPlayers().some(p => !p.isFolded && !p.isWaiting)) {
      this.cleanupRound();
    } else if (phase === 'PIQUE_REVEAL') {
      handleDismissReveal(this, undefined, nextSeat);
    } else if (phase === 'PIQUE') {
      this.advanceTurnPhase2(nextSeat);
    } else if (phase === 'DESCARTE') {
      this.advanceTurnPhaseDescarte(nextSeat);
    } else if (phase === 'DECLARAR_JUEGO') {
      this.advanceTurnDeclarar(nextSeat);
    } else if (phase === 'APUESTA_4_CARTAS' || this.isLateDecisionPhase) {
      void this.advanceTurnBetting(nextSeat, this.getNextPhaseCallback(phase));
    }
  }

  public hasPendingPiqueSettlementForUser(userId: string): boolean {
    const pending = this.pendingPiqueSettlement;
    return Boolean(userId && pending && (pending.winnerUserId === userId || pending.payers.some(payer => payer.userId === userId)));
  }

  /**
   * Resetea el estado completo de la sala: fase, pot, isFirstGame, etc.
   * Se usa cuando todos los jugadores se desconectan o cuando la sala se vacía.
   */
  /**
   * E-010: cancela la mano en curso para retirar a un jugador por moderación.
   * La base devuelve los aportes netos de cada contribuyente y cierra la
   * partida en una transacción. Devuelve true si ya se puede retirar al
   * jugador (lobby o cancelación confirmada). Ante cualquier otra respuesta la
   * mesa queda bloqueada para revisión y no se toca ninguna ficha.
   */
  private seatHeartbeat?: (typeof this.clock.delayed)[number];
  private adminBusy = false;
  private pendingAdminClose?: { hand: string; lock: number };
  private deferredDeparture?: { hand: string; phase: string; seats: { sessionId: string; userId?: string }[] };
  private readonly pausedTimers = new Set<(typeof this.clock.delayed)[number]>();

  // Solo datos operativos. Nunca serializar el estado, los eventos ni los objetos Player.
  // La supervisión usa mensajes explícitos, nunca el esquema ni los eventos de juego.
  // Marcar antes de validar el token también cubre la espera de Redis.
  private readonly observers = new WeakSet<Client>();
  private lastOverview = "";

  public override setSerializer(serializer: Parameters<Room<{ state: GameState }>["setSerializer"]>[0]) {
    if (serializer instanceof SchemaSerializer) {
      const blank = new SchemaSerializer<GameState>();
      blank.reset(new GameState());
      const full = serializer.getFullState.bind(serializer);
      const patches = serializer.applyPatches.bind(serializer);
      serializer.getFullState = (client, timing) => client && this.observers.has(client)
        ? blank.getFullState(client, timing) : full(client, timing);
      serializer.applyPatches = (clients, state, timing) =>
        patches(clients.filter(client => !this.observers.has(client)), state, timing);
    }
    super.setSerializer(serializer);
  }

  private playersOnly(options: Parameters<Room["broadcastBytes"]>[2] = {}) {
    const excluded = options.except ? [options.except].flat() : [];
    return { ...options, except: [...excluded, ...this.clients.filter(client => this.observers.has(client))] };
  }

  public override broadcast(type: string | number, message?: unknown, options?: Parameters<Room["broadcastBytes"]>[2]) {
    super.broadcast(type, message, this.playersOnly(options));
  }

  public override broadcastBytes(type: string | number, message: Uint8Array, options: Parameters<Room["broadcastBytes"]>[2]) {
    super.broadcastBytes(type, message, this.playersOnly(options));
  }

  private sendOverview(requester?: Client) {
    if (!this.spectators.size || this.recoveryLocked || this.recoveryContext) return;
    const { players, phase, adminPaused } = this.state;
    const overview = {
      phase: adminPaused ? "PAUSA" : phase === "LOBBY" ? "LOBBY" : "EN JUEGO",
      players: Array.from(players, ([id, { nickname, connected }]) => ({ id, nickname, connected })),
    };
    if (requester) {
      requester.send("admin:overview", overview);
      return;
    }
    const next = JSON.stringify(overview);
    if (next === this.lastOverview) return;
    this.lastOverview = next;
    for (const client of this.spectators.values()) client.send("admin:overview", overview);
  }

  // Los reinicios de pique conservan la partida contable. Las órdenes del
  // panel solo son válidas para el reparto que el operador vio en el listado.
  public get adminHandId(): string {
    // El lobby conserva el id contable incluso cuando se aborta un pique.
    if (this.state.phase === "LOBBY") return `lobby_${this.currentGameId}`;
    return this.piqueRestartCount ? `${this.currentGameId}_${this.piqueRestartCount}` : this.currentGameId;
  }

  public adminOverview() {
    if (this.recoveryContext || this.recoveryLocked || this.roomDisposed) return null;
    const { players, phase, maxPlayers, adminPaused } = this.state;
    return {
      id: this.roomId, gameId: this.adminHandId,
      name: this.metadata?.tableName || "Mesa",
      status: this.financialReviewLocked ? "review" : adminPaused ? "paused" : phase === "LOBBY" ? "waiting" : "playing",
      max_players: maxPlayers, min_bet_cents: this.metadata?.minEntry ?? MIN_BALANCE_CENTS,
      players: Array.from(players.entries(), ([id, player], index) => ({
        id, display_name: player.nickname, seat_number: index + 1,
        status: player.connected ? "Conectado" : "Reconectando",
      })),
    };
  }

  public onBeforePatch() {
    // Colyseus puede pedir un parche mientras onCreate aún espera el catálogo.
    if (!this.state) return;
    // Una operación asíncrona puede terminar la mano mientras la mesa está en pausa.
    if (this.state.adminPaused && this.state.phase === "LOBBY") this.setAdminPause(false);
    this.sendOverview();
    this.refreshSaldos();
    if (!this.state.adminPaused) return;
    // También se pausan temporizadores creados por operaciones asíncronas en curso.
    for (const timer of this.clock.delayed) {
      if (timer.active && !timer.paused && timer !== this.seatHeartbeat) {
        this.pausedTimers.add(timer);
        timer.pause();
      }
    }
  }

  private setAdminPause(paused: boolean) {
    this.state.adminPaused = paused;
    if (paused) this.onBeforePatch();
    else {
      for (const timer of this.pausedTimers) if (timer.active) timer.resume();
      this.pausedTimers.clear();
      const pending = this.deferredDeparture;
      this.deferredDeparture = undefined;
      if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;
      if (pending && pending.hand === this.adminHandId && pending.phase === this.state.phase) {
        // En pausa puede cambiar la sesión o salir también el relevo.
        const players = this.getPlayers();
        for (const { sessionId, userId } of pending.seats) {
          const next = userId ? players.find(player => player.supabaseUserId === userId) : this.state.players.get(sessionId);
          if (!next || next.isWaiting || !this.seatOrder.includes(next.id)) continue;
          this.resumeDeparture(next.id);
          return;
        }
        this.resumeDeparture();
      } else if (this.turnTimer && !this.turnTimer.active && this.state.turnPlayerId) {
        // La cola pudo descartar una autoacción ya vencida al entrar en pausa.
        this.startTurnTimer();
      }
    }
  }

  // La sala confirma incluso si el proceso solicitante ya agotó su espera.
  public async adminControlWithReceipt(gameId: string, action: string, playerId: string | undefined, ticket: string) {
    const result = await this.adminControl(gameId, action, playerId);
    const outcome = result === true ? "applied" : result === false ? "rejected" : result;
    await SupabaseService.finishRoomCommand(ticket, outcome).catch(() => false);
    return result;
  }

  private requestGameClosure(gameId: string) {
    return (this.recoveryWriter
      ? SupabaseService.finishGameSession(gameId, this.recoveryWriter)
      : SupabaseService.finishGameSession(gameId)).catch(() => false);
  }

  private async markGameClosed(gameId: string) {
    this.closedGameId = gameId;
    this.recoveryGameSessionReady = false;
    if (this.verifiedRecovery) {
      clearTimeout(this.leaseTimer);
      this.leaseRequest?.abort();
      this.verifiedRecovery = false;
      this.recoveryContext = undefined;
      this.restoredGameId = undefined;
      this.recoveredTurnBase = undefined;
      await this.setPrivate(false);
    }
  }

  /** El premio ya fue acreditado. Solo queda confirmar el estado de la partida. */
  private async finishPublishedHand(hand: string, retryLock?: number): Promise<boolean> {
    const gameId = this.currentGameId;
    if (this.closedGameId === gameId) return true;
    this.closingAwardsInFlight = true;
    this.ledgerWritesInFlight++;
    try {
      const finished = await this.requestGameClosure(gameId);
      if (this.roomDisposed || gameId !== this.currentGameId) return false;
      if (!finished) {
        if (this.financialReviewLocked) return false;
        this.lockForFinancialReview('Mesa bloqueada: no se confirmó el cierre de la mano.');
        this.pendingAdminClose = { hand, lock: this.financialLockEpoch };
        void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
        return false;
      }
      if (this.financialLockEpoch === retryLock) {
        this.financialLockState = false;
        this.pendingAdminClose = undefined;
      }
      await this.markGameClosed(gameId);
    } finally {
      this.ledgerWritesInFlight--;
      this.closingAwardsInFlight = false;
    }
    return true;
  }

  public async adminControl(gameId: string, action: string, playerId?: string): Promise<boolean | "voice_pending" | "hand_cancelled" | "unconfirmed"> {
    const pending = this.pendingAdminClose;
    const retry = action === "close" && pending?.hand === gameId && pending?.lock === this.financialLockEpoch
      && this.financialReviewLocked && this.handAwardsPublished && this.state.phase !== "LOBBY";
    if (this.adminBusy || this.roomDisposed || this.recoveryLocked || this.recoveryContext || this.closingAwardsInFlight ||
        gameId !== this.adminHandId || (this.financialReviewLocked && !retry && !this.hasPendingHandCancellation())) return false;
    this.adminBusy = true;
    // La base puede cancelar la mano aunque después no se pueda cerrar o expulsar.
    const receipt: CancellationReceipt = {};
    const cancel = (id: string | null, reason: string) => this.cancelActiveHand(id, reason, receipt);
    try {
      if (action === "pause" || action === "resume") {
        if (this.financialReviewLocked || this.closingRefundInFlight || this.ledgerWritesInFlight ||
            this.piqueSettlementInFlight || this.state.phase === "LOBBY") return false;
        this.setAdminPause(action === "pause");
        return true;
      }
      if (action === "kick" && playerId) {
        const removed = await removeModeratedPlayer(this, playerId, cancel);
        return removed || receipt.outcome || false;
      }
      if (action !== "close" || this.closingRefundInFlight) return false;
      if (this.handAwardsPublished && this.state.phase !== "LOBBY") {
        if (this.ledgerWritesInFlight || this.pendingPiqueSettlement ||
            this.apuesta4PiqueClosing || this.piqueSettlementInFlight || this.hasPendingHandCancellation()) return false;
        // Una vez solicitado, el cierre puede haberse aplicado incluso sin acuse.
        receipt.outcome = "unconfirmed";
        if (!await this.finishPublishedHand(gameId, retry ? pending.lock : undefined)) return receipt.outcome;
        this.cleanupRound();
      } else if (this.state.phase !== "LOBBY" && !await cancel(null, "Cierre administrativo de sala")) {
        return receipt.outcome ?? false;
      }
      if (this.financialReviewLocked || this.roomDisposed || this.state.phase !== "LOBBY") return receipt.outcome ?? false;
      await this.disconnect();
      return true;
    } catch (error) {
      if (receipt.outcome) return receipt.outcome;
      throw error;
    } finally {
      this.adminBusy = false;
    }
  }

  public hasPendingHandCancellation(): boolean {
    return this.pendingHandCancellation?.gameId === this.currentGameId && Boolean(this.currentGameId);
  }

  public cancelActiveHand(offenderSessionId: string | null, reason: string, receipt?: CancellationReceipt): Promise<boolean> {
    // En una reconexión cambia la sesión, pero la orden sigue perteneciendo al mismo usuario.
    const target = offenderSessionId === null ? null
      : this.state.players.get(offenderSessionId)?.supabaseUserId || `session:${offenderSessionId}`;
    const pending = this.pendingHandCancellation;
    if (pending && (pending.gameId !== this.currentGameId || pending.target !== target || pending.reason !== reason)) {
      return Promise.resolve(false);
    }
    const active = this.handCancellationInFlight;
    if (active) {
      if (!pending) return Promise.resolve(false);
      if (!receipt) return active.run;
      return active.run.finally(() => { receipt.outcome = active.receipt.outcome; });
    }
    const progress = receipt ?? {};
    const run = this.runHandCancellation(offenderSessionId, reason, target, progress);
    this.handCancellationInFlight = { run, receipt: progress };
    // Mientras exista una cancelación, las demás llamadas comparten su
    // promesa o se rechazan arriba. Ninguna puede sustituirla.
    void run.finally(() => { this.handCancellationInFlight = null; }).catch(() => undefined);
    return run;
  }

  private async runHandCancellation(
    offenderSessionId: string | null, reason: string, target: string | null, receipt: CancellationReceipt,
  ): Promise<boolean> {
    if (this.closingRefundInFlight || this.closingAwardsInFlight) return false;
    if (this.state.phase === 'LOBBY') return true;
    // Durante la presentación del premio la mano ya no admite reembolsos.
    // El reloj debe completar el cierre antes de retirar al jugador.
    if (this.handAwardsPublished) return false;
    // La fila de la partida debe existir antes de pedir una cancelación contable.
    if (this.state.phase === 'BARAJANDO' && this.recoveryGameCreation && !this.recoveryGameSessionReady) return false;
    if (this.declarationLateral) {
      this.lockDeclarationLateral();
      return false;
    }
    const gameId = this.currentGameId;
    const offender = offenderSessionId === null ? null : this.state.players.get(offenderSessionId);
    const offenderUserId = offender?.supabaseUserId || null;
    if ((offenderSessionId !== null && !offenderUserId?.trim()) || !gameId || this.roomDisposed || this.recoveryLocked || this.restoredGameId === gameId) return false;
    const retry = this.pendingHandCancellation?.gameId === gameId ? this.pendingHandCancellation : null;
    if (this.financialReviewLocked && !retry) return false;
    // El sorteo inicial todavía no tiene fila en games. Solo se puede cancelar
    // localmente si no existen cartas, aportes o escrituras pendientes.
    if (this.state.phase === 'STARTING' && this.introBeforeGameCreation === gameId && !retry) {
      const participant = this.getPlayers().find(player => activeDealContains(this, player));
      if (!participant) return false;
      this.cancelUnwrittenIntro(participant);
      return this.introBeforeGameCreation === undefined;
    }
    const pending = retry ?? { gameId, operationId: crypto.randomUUID(), target, reason };
    this.pendingHandCancellation = pending;
    this.lockForFinancialReview('Mano en pausa: moderación en curso.');
    this.clearShowdownAutoTimer();
    if (this.juegoValidationTimer) { this.juegoValidationTimer.clear?.(); this.juegoValidationTimer = undefined; }
    const ownLock = this.financialLockEpoch;
    const blocked = (message: string) => {
      this.lockForFinancialReview(message);
      void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
      return false;
    };

    // Las apuestas de jugadores pasan por la cola; las de validación, por el
    // contador; la liquidación del pique, por su propia promesa.
    await this.actionQueue;
    if (this.piqueSettlementInFlight) await this.piqueSettlementInFlight;
    const deadline = Date.now() + 30_000;
    while (this.ledgerWritesInFlight > 0) {
      if (Date.now() > deadline) return blocked('Mesa bloqueada: una apuesta no terminó antes de cancelar la mano.');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (this.currentGameId !== gameId || this.roomDisposed) return false;
    // Otro proceso bloqueó la mesa durante la espera: su revisión manda.
    if (this.financialLockEpoch !== ownLock) {
      this.pendingHandCancellation = retry ? pending : null;
      return false;
    }
    if (this.state.phase === 'LOBBY' && !retry) {
      // La mano terminó mientras esperaba: no hay nada que cancelar.
      this.pendingHandCancellation = null;
      this.financialLockState = false;
      return true;
    }

    // El asiento puede cambiar durante la cola. La sanción solo pertenece
    // al titular original, incluso si este volvió con otra sesión.
    if (offenderUserId && !this.getPlayers().some(p => p.supabaseUserId === offenderUserId)) {
      return blocked('Mesa bloqueada: el titular señalado ya no está en la mano.');
    }
    receipt.outcome = "unconfirmed";
    const result = await SupabaseService.cancelActiveHand({
      gameId, operationId: pending.operationId, offenderUserId, reason,
    });
    if (result.status === "cancelled") receipt.outcome = "hand_cancelled";
    else if (result.status !== "uncertain") delete receipt.outcome;
    if (this.currentGameId !== gameId || this.roomDisposed) return false;
    if (result.status !== 'cancelled') {
      return blocked(result.status === 'uncertain'
        ? 'Mesa bloqueada: no se confirmó la cancelación de la mano.'
        : 'Mesa bloqueada: la cancelación de la mano requiere revisión manual.');
    }
    // Fichas = saldo vigente del ledger. Descarta premios en memoria que la base rechazó.
    for (const balance of result.balances) {
      for (const player of this.state.players.values()) {
        if (player.supabaseUserId === balance.userId) player.chips = balance.balanceCents;
      }
      setWalletCursor(this, balance.userId, balance.sequence);
    }
    this.pendingHandCancellation = null;
    if (this.financialLockEpoch !== ownLock) {
      return blocked('Mesa bloqueada: mano cancelada en la base, pero otro proceso bloqueó la mesa.');
    }
    this.pendingPiqueSettlement = null; // La base ya concilió ese pique, incluso si se perdió el acuse.
    this.piqueSettlementInFlight = undefined;
    this.financialLockState = false;
    this.deferredDeparture = undefined;
    this.setAdminPause(false);
    this.resetRoomState({ refundedByLedger: true });
    this.state.lastAction = 'Mano cancelada por moderación. Se devolvieron los aportes.';
    return true;
  }

  public resetRoomState(options: { refundedByLedger?: boolean } = {}) {
    if (this.financialReviewLocked || this.closingRefundInFlight || this.roomDisposed) return;
    if (!options.refundedByLedger && (this.ledgerWritesInFlight > 0 || this.apuesta4PiqueClosing || this.declarationLateral)) {
      this.lockForFinancialReview('Mesa bloqueada: cierre con un movimiento del ledger en curso.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    if (this.pendingPiqueSettlement && !options.refundedByLedger) {
      this.lockForFinancialReview('Mesa bloqueada: el reinicio de pique aún no está conciliado.');
      return;
    }
    if (this.restoredGameId === this.currentGameId && this.state.phase !== 'LOBBY') {
      this.lockForFinancialReview('Mano recuperada pendiente de revisión antes del cierre.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    const refundPendingBets = !options.refundedByLedger && !this.discardRecoveryReplacementWithoutRefund
      && this.state.phase !== 'LOBBY' && !this.handAwardsPublished;
    if (!refundPendingBets) return this.applyRoomReset();
    const plan = this.planClosingRefund();
    if (plan === null) return;
    return this.runClosingRefund(plan, 'Reembolso: todos los jugadores se desconectaron', () => this.applyRoomReset());
  }

  private applyRoomReset() {
    console.log(`[MesaRoom] Reseteando estado completo de la sala.`);
    this.clearTurnTimer();
    clearWaitingRoomTimers(this);
    this.clearShowdownAutoTimer();
    this.pendingShowdownData = null;
    this.declarationLateral = null;
    this.state.reservedMainPot = 0;
    this.state.lateralDecision = '';
    this.state.lateralAwards.clear();
    this.apuesta4CleanupPending = false;
    this.earlyAwardsPublished = false;
    this.pendingPasoJuegoPlayerId = "";
    this.pendingPasoJuegoPhase = "";

    this.state.phase = "LOBBY";
    this.state.countdown = -1;
    this.state.isFirstGame = true;
    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.bottomCard = "";
    this.state.activeManoId = "";
    this.state.showdownTimer = 0;
    this.state.lastAction = "";
    this.state.turnPlayerId = "";
    this.piqueContributions.clear();
    this.piqueStaked.clear();
    this.stopCountdown();

    // Resetear estado de cada jugador fantasma para la próxima sesión
    for (const [sessionId, player] of this.state.players) {
      const p = player as Player;
      p.isReady = false;
      p.isFolded = false;
      p.hasActed = false;
      p.roundBet = 0;
      p.isAllIn = false;
      p.passedWithJuego = false;
      p.declinedGuerraJuegoBet = false;
      p.declinedApuesta4Bet = false;
      p.totalMainBet = 0;
      p.revealedCards = "";
      p.declaredJuego = null;
      this.setPlayerCards(sessionId, "");
    }
    this.createDeck();
  }

  /**
   * Promueve jugadores en espera a jugadores activos.
   * Se llama cada vez que la partida vuelve a LOBBY para
   * que los espectadores que entraron mid-game puedan participar en la siguiente ronda.
   */
  public promoteWaitingPlayers() {
    this.state.players.forEach((p: Player, sessionId: string) => {
      // Quien está en el flujo sin saldo no vuelve a la mesa hasta tener fichas.
      if (p.isWaiting && !p.lobbyStatus) {
        p.isWaiting = false;
        if (!this.seatOrder.includes(sessionId)) {
          this.seatOrder.push(sessionId);
        }
        console.log(`[MesaRoom] ${p.nickname} promovido de espera a jugador activo.`);
      }
    });
  }

  /**
   * Notifica a los jugadores cuyo saldo es menor al pique mínimo que deben recargar.
   * Se llama cada vez que la partida vuelve a LOBBY.
   */
  public notifyInsufficientBalance() {
    // Respaldo si se perdió el aviso de Redis: aplica recargas pendientes al volver a LOBBY.
    void syncAllSeatedWallets(this);
    const minRequired = this.state.minPique;
    this.state.players.forEach((p: Player, sessionId: string) => {
      if (!p.connected) return;
      if (p.chips < minRequired) {
        const formatted = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(minRequired / 100);
        const client = this.clientMap.get(sessionId);
        if (client) {
          try {
            client.send("insufficient-balance", { required: minRequired, current: p.chips, message: `Tu saldo es insuficiente para el pique mínimo (${formatted}). Recarga tu cuenta para seguir jugando.` });
          } catch {
            console.warn("[MesaRoom] No se pudo entregar el aviso de saldo insuficiente.");
          }
        }
      }
    });
    markBrokePlayers(this);
  }

  public checkStartCountdown() {
    if (this.state.phase !== "LOBBY") return;
    if (isWaitingForRecharge(this)) {
      this.stopCountdown();
      return;
    }

    const activePlayers = Array.from(this.state.players.values() as IterableIterator<Player>).filter(p => p.connected && !p.isWaiting);
    const readyPlayers = activePlayers.filter(p => p.isReady && p.chips >= this.state.minPique);

    // Primera partida: exigir minPlayers (3). Siguientes partidas: basta con 2.
    const requiredMin = this.state.isFirstGame ? this.state.minPlayers : 2;

    // Auto-start: todos los jugadores activos están listos Y superan el mínimo
    if (
      readyPlayers.length >= requiredMin &&
      readyPlayers.length === activePlayers.length &&
      activePlayers.length > 0
    ) {
      // Solo arrancar si no hay ya un countdown activo
      if (this.state.countdown === -1) {
        console.log(`[MesaRoom] All ${readyPlayers.length} players ready. Starting 5s countdown.`);
        this.state.countdown = 5;
        const timer = this.clock.setInterval(() => {
          if (this.countdownTimer !== timer || this.state.phase !== "LOBBY") return;
          // El saldo puede cambiar por una operación externa entre dos ticks.
          this.checkStartCountdown();
          if (this.countdownTimer !== timer) return;
          this.state.countdown -= 1;

          if (this.state.countdown <= 0) {
            // Una transferencia o sincronización de saldo en vuelo cambia fichas: se espera a que la base confirme.
            if (this.transfersInFlight > 0 || hasPendingWalletSync(this)) {
              this.state.countdown = 1;
              return;
            }
            this.stopCountdown();
            console.log(`[MesaRoom] Countdown reached 0. Auto-starting game.`);
            this.startNewGame();
          }
        }, 1000);
        this.countdownTimer = timer;
      }
    } else {
      // Condiciones no cumplidas: cancelar countdown si estaba activo
      if (this.state.countdown !== -1) {
        console.log(`[MesaRoom] Conditions unmet (${readyPlayers.length}/${activePlayers.length} ready). Canceling countdown.`);
      }
      this.stopCountdown();
    }
  }

  public stopCountdown() {
    if (this.countdownTimer) {
      this.countdownTimer.clear();
      this.countdownTimer = undefined;
    }
    this.state.countdown = -1;
  }

  private saldosContext = "";

  private refreshSaldos() {
    const actor = this.state.players.get(this.state.turnPlayerId);
    const context = this.turnTimer?.active && actor && canBetAll(this, actor)
      ? JSON.stringify([this.currentGameId, this.state.phase, actor.id, actor.chips,
          this.state.currentMaxBet, this.state.lateralDecision, this.piqueRoundNo]) : "";
    if (this.saldosContext !== context) {
      this.saldosContext = context;
      this.state.saldosDecision = context ? crypto.randomUUID() : "";
    }
  }

  /**
   * Inicia el timer de auto-acción para el jugador con el turno actual.
   * Al expirar, el servidor ejecuta la acción por defecto según la fase:
   * - Fases de apuesta (APUESTA_4_CARTAS, GUERRA, CANTICOS, GUERRA_JUEGO):
   *   Check si currentMaxBet === 0 o roundBet >= currentMaxBet, sino Fold.
   * - DESCARTE: descartar 0 cartas.
   * - PIQUE: paso (fold).
   * - DECLARAR_JUEGO: evaluación del servidor, salvo resto con juego (canto manual sin reloj).
   */
  public startTurnTimer() {
    this.clearTurnTimer();
    const currentPlayer = this.state.players.get(this.state.turnPlayerId);
    if (!currentPlayer || !currentPlayer.connected) return;
    // Confirmar el nuevo actor después de la transición, también en un canto sin reloj.
    if (this.recoveryGameSessionReady && !this.financialReviewLocked && !this.recoveryLocked
        && !this.pendingPiqueSettlement && isRecoverableGamePhase(this.state.phase)) {
      void this.persistRecoveryCheckpoint();
    }
    if (this.state.phase === 'DECLARAR_JUEGO' && currentPlayer.isAllIn && currentPlayer.chips === 0
        && evaluateHand(currentPlayer.cards).type !== 'NINGUNA') return;

    console.log(`[MesaRoom] Turn timer started: ${TURN_TIMEOUT_SECONDS}s for ${currentPlayer.nickname} in ${this.state.phase}`);
    // Un vencimiento anterior no debe decidir por el siguiente jugador ni por otra mano.
    const gameId = this.currentGameId;
    const { phase, lateralDecision } = this.state;
    // La restauración puede cambiar de sesión sin cambiar de titular ni reiniciar el plazo.
    const owner = currentPlayer.supabaseUserId || currentPlayer;
    const timer = this.clock.setTimeout(() => {
      if (this.turnTimer !== timer || this.currentGameId !== gameId || this.state.phase !== phase) return;
      const actor = this.state.players.get(this.state.turnPlayerId);
      if ((actor?.supabaseUserId || actor) !== owner) return;
      if (phase === 'GUERRA_LATERAL' && (!lateralDecision || this.state.lateralDecision !== lateralDecision)) return;
      this.executeTimeoutAction();
    }, TURN_TIMEOUT_SECONDS * 1000);
    this.turnTimer = timer;
    this.refreshSaldos();
  }

  /** Limpia el timer de turno sin ejecutar acción. */
  public clearTurnTimer() {
    this.saldosContext = "";
    this.state.saldosDecision = "";
    if (this.turnTimer) {
      this.turnTimer.clear();
      this.turnTimer = undefined;
    }
  }

  /**
   * Inicia el timer de auto-avance de showdown (30s).
   * Si nadie envía "dismiss-showdown" o "show-muck" en ese tiempo,
   * el servidor avanza automáticamente a LOBBY.
   */
  public startShowdownAutoTimer() {
    this.clearShowdownAutoTimer();
    console.log(`[MesaRoom] Showdown auto-timer started: ${SHOWDOWN_TIMEOUT_SECONDS}s`);
    const gameId = this.currentGameId;
    const timer = this.clock.setTimeout(() => {
      if (this.showdownAutoTimer !== timer || this.currentGameId !== gameId || this.roomDisposed) return;
      console.log(`[MesaRoom] Showdown auto-timer expired — advancing to LOBBY`);
      this.showdownAutoTimer = undefined;
      if (this.financialReviewLocked || this.recoveryLocked || this.closingAwardsInFlight || this.closingRefundInFlight) return;
      if (this.state.phase === "SHOWDOWN_WAIT" && this.state.pot > 0
          && this.state.players.get(this.state.turnPlayerId)?.connected === false) return;
      if (this.state.phase === "SHOWDOWN" || this.state.phase === "SHOWDOWN_WAIT") {
        if (this.pendingPiqueWinnerIds.length > 0) {
          void this.finalizeApuesta4PiqueShowdown();
        } else if (this.pendingShowdownData) {
          const { overallWinnerId, potWinners, totalPayout, totalRake, activePlayers } = this.pendingShowdownData;
          this.pendingShowdownData = null;
          this.finalizeShowdown(overallWinnerId, potWinners, totalPayout, totalRake, activePlayers);
        } else if (this.forcedShowdownRevealWinnerId) {
          const winnerId = this.forcedShowdownRevealWinnerId;
          this.forcedShowdownRevealWinnerId = "";
          this.awardPot(winnerId);
        } else {
          // No pending showdown data — use endHandEarlyAfterFoldOut or direct LOBBY transition
          this.endHandEarlyAfterFoldOut();
        }
      }
    }, SHOWDOWN_TIMEOUT_SECONDS * 1000);
    this.showdownAutoTimer = timer;
  }

  /** Limpia el timer de auto-avance de showdown. */
  public clearShowdownAutoTimer() {
    if (this.showdownAutoTimer) {
      this.showdownAutoTimer.clear();
      this.showdownAutoTimer = undefined;
    }
  }

  /**
   * Ejecuta la acción por defecto cuando el timer de turno expira.
   * La acción depende de la fase y del estado del jugador.
   */
  private executeTimeoutAction() {
    // Conservar el reloj vencido hasta el próximo cambio de turno permite
    // distinguir una autoacción descartada por pausa de un turno sin reloj.
    if (this.recoveryLocked || this.financialReviewLocked) return;
    if (this.state.phase === 'PIQUE_REVEAL' && !this.pendingLlevoJuegoPlayerId) {
      handleDismissReveal(this);
      return;
    }
    const playerId = this.state.turnPlayerId;
    const player = this.state.players.get(playerId);
    if (!player || !player.connected) return;

    const phase = this.state.phase;
    console.log(`[MesaRoom] TURN TIMEOUT: ${player.nickname} no actuó en ${phase} — ejecutando auto-acción`);

    const client = this.clientMap.get(playerId);
    if (!client) return;

    if (phase === 'APUESTA_4_CARTAS' && this.pendingPasoJuegoPlayerId === playerId) {
      handlePasoJuegoResponse(this, client, { llevaJuego: false });
      return;
    }

    if (phase === 'GUERRA_LATERAL') {
      void handlePlayerAction(this, client, { action: 'paso', lateralDecision: this.state.lateralDecision });
    } else if (phase === 'APUESTA_4_CARTAS' || phase === 'GUERRA' || phase === 'CANTICOS' || phase === 'GUERRA_JUEGO') {
      // El comando decide si el paso equivale a retirarse según la apuesta vigente.
      void handlePlayerAction(this, client, { action: 'paso' });
    } else if (phase === 'DESCARTE') {
      handlePlayerAction(this, client, { action: 'discard', droppedCards: [] });
    } else if (phase === 'PIQUE') {
      handlePlayerAction(this, client, { action: 'paso' });
    } else if (phase === 'DECLARAR_JUEGO') {
      handleDeclararJuego(this, client, {});
    } else if (phase === 'PIQUE_REVEAL') {
      handleDismissReveal(this, client);
    }
  }

  public createDeck() {
    // Delegado a core/DeckManager (refactor Fase 1.1). Comportamiento idéntico.
    this.deck = createDeckPure();
  }

  /**
   * Inicializa un nuevo estado para la partida actual.
   * Genera el seed de encriptación aleatorio y reparte el mazo.
   */
  public startNewGame() {
    if (this.recoveryLocked || this.financialReviewLocked) return;

    this.stopCountdown();
    this.clearTurnTimer();

    // Limpiar propuesta de pique pendiente al iniciar la partida
    if (this.state.proposedPique > 0) this.clearPiqueProposal();

    const seed = crypto.randomBytes(16).toString('hex');
    console.log(`[MesaRoom] Iniciando partida con seed: ${seed}`);
    this.state.lastSeed = seed;

    this.dealerRotatedThisGame = false;
    this.piqueRestartCount = 0;
    this.piqueFoldCount.clear();
    this.pendingPiqueWinnerId = "";
    this.pendingPiqueWinnerIds = [];
    this.pendingPiqueContestantIds = [];
    this.pendingPiqueContinuation = "DESCARTE";
    this.pendingPiqueReopenCallers = [];
    this.pendingShowdownData = null;
    this.forcedShowdownRevealWinnerId = "";
    this.earlyAwardsPublished = false;
    this.apuesta4OriginalManoId = "";
    this.currentGameId = crypto.randomUUID();
    if (this.references) this.references.game = undefined;
    this.piqueRoundNo = 0;
    this.piqueContributions.clear();
    this.piqueStaked.clear();
    this.recoveryGameSessionReady = false;
    this.recoveryCheckpointVersion = 0;
    this.currentTimeline = [];
    this.snapshotBuilder.reset();
    this.rngCounter = 0;
    this.recordEvent({ event: 'start', seed, time: Date.now() });

    // Reset pots and visual state to guarantee no carry-over from previous games
    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.currentMaxBet = 0;
    this.state.bottomCard = "";

    this.recoveryGameCreation = undefined;
    this.introBeforeGameCreation = this.state.isFirstGame ? this.currentGameId : undefined;

    // Resetear el estado de los jugadores para la nueva ronda
    // M1: Validación de saldo mínimo — jugadores sin saldo suficiente se sientan como espectadores
    this.getPlayerEntries().forEach(([sessionId, p]) => {
      if (!p.connected) {
        p.isReady = false;
        p.isWaiting = true;
        p.isFolded = true;
      } else if (!p.isReady || p.isWaiting) {
        p.isFolded = true;
      } else if (p.chips < this.state.minPique) {
        // M1: Jugador listo pero sin saldo mínimo — auto-fold y notificar
        p.isFolded = true;
        p.isReady = false;
        p.isWaiting = true;
        const client = this.clientMap.get(sessionId);
        if (client) {
          client.send("insufficient-balance", {
            required: this.state.minPique,
            current: p.chips,
            message: `Tu saldo ($${(p.chips / 100).toLocaleString()}) es insuficiente para el pique mínimo. Recarga tu cuenta.`
          });
        }
        console.log(`[MesaRoom] ${p.nickname} movido a espectador por saldo insuficiente ($${p.chips} < $${this.state.minPique})`);
      } else {
        p.isFolded = false;
      }
      p.hasActed = false;
      p.roundBet = 0;
      p.isAllIn = false;
      p.passedWithJuego = false;
      p.declinedGuerraJuegoBet = false;
      p.declinedApuesta4Bet = false;
      p.totalMainBet = 0;
      p.declaredJuego = null;
      this.setPlayerCards(sessionId, "");
      p.revealedCards = "";
    });
    this.recoveryRosterUserIds = this.getPlayers()
      .filter((player) => !player.isFolded && Boolean(player.supabaseUserId))
      .map((player) => player.supabaseUserId);

    // Fase 1: Sorteo de la mano (solo la primera vez de la sesión)
    if (this.state.isFirstGame) {
      this.state.isFirstGame = false;
      this.startPhase1Sorteo();
    } else {
      // Siguientes rondas: el dealer ya rotó en awardPot
      this.beginGameCreation();
      this.startPhase2Pique();
    }
  }

  /** El barajado puede coincidir con el alta, pero el reparto exige confirmación. */
  public get pendingGameCreation(): Promise<void> | undefined {
    return this.recoveryGameSessionReady ? undefined : this.recoveryGameCreation;
  }

  public get canDealOpening(): boolean {
    return !this.roomDisposed && (!this.recoveryGameCreation || this.recoveryGameSessionReady);
  }

  private beginGameCreation() {
    const gameId = this.currentGameId;
    const firstGame = this.introBeforeGameCreation === gameId;
    this.introBeforeGameCreation = undefined;
    // El barajado dura 12 s. Si tampoco hay confirmación tras 3 s más, la
    // respuesta es incierta y una confirmación tardía no autoriza el reparto.
    let deadline: ReturnType<typeof setTimeout>;
    this.recoveryGameCreation = Promise.race([
      SupabaseService.createGameSession(gameId, this.metadata?.tableName || "Mesa VIP"),
      new Promise<false>(resolve => { deadline = setTimeout(() => resolve(false), 15_000); }),
    ])
      .catch(() => false)
      .then((created) => {
        clearTimeout(deadline);
        if (this.currentGameId !== gameId || this.roomDisposed || this.recoveryLocked || this.financialReviewLocked) return;
        if (created !== true) {
          if (this.state.phase !== 'BARAJANDO') return;
          // La respuesta pudo perderse tras confirmar en SQL. Conservar la referencia para revisión.
          this.cancelOpening(firstGame, 'No pudimos confirmar la apertura de la mano. Vuelve a intentarlo desde el lobby.');
          this.broadcast('error', { message: this.state.lastAction });
          void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => {
            console.error('[MesaRoom] No se pudo registrar la alerta de apertura de mano.');
          });
          return;
        }
        this.recoveryGameSessionReady = true;
        void this.publishReferences(gameId);
        if (!this.pendingPiqueSettlement) void this.persistRecoveryCheckpoint();
      });
  }

  public cancelUnwrittenIntro(player: Player): void {
    if (this.state.phase !== 'STARTING' || !activeDealContains(this, player)
      || this.introBeforeGameCreation !== this.currentGameId || this.recoveryLocked || this.financialReviewLocked
      || this.recoveryGameCreation || this.pendingPiqueSettlement || this.transfersInFlight || this.waitingRoom.debtInFlight.size
      || this.piqueContributions.size || this.state.pot || this.state.piquePot || this.state.currentMaxBet
      || this.getPlayers().some(p => p.cards || p.revealedCards || p.cardCount || p.roundBet || p.totalMainBet || p.pendingDiscardCards.length)) return;
    this.cancelOpening(true, 'Sorteo cancelado antes del reparto.');
  }

  private cancelOpening(firstGame: boolean, message: string): void {
    startDealGeneration(this);
    this.introBeforeGameCreation = undefined;
    this.state.phase = 'LOBBY';
    this.setAdminPause(false);
    this.state.isFirstGame = firstGame;
    this.state.lastAction = message;
    this.state.turnPlayerId = '';
    for (const p of this.getPlayers()) { p.isReady = false; p.isFolded = false; }
    this.promoteWaitingPlayers();
    this.stopCountdown();
  }

  public startPhase1Sorteo() {
    sorteoPhase.enter(this, { afterIntro: () => {
      if (this.introBeforeGameCreation === this.currentGameId) this.beginGameCreation();
    } });
  }

  /**
   * Fase 2: El Pique
   */
  public async startPhase2Pique(skipAnte: boolean = false) {
    await piquePhase.enter(this, { skipAnte });
  }


  private hasUniqueSeats(activePlayers: Player[]): boolean {
    const seats = new Set(this.seatOrder);
    return seats.size === this.seatOrder.length && !activePlayers.some(p => !seats.has(p.id));
  }

  public advanceTurnPhase2(startFromId?: string) {
    // If only 1 active SEATED player remains AND no one is pending to act,
    // resolve immediately (restart or reopen).
    // IMPORTANT: Exclude isWaiting players — they are spectators and cannot act
    const activePlayers = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);
    // Quien ya apostó o tiene derecho a reabrir también necesita un asiento
    // único antes de cobrar banda o completar el reparto.
    if (!this.hasUniqueSeats(activePlayers)) return lockInterruptedDeal(this);
    const pendingToAct = activePlayers.some(p => !p.hasActed);
    if (activePlayers.length < 2 && !pendingToAct) {
      // ── REAPERTURA: solo si hay passers previos a la apuesta y no estamos ya en reapertura ──
      if (!this.piqueReopenActive && this.piquePreBetPasserIds.size > 0) {
        this.reopenPiqueForPassers();
        return;
      }
      this.restartPique();
      return;
    }

    const anchor = this.seatOrder.indexOf(startFromId || this.state.turnPlayerId);
    // Si el ancla salió de la mesa, la Mano vuelve a tener la prioridad.
    const first = anchor === -1
      ? Math.max(0, this.seatOrder.indexOf(this.state.activeManoId))
      : anchor + (startFromId ? 0 : 1);
    const total = this.seatOrder.length;
    for (let i = 0; i < total; i++) {
      const idx = (first + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      if (!p || p.isWaiting || p.isFolded || p.hasActed) continue;
      // El jugador conserva su turno durante la gracia, sin consumir el reloj de decisión.
      this.state.turnPlayerId = id;
      if (p.connected) this.startTurnTimer();
      else this.clearTurnTimer();
      return;
    }
    // Limpiar estado de reapertura al avanzar a Completar
    this.piqueReopenActive = false;
    this.piqueReopenPendingIds.clear();
    this.piquePreBetPasserIds.clear();
    this.startPhase3CompletarMano();
  }

  /**
   * Reabre la fase PIQUE para jugadores que previamente pasaron,
   * dándoles la oportunidad de igualar o confirmar paso definitivo
   * antes de cobrar banda.
   */
  public reopenPiqueForPassers() {
    for (const id of this.piquePreBetPasserIds) {
      const player = this.state.players.get(id);
      if (player && !player.isWaiting && !this.seatOrder.includes(id)) return lockInterruptedDeal(this);
    }
    this.piqueReopenActive = true;
    this.piqueReopenPendingIds.clear();

    // Solo reabrir a los que pasaron ANTES de que existiera apuesta fija
    const previousPassers = new Set(this.piquePreBetPasserIds);
    this.piquePreBetPasserIds.clear();
    // Limpiar piquePassPlayerIds de los passers pre-apuesta (se repoblarán si confirman paso)
    for (const id of previousPassers) {
      this.piquePassPlayerIds.delete(id);
    }

    // Restaurar elegibilidad en orden de asiento
    for (const id of this.seatOrder) {
      if (!previousPassers.has(id)) continue;
      const p = this.state.players.get(id);
      if (!p || p.isWaiting) continue;

      p.isFolded = false;
      p.hasActed = false;
      this.piqueReopenPendingIds.add(id);
    }

    if (this.piqueReopenPendingIds.size === 0) {
      // Nadie conectado para reabrir — cobrar banda directamente
      // Restaurar passers originales para que restartPique los cobre
      for (const id of previousPassers) {
        this.piquePassPlayerIds.add(id);
      }
      this.restartPique();
      return;
    }

    // Fijar turno al primer passer pendiente según seatOrder
    for (const id of this.seatOrder) {
      if (this.piqueReopenPendingIds.has(id)) {
        this.state.turnPlayerId = id;
        if (this.state.players.get(id)?.connected) this.startTurnTimer();
        else this.clearTurnTimer();
        break;
      }
    }

    console.log(`[MesaRoom] Reapertura de PIQUE: ${this.piqueReopenPendingIds.size} jugador(es) deben confirmar (igualar o paso definitivo).`);
    this.state.lastAction = `Se reabre el Pique: los que pasaron deben decidir si igualan o pasan definitivamente.`;
    this.broadcast("pique-reopen", {
      pendingPlayerIds: Array.from(this.piqueReopenPendingIds),
      currentMaxBet: this.state.currentMaxBet,
    });
  }

  /**
   * Reinicia la fase PIQUE cuando menos de 2 jugadores fueron "voy".
   * - Devuelve apuestas del pique a quienes apostaron
   * - Rota La Mano al siguiente jugador en seatOrder
   * - Recoge cartas, rebaraja y reparte 2 nuevas cartas
   * - NO vuelve a cobrar el ante (ya fue pagado)
   */
  public restartPique(): Promise<void> | void {
    if (this.financialReviewLocked || this.recoveryLocked || this.closingRefundInFlight || this.roomDisposed) return;
    if (this.pendingPiqueSettlement) return this.piqueSettlementInFlight;
    // El único "voy" se resuelve a su favor aunque esté desconectado dentro de su gracia.
    const voyEntry = this.getPlayerEntries().find(([, p]) => !p.isFolded && !p.isWaiting);
    const [voySessionId, voyPlayer] = voyEntry ?? ["", undefined];
    const activeContenders = this.getPlayers().filter(p => !p.isWaiting && (p.connected || p === voyPlayer));
    const aborting = activeContenders.length < 2 || this.piqueRestartCount + 1 > MesaRoom.MAX_PIQUE_RESTARTS;
    const bandaAmount = this.state.minPique >= 1_000_000 ? 500_000 : 200_000;

    if (aborting && this.state.pot > 0) {
      // Sin ante en PIQUE: un pozo principal aquí no tiene liquidación durable definida.
      this.lockForFinancialReview("Mesa bloqueada: pozo sin liquidación verificable al abortar el pique.");
      return;
    }

    const refundCents = voyPlayer ? (this.piqueContributions.get(voySessionId) ?? 0) : 0;
    const payers = aborting || !voyPlayer ? [] : [...this.piquePassPlayerIds]
      .filter(id => id !== voySessionId)
      .map(id => ({ sessionId: id, player: this.state.players.get(id) }))
      .filter((entry): entry is { sessionId: string; player: Player } => Boolean(entry.player))
      .map(({ sessionId, player }) => ({
        sessionId,
        userId: player.supabaseUserId?.trim() ?? "",
        owedCents: bandaAmount,
        chargedCents: Math.max(0, Math.min(bandaAmount, player.chips)),
      }));

    if (this.state.piquePot > 0 || payers.length > 0) {
      // Todo movimiento de dinero exige aporte verificable e identidades durables.
      if (!voyPlayer || refundCents <= 0 || refundCents !== this.state.piquePot || this.piqueRoundNo < 1
        || !voyPlayer.supabaseUserId?.trim() || payers.some(p => !p.userId)) {
        this.lockForFinancialReview("Mesa bloqueada: se requiere revisión financiera manual.");
        console.error(`[MesaRoom] Revisión financiera requerida: liquidación de pique no verificable (room=${this.roomId}, game=${this.currentGameId})`);
        return;
      }
      this.pendingPiqueSettlement = {
        operationId: crypto.randomUUID(),
        gameId: this.currentGameId,
        roundNo: this.piqueRoundNo,
        winnerSessionId: voySessionId,
        winnerUserId: voyPlayer.supabaseUserId.trim(),
        refundCents,
        payers: payers.map(p => ({ ...p })),
        aborting,
        attempts: 0,
      };
      // Congelar la mesa: ni fichas, ni pozo, ni Mano cambian hasta la confirmación.
      this.clearTurnTimer();
      this.state.turnPlayerId = "";
      const previousAutoDispose = this.autoDispose;
      this.autoDispose = false;
      this.state.lastAction = "Liquidando el pique...";
      this.piqueSettlementInFlight = this.runPiqueSettlement(this.pendingPiqueSettlement, previousAutoDispose);
      return this.piqueSettlementInFlight;
    }

    this.finishPiqueRestart(aborting, "", []);
  }

  public lockForFinancialReview(message: string) {
    this.financialReviewLocked = true;
    this.autoDispose = false;
    this.clearTurnTimer();
    this.state.turnPlayerId = "";
    this.state.lastAction = message;
  }

  /** Ejecuta (y reintenta ante resultado incierto) la liquidación pendiente con la misma clave. */
  private async runPiqueSettlement(pending: PendingPiqueSettlement, previousAutoDispose: boolean): Promise<void> {
    const canContinue = () => this.pendingPiqueSettlement === pending
      && this.currentGameId === pending.gameId && !this.roomDisposed && !this.recoveryLocked && !this.financialReviewLocked;
    if (!this.recoveryGameSessionReady && this.recoveryGameCreation) await this.recoveryGameCreation;
    if (!canContinue()) return;
    const saved = await this.persistRecoveryCheckpoint();
    if (!canContinue()) return;
    if (!saved) {
      this.lockForFinancialReview("Mesa bloqueada: no se confirmó el registro previo al pago del pique.");
      void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_checkpoint_unconfirmed op=${pending.operationId}`, this.roomId);
      return;
    }
    while (canContinue()) {
      pending.attempts += 1;
      const result = await SupabaseService.settlePiqueRestart({
        recoveryWriter: this.recoveryWriter,
        operationId: pending.operationId,
        gameId: pending.gameId,
        roundNo: pending.roundNo,
        winnerUserId: pending.winnerUserId,
        refundCents: pending.refundCents,
        payers: pending.payers.map(({ userId, owedCents, chargedCents }) => ({ userId, owedCents, chargedCents })),
        roomId: this.roomId,
        tableName: this.metadata?.tableName,
      });
      if (!canContinue()) return;
      if (result.status === "confirmed") {
        const expectedBanda = pending.payers.reduce((sum, p) => sum + p.chargedCents, 0);
        const expectedDebt = pending.payers.reduce((sum, p) => sum + p.owedCents - p.chargedCents, 0);
        if (result.refundCents !== pending.refundCents || result.bandaTotalCents !== expectedBanda
          || result.pendingTotalCents !== expectedDebt) {
          // La base confirmó otra cosa: no aplicar fichas inventadas.
          this.lockForFinancialReview("Mesa bloqueada: la liquidación confirmada no coincide con la mesa.");
          void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_settlement_mismatch op=${pending.operationId}`, this.roomId);
          return;
        }
        this.autoDispose = previousAutoDispose;
        this.applyPiqueSettlement(pending);
        return;
      }
      if (result.status === "rejected") {
        // Rechazo confirmado sin escrituras: conservar evidencia y pasar a revisión.
        this.lockForFinancialReview("Mesa bloqueada: el ledger rechazó la liquidación del pique.");
        console.error(`[MesaRoom] Liquidación de pique rechazada (${result.errorCode}) op=${pending.operationId} game=${pending.gameId}`);
        void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_settlement_rejected:${result.errorCode} op=${pending.operationId}`, this.roomId);
        return;
      }
      const delay = MesaRoom.PIQUE_SETTLEMENT_RETRY_DELAYS_MS[pending.attempts - 1];
      if (delay === undefined) {
        // Resultado aún incierto: se conserva la operación pendiente para reconciliar con la misma clave.
        this.lockForFinancialReview("Mesa bloqueada: resultado de la liquidación del pique incierto.");
        console.error(`[MesaRoom] Liquidación de pique incierta tras ${pending.attempts} intentos op=${pending.operationId}`);
        void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_settlement_uncertain op=${pending.operationId}`, this.roomId);
        return;
      }
      // La pausa del reloj de juego no debe detener la conciliación del ledger.
      // canContinue vuelve a validar la partida y el estado de la sala al despertar.
      await new Promise<void>(resolve => setTimeout(resolve, delay));
    }
  }

  private applyPiqueSettlement(pending: PendingPiqueSettlement) {
    const winner = this.state.players.get(pending.winnerSessionId);
    // Una reconexión puede cambiar la sesión mientras la RPC está en curso.
    // Resolver todos los titulares antes de aplicar el primer cargo del lote.
    const stop = () => {
      this.lockForFinancialReview("Mesa bloqueada: la liquidación del pique no coincide con los asientos actuales.");
      void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId,
        `pique_settlement_state_changed op=${pending.operationId}`, this.roomId);
    };
    if (!winner || winner.supabaseUserId?.trim() !== pending.winnerUserId || this.state.piquePot !== pending.refundCents) return stop();
    const debits: { payer: PendingPiqueSettlement["payers"][number]; player: Player }[] = [];
    for (const payer of pending.payers) {
      const player = this.state.players.get(payer.sessionId);
      if (!player || player.supabaseUserId?.trim() !== payer.userId || player.chips < payer.chargedCents) return stop();
      debits.push({ payer, player });
    }

    const totalBanda = pending.payers.reduce((sum, p) => sum + p.chargedCents, 0);
    const details: { playerId: string; nickname: string; amount: number; pending: number }[] = [];
    for (const { payer, player } of debits) {
      player.chips -= payer.chargedCents;
      details.push({ playerId: payer.sessionId, nickname: player.nickname, amount: payer.chargedCents, pending: payer.owedCents - payer.chargedCents });
    }
    winner.chips += pending.refundCents + totalBanda;
    this.state.piquePot = 0;
    this.piqueContributions.clear();
    this.piqueStaked.clear();
    this.pendingPiqueSettlement = null;
    this.piqueSettlementInFlight = undefined;

    // El transporte puede cerrarse después del recibo. Ningún aviso debe
    // interrumpir la aplicación de fichas ni dejar la mano sin avanzar.
    for (const { payer } of debits) {
      if (payer.owedCents <= payer.chargedCents) continue;
      try {
        this.clientMap.get(payer.sessionId)?.send("banda-pendiente", {
          owedCents: payer.owedCents, chargedCents: payer.chargedCents,
          pendingCents: payer.owedCents - payer.chargedCents,
        });
      } catch {
        console.warn("[MesaRoom] No se pudo avisar de la banda pendiente.");
      }
    }
    this.state.lastAction = `${winner.nickname} recupera su apuesta del Pique ($${(pending.refundCents / 100).toLocaleString()})`;
    let cobradorBandaId = "";
    if (totalBanda > 0) {
      cobradorBandaId = pending.winnerSessionId;
      const bandaPerPlayer = pending.payers[0].owedCents;
      this.state.lastAction = `${winner.nickname} cobra Banda: $${(totalBanda / 100).toLocaleString()} de ${details.filter(d => d.amount > 0).length} jugador(es)`;
      try {
        this.broadcast("banda", { winnerId: winner.id, winnerNickname: winner.nickname, bandaPerPlayer, totalBanda, details });
      } catch {
        console.warn("[MesaRoom] No se pudo anunciar el cobro de la banda.");
      }
      this.recordEvent({ event: "banda", winner: winner.id, bandaPerPlayer, totalBanda, details, operationId: pending.operationId, time: Date.now(), rng_state: this.getRngState() });
    }
    this.finishPiqueRestart(pending.aborting, cobradorBandaId, pending.payers.map(p => p.sessionId));
  }

  /** Avance de la sala tras un reinicio de pique cuya parte financiera ya está confirmada. */
  private finishPiqueRestart(aborting: boolean, cobradorBandaId: string, payerIds: string[]) {
    this.piqueRestartCount++;
    this.piquePassPlayerIds.clear();
    this.piquePreBetPasserIds.clear();
    this.piqueReopenActive = false;
    this.piqueReopenPendingIds.clear();

    // Quien quedó sin fichas para el pique mínimo pasa a la sala de espera.
    for (const id of payerIds) {
      const p = this.state.players.get(id);
      if (p && p.chips < this.state.minPique) {
        p.isWaiting = true;
        p.isReady = false;
        p.isFolded = true;
      }
    }
    const remaining = this.getPlayers().filter(p => p.connected && !p.isWaiting && p.chips >= this.state.minPique);
    const eligible = new Set(remaining.map(p => p.id));
    const dealerIndex = this.seatOrder.indexOf(this.state.dealerId);
    const start = dealerIndex === -1 ? 0 : (dealerIndex + (this.dealerRotatedThisGame ? 0 : 1)) % this.seatOrder.length;
    const orderedSeats = [...this.seatOrder.slice(start), ...this.seatOrder.slice(0, start)];

    if (aborting || remaining.length < 2) {
      // Si hubo banda pero faltó quórum tras descontarla, preservar la
      // prioridad para el próximo chico aunque el candidato espere recarga.
      if (!aborting && cobradorBandaId) {
        const next = orderedSeats.find(id => id !== cobradorBandaId && this.state.players.get(id)?.connected);
        if (next) this.state.dealerId = next;
        this.dealerRotatedThisGame = false;
      }
      console.log(`[MesaRoom] Abortando pique: ${remaining.length} jugadores sentados, ${this.piqueRestartCount} reinicios. Volviendo a LOBBY.`);
      this.state.pot = 0;
      this.state.piquePot = 0;
      this.state.turnPlayerId = "";
      this.state.activeManoId = "";
      this.state.showdownTimer = 0;
      this.piqueRestartCount = 0;
      Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => {
        p.isReady = false;
        p.hasActed = false;
        p.isFolded = false;
        p.isAllIn = false;
        p.revealedCards = "";
        p.declaredJuego = null;
      });
      this.state.players.forEach((p: Player, sessionId: string) => {
        this.setPlayerCards(sessionId, "");
      });
      this.createDeck();
      this.promoteWaitingPlayers();
      this.state.phase = "LOBBY";
      this.notifyInsufficientBalance();
      return;
    }
    this.notifyInsufficientBalance();

    // Si ya rotó al pasar, el candidato es el dealer actual. Buscar un asiento
    // elegible en orden circular; la excepción del cobrador dura un solo reparto.
    // El reparto incluye también a los titulares en gracia. El recibo ya
    // se aplicó y no debe repetirse si se pierde uno de sus asientos.
    if (!this.hasUniqueSeats(this.getPlayers().filter(p => !p.isWaiting))) return lockInterruptedDeal(this);
    // Hay al menos dos titulares distintos y solo uno puede cobrar la banda.
    const nextMano = orderedSeats.find(id => id !== cobradorBandaId && eligible.has(id))!;
    this.state.dealerId = this.state.activeManoId = nextMano;
    this.dealerRotatedThisGame = false; // Nuevo reparto, aunque conserva el mismo gameId.
    this.assignTurnOrders();

    const newMano = this.state.players.get(this.state.dealerId);
    this.state.lastAction = `Pocos jugadores fueron. La Mano pasa a ${newMano?.nickname}. Repartiendo...`;
    this.recordEvent({ event: 'pique_restart', reason: 'less_than_2_voy', newDealerId: this.state.dealerId, time: Date.now(), rng_state: this.getRngState() });
    this.startPhase2Pique(true);
  }

  /**
   * Fase 3: Completar Mano
   * Primero recoge las cartas de quienes pasaron en PIQUE, luego reparte las 2 cartas restantes a los activos.
   */
  public startPhase3CompletarMano() {
    completarPhase.enter(this);
  }

  /**
   * Entrega el pique al ganador único y continúa con el juego principal.
   * Se llama cuando un jugador gana el pique en la ronda de 3 cartas.
   */
  public awardPiqueAndContinue(winnerId: string) {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed || this.closingAwardsInFlight) return;
    const winner = this.state.players.get(winnerId);
    if (!winner) {
      this.pendingPiqueWinnerId = "";
      this.afterPiqueResolution();
      return;
    }

    return this.confirmClaimedPique(winner, 'pique', recipient => {
      if (this.state.phase === 'SHOWDOWN') {
        this.state.players.forEach(player => { player.revealedCards = ''; });
        this.attemptManoRotation(recipient.id, 'Mano ganó Pique');
      }

      // El ganador del pique se retira del principal tras confirmar su premio.
      recipient.isFolded = true;
      recipient.revealedCards = '';
      this.deck.push(...recipient.cards.split(',').filter(Boolean));
      this.setPlayerCards(recipient.id, '');
      if (recipient.id === this.state.activeManoId) this.transferMano();
      this.pendingPiqueWinnerId = '';
      void this.afterPiqueResolution();
    });
  }

  public confirmClaimedPique(winner: Player, operation: 'pique' | 'pique-showdown', continueHand: (recipient: Player) => void) {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed || this.closingAwardsInFlight || this.closingRefundInFlight) return;
    const piquePot = this.state.piquePot;
    if (piquePot === 0 && operation === 'pique-showdown') return continueHand(winner);
    const award = planPotAwards(piquePot, [winner.id], undefined, this.piqueStaked.get(winner.id) ?? 0)?.[0];
    if (!award) return this.lockForUnpayablePot();
    const { payout, rake } = award;
    const userId = winner.supabaseUserId;
    const resolveRecipient = () => {
      if (this.state.players.get(winner.id) === winner) return winner;
      const holder = operation === 'pique' ? this.pendingPiqueWinnerId : this.pendingLlevoJuegoPlayerId;
      const current = this.state.players.get(holder);
      // ConnectionManager remapea este titular solo tras verificar la identidad.
      return userId && current?.supabaseUserId === userId && !current.isWaiting && this.seatOrder.includes(holder) ? current : undefined;
    };
    return this.runClosingAwards([{ player: winner, payout, rake, operationId: `${operation}-${this.currentGameId}-${winner.id}` }], ([{ player: recipient }]) => {
      recipient.chips += payout;
      this.state.piquePot = 0;
      this.piqueStaked.clear();
      this.state.lastAction = `¡${recipient.nickname} gana el Pique! (+$${(payout / 100).toLocaleString()})`;
      this.recordEvent({ event: 'pique_won', winner: recipient.id, piquePot, payout, rake, time: Date.now(), rng_state: this.getRngState() });
      continueHand(recipient);
    }, false, resolveRecipient);
  }

  /**
   * Después de completar las 4 cartas (o resolver el pique de 3 cartas),
   * verificar cuántos jugadores quedan para el pot principal.
   * - 0 jugadores → abortar
   * - 1 jugador → devolver su apuesta del pot principal y terminar
   * - 2+ jugadores → continuar a APUESTA_4_CARTAS
   */
  public afterPiqueResolution() {
    if (this.closingAwardsInFlight || this.apuesta4CleanupPending || !this.ensureMainPotReconciled()) return;
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);
    // La reserva impide adjudicar el principal al único conectado. Se
    // conserva el bloqueo de un pique pendiente sin quórum para resolverlo.
    if (remaining.filter(p => p.connected || p.isAllIn).length <= 1 && !this.ensurePiqueResolvedForClose()) return;
    if (remaining.length <= 1 && !this.ensureShowdownPotsHaveEligiblePlayers(this.calculateSidePots(remaining))) return;

    console.log(`[MesaRoom] Jugadores restantes para pot principal: ${remaining.length}`);

    if (remaining.length === 0) {
      this.state.pot = 0;
      this.state.piquePot = 0;
      this.promoteWaitingPlayers();
      this.state.phase = "LOBBY";
      this.notifyInsufficientBalance();
      Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => p.isReady = false);
      return;
    }

    if (remaining.length === 1) {
      return this.finishApuesta4WithoutOpponents(remaining, 'refund-solo-abandon');
    }

    // 2+ jugadores → continuar partida normalmente (el pique se resuelve en el showdown final)
    this.startPhaseApuesta4Cartas();
  }

  /**
   * Fase Intermedia: DESCARTE
   * Cada jugador activo descarta las cartas que no le sirven (sin apuestas — las apuestas ya ocurrieron en APUESTA_4_CARTAS).
   */
  public startPhaseDescarte() {
    descartePhase.enter(this);
  }

  /**
   * NUEVA Fase: APUESTA_4_CARTAS
   * Ronda de apuestas con 4 cartas antes del descarte. Inicia en La Mano activa.
   */
  public startPhaseApuesta4Cartas() {
    apuesta4CartasPhase.enter(this);
  }

  /**
   * Calcula y devuelve al jugador la porción de su apuesta de ronda que nadie igualó.
   * Retorna el monto reembolsado (0 si no aplica).
   */
  public refundUncalledBet(): number | Promise<number | null> {
    if (this.uncalledRefundInFlight) return Promise.resolve(null);
    const allPlayers = Array.from(this.state.players.values() as IterableIterator<Player>);
    // Incluir roundBets de TODOS los jugadores conectados (incluidos foldeados que apostaron esta ronda)
    const roundBets = allPlayers
      .filter(p => p.connected || p.roundBet > 0)
      .map(p => p.roundBet)
      .sort((a, b) => b - a);

    if (roundBets.length < 1) return 0;

    const highest = roundBets[0];
    const secondHighest = roundBets.length > 1 ? roundBets[1] : 0;
    const uncalled = highest - secondHighest;

    if (uncalled <= 0) return 0;

    // Encontrar al jugador activo con la apuesta más alta
    const highBetter = allPlayers.find(p => p.roundBet === highest && !p.isFolded);
    if (!highBetter) return 0;
    if (!this.ensureMainPotReconciled()) return Promise.resolve(null);

    return this.applyUncalledRefund(highBetter, uncalled);
  }

  private async applyUncalledRefund(highBetter: Player, uncalled: number): Promise<number | null> {
    const userId = highBetter.supabaseUserId;
    if (!userId.trim() || highBetter.totalMainBet < highBetter.roundBet) {
      this.lockForFinancialReview('Mesa bloqueada: titular o aporte del exceso no verificable.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return null;
    }
    const operationId = `uncalled-${this.currentGameId}-${userId}-${this.state.phase}-${this.currentTimeline.length}`;
    this.uncalledRefundInFlight = true;
    this.apuesta4CreditsInFlight.add(userId);
    try {
      return await this.confirmRoundRefund(highBetter, uncalled, operationId, 'Apuesta no igualada', (recipient) => {
        recipient.chips += uncalled;
        recipient.isAllIn = false;
        recipient.roundBet -= uncalled;
        recipient.totalMainBet -= uncalled;
        this.state.pot -= uncalled;
        // Conservar que hubo una apuesta: devolver el exceso no convierte la ronda en all-check.
        this.state.lastAction = `${recipient.nickname} recupera $${(uncalled / 100).toLocaleString()} (nadie igualó)`;
      }) ? uncalled : null;
    } finally {
      this.uncalledRefundInFlight = false;
      this.apuesta4CreditsInFlight.delete(userId);
    }
  }

  private async confirmRoundRefund(player: Player, amount: number, operationId: string, reason: string, apply: (recipient: Player) => void): Promise<boolean> {
    // El objeto Player es mutable, incluso si conserva la misma sesión.
    const original = betSnapshot(player);
    const userId = original.supabaseUserId;
    const gameId = this.currentGameId;
    const { phase, pot } = this.state;
    let error: string | undefined;
    this.ledgerWritesInFlight += 1;
    try {
      try {
        const result = await SupabaseService.refundPlayer(userId, amount, gameId,
          { recoveryWriter: this.recoveryWriter, roomId: this.roomId, reason, operationId, requireReceipt: true });
        if (result?.success !== true) error = String(result?.error ?? 'acuse ausente');
      } catch (cause) {
        error = String(cause);
      }
      if (this.hasPendingHandCancellation()) return false;
      const current = this.currentGameId === gameId && !this.roomDisposed;
      const recipient = phase === 'GUERRA_LATERAL' ? this.resolveDeclarationLateralPlayer(original)
        : this.resolveBetParticipant(original);
      const matched = Math.max(0, ...this.getPlayers().filter(p => p !== recipient).map(p => p.roundBet));
      if (error !== undefined || !current || this.state.phase !== phase || !recipient
          || original.roundBet - matched !== amount || this.state.pot !== pot) {
        if (current && !this.financialReviewLocked) this.lockForFinancialReview('Mesa bloqueada: no se pudo conciliar la devolución.');
        void AlertService.refundFailed(userId, amount, gameId, error ?? 'asiento o ronda cambió', this.roomId).catch(() => undefined);
        return false;
      }
      if (this.financialReviewLocked || this.recoveryLocked) return false;
      apply(recipient);
      return true;
    } finally {
      this.ledgerWritesInFlight -= 1;
    }
  }
  /**
   * Termina la mano prematuramente cuando nadie igualó la apuesta y el pot principal queda en 0.
   * Resuelve el pique (si hay piquePot > 0) comparando las manos, limpia el estado y rota La Mano.
   */
  public endHandEarlyAfterFoldOut() {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed || this.closingAwardsInFlight
        || this.apuesta4CleanupPending || this.pendingShowdownData) return;
    if (this.declarationLateral) return this.lockDeclarationLateral();
    if (!this.ensureMainPotReconciled()) return;
    const finalShowdown = this.state.phase === 'SHOWDOWN' || this.state.phase === 'SHOWDOWN_WAIT';
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);
    if ((this.isLateDecisionPhase || finalShowdown || remaining.length === 0) && !this.ensurePiqueResolvedForClose()) return;
    if (!this.ensureShowdownPotsHaveEligiblePlayers(this.calculateSidePots(remaining))) return;
    if (this.state.pot > 0 && (remaining.length !== 1 || (finalShowdown && remaining[0].id !== this.state.turnPlayerId))) {
      this.lockForFinancialReview('Mesa bloqueada: el cierre temprano no tiene un ganador único verificable.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    // El ganador del pique se decide por mano, no por orden de asiento: planificarlo antes de pagar el principal.
    const manoId = this.state.activeManoId || this.state.dealerId;
    let piqueWinner = remaining[0];
    let piqueBestHand = piqueWinner ? evaluateHand(piqueWinner.cards) : { type: 'NINGUNA' as const, points: 0 };
    if (piqueWinner) {
      let bestPoints = piqueBestHand.points + (piqueWinner.id === manoId ? 1 : 0);
      for (const p of remaining.slice(1)) {
        const hand = evaluateHand(p.cards);
        const points = hand.points + (p.id === manoId ? 1 : 0);
        if (compareHands({ ...hand, points }, { ...piqueBestHand, points: bestPoints }) > 0) {
          piqueWinner = p; piqueBestHand = hand; bestPoints = points;
        }
      }
    }
    const legacyPiqueAward = this.state.piquePot > 0 && piqueWinner
      ? planPotAwards(this.state.piquePot, [piqueWinner.id], undefined, this.piqueStaked.get(piqueWinner.id) ?? 0)?.[0] : undefined;
    if (this.state.piquePot > 0 && remaining.length > 0 && !legacyPiqueAward) return this.lockForUnpayablePot();
    this.clearTurnTimer();

    // Si no queda ningún participante, reembolsar todas las apuestas activas
    // y volver al lobby. Esto previene que los botes queden varados en memoria.
    if (remaining.length === 0) {
      this.refundAllActiveBets();
      return;
    }

    const awards: { player: Player; payout: number; rake: number; operationId: string; pot: 'main' | 'pique' }[] = [];
    const { pot, piquePot, phase } = this.state;
    const gameId = this.currentGameId;
    if (remaining.length === 1 && this.state.pot > 0) {
      const player = remaining[0];
      const award = this.planSingleWinnerMainAward(player);
      if (!award) return;
      awards.push({ ...award, player, operationId: `early-end-pot-${gameId}-${player.id}`, pot: 'main' });
    }
    if (legacyPiqueAward && piqueWinner) {
      awards.push({ ...legacyPiqueAward, player: piqueWinner,
        operationId: `early-end-pique-${gameId}-${piqueWinner.id}`, pot: 'pique' });
    }
    this.state.turnPlayerId = '';
    this.clearShowdownAutoTimer();
    return this.runClosingAwards(awards, confirmed => {
      for (const { player, payout, rake, pot: kind } of confirmed) {
        player.chips += payout;
        this.state.lastAction = `${player.nickname} gana ${kind === 'main' ? 'el pozo' : 'el Pique'}`;
        this.recordEvent({ event: kind === 'main' ? 'pot_won_early' : 'pique_won_early', winner: player.id,
          ...(kind === 'main' ? { pot } : { piquePot }), payout, rake, time: Date.now(), rng_state: this.getRngState() },
          { checkpoint: false });
      }
      // El pozo sigue visible, pero sus aportes ya no se pueden devolver.
      this.earlyAwardsPublished = true;
      this.apuesta4CleanupPending = true;
      this.scheduleEarlyCleanup(gameId, phase);
    });
  }

  // ── Resolución de pique diferido tras APUESTA_4_CARTAS ──

  /** Resuelve el pique diferido y luego inicia DESCARTE o finaliza la mano. */
  public resolveAndStartDescarte() {
    if (this.apuesta4CleanupPending || (this.apuesta4PiqueClosing && this.state.phase === 'SHOWDOWN')
        || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting && (p.connected || this.state.phase === 'APUESTA_4_CARTAS'));

    if (remaining.length === 1 && !this.getPlayers().some(p => p.passedWithJuego && this.state.piquePot > 0)) {
      return this.finishApuesta4WithoutOpponents(remaining, 'early-end-pot', true);
    }
    if (remaining.length <= 1) {
      this.resolvePiqueAfterApuesta4();
      if (this.state.phase === 'SHOWDOWN') {
        return;
      }
      this.endHandEarlyAfterFoldOut();
      return;
    }

    // ── NUEVO: validación de juego cuando todos hicieron check ──
    if (this.state.currentMaxBet === 0) {
      const playersWithJuego = remaining.filter(p => {
        const hand = evaluateHand(p.cards);
        return hand.type !== 'NINGUNA';
      });

      if (playersWithJuego.length > 0) {
        // Hay juego sin reclamar → re-preguntar a todos antes de DESCARTE
        this.startJuegoValidation(remaining, playersWithJuego);
        return;
      }
    }
    // ──────────────────────────────────────────────────────────

    // Flujo normal (sin juego, o ya se resolvió)
    this.resolvePiqueAfterApuesta4();
    if (this.state.phase === 'SHOWDOWN') {
      return;
    }
    this.startPhaseDescarte();
  }

  private startApuesta4PiqueShowdown(
    contestantIds: string[],
    winnerIds: string[],
    continuation: "DESCARTE" | "CLEANUP" | "REOPEN_BETTING" = "DESCARTE",
    reopenCallers: { playerId: string; amount: number }[] = [],
  ) {
    this.pendingPiqueWinnerIds = [...winnerIds];
    this.pendingPiqueContestantIds = [...contestantIds];
    this.pendingPiqueContinuation = continuation;
    this.pendingPiqueReopenCallers = [...reopenCallers];
    this.pendingPiqueWinnerId = winnerIds.length === 1 ? winnerIds[0] : "";
    this.state.phase = 'SHOWDOWN';
    // Los dos orígenes parten de al menos un reclamante o concursante.
    // resolveHandWinners siempre incluye la mejor mano de ese conjunto.
    this.state.turnPlayerId = winnerIds[0];
    this.state.showdownTimer = 0;
    this.startShowdownAutoTimer();
  }

  public async finalizeApuesta4PiqueShowdown() {
    if (this.apuesta4PiqueClosing || this.financialReviewLocked || this.recoveryLocked
        || this.state.phase !== 'SHOWDOWN' || this.pendingPiqueWinnerIds.length === 0) return;
    if (!this.ensureMainPotReconciled()) return;
    this.clearShowdownAutoTimer();
    this.apuesta4PiqueClosing = true;
    try {
      await this.closeApuesta4PiqueShowdown();
    } finally {
      this.apuesta4PiqueClosing = false;
    }
  }

  private async closeApuesta4PiqueShowdown() {
    const winnerIds = [...this.pendingPiqueWinnerIds];
    const continuation = this.pendingPiqueContinuation;

    if (!await this.payApuesta4Pique(winnerIds)) return;

    // Un reingreso puede haber remapeado las sesiones mientras llegaba el acuse.
    const reopenCallers = [...this.pendingPiqueReopenCallers];
    for (const contestantId of this.pendingPiqueContestantIds) {
      const contestant = this.state.players.get(contestantId);
      if (!contestant) continue;
      contestant.revealedCards = "";
      this.collectPlayerCards(contestantId, false);
    }

    // Perder el transporte no retira a un rival durante la gracia.
    const remaining = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting);

    if (remaining.length <= 1 || continuation === "CLEANUP") {
      await this.finishApuesta4WithoutOpponents(remaining, 'refund-solo-pique-deferred');
      return;
    }

    this.clearApuesta4PiquePreview();
    if (continuation === "REOPEN_BETTING") {
      await this.applyCallersAndReopenBetting(reopenCallers);
      return;
    }

    this.startPhaseDescarte();
  }

  private clearApuesta4PiquePreview() {
    this.pendingPiqueContestantIds = [];
    this.pendingPiqueWinnerIds = [];
    this.pendingPiqueWinnerId = "";
    this.pendingPiqueContinuation = "DESCARTE";
    this.pendingPiqueReopenCallers = [];
  }

  public async finishApuesta4WithoutOpponents(remaining: Player[], operation: string, includePique = false) {
    if (this.apuesta4CleanupPending || !this.ensureMainPotReconciled()) return;
    if (!this.ensureShowdownPotsHaveEligiblePlayers(this.calculateSidePots(remaining))) return;
    const amount = this.state.pot + (includePique ? this.state.piquePot : 0);
    const solo = remaining.length === 1 ? remaining[0] : undefined;
    const award = includePique && solo && amount > 0 ? this.planSingleWinnerMainAward(solo, this.state.piquePot) : null;
    if (includePique && solo && amount > 0 && !award) return;
    this.apuesta4CleanupPending = true;
    this.clearTurnTimer();
    this.state.turnPlayerId = '';
    const gameId = this.currentGameId;
    if (amount > 0 && !solo) {
      this.lockForFinancialReview('Mesa bloqueada: quedó un pozo sin destinatario.');
      return;
    }
    if (amount > 0 && solo) {
      const operationId = `${operation}-${gameId}-${solo.id}`;
      const { payout, rake } = award ?? { payout: amount, rake: 0 };
      if (!await this.confirmPotAward(solo, payout, rake, operationId, recipient => {
        recipient.chips += payout;
        this.state.pot = 0;
        if (includePique) { this.state.piquePot = 0; this.piqueStaked.clear(); }
        this.state.players.forEach(p => { p.totalMainBet = 0; p.roundBet = 0; });
        this.state.lastAction = includePique ? `${recipient.nickname} gana el pozo` : `${recipient.nickname} recupera su apuesta`;
      })) return;
    }
    if (!this.apuesta4CleanupPending || this.roomDisposed || this.currentGameId !== gameId
        || this.financialReviewLocked || this.recoveryLocked) return;
    this.clearApuesta4PiquePreview();
    this.state.turnPlayerId = '';
    this.scheduleEarlyCleanup(gameId, this.state.phase);
  }

  // ── JUEGO_VALIDACION: re-pregunta tras all-check con juego detectado ──

  /**
   * Inicia la fase JUEGO_VALIDACION cuando todos hicieron check en APUESTA_4_CARTAS
   * y al menos un jugador tiene juego (PRIMERA, CHIVO o SEGUNDA).
   * Broadcast a TODOS los jugadores activos: deben elegir Pass, Ir (call) o Cantar Juego.
   */
  public startJuegoValidation(activePlayers: Player[], playersWithJuego: Player[]) {
    this.clearTurnTimer();
    this.state.phase = "JUEGO_VALIDACION";
    console.log(`[MesaRoom] JUEGO_VALIDACION: ${playersWithJuego.length} jugador(es) con juego detectado(s) tras all-check`);

    // Inicializar tracking
    this.juegoValidationPendingIds.clear();
    this.juegoValidationResponses.clear();
    this.juegoValidationPlayersWithJuego = playersWithJuego.map(p => p.id);
    this.juegoValidationEffectiveBet = 0;
    this.juegoValidationCallerId = "";

    for (const p of activePlayers) {
      this.juegoValidationPendingIds.add(p.id);
      p.hasActed = false;
    }

    // El estado de la mano es privado: no revelar públicamente quién tiene juego.
    this.broadcast("juego-validation-open", {
      minPique: this.state.minPique,
      timeLimit: 30,
    });
    for (const p of activePlayers) {
      const playerWithJuego = playersWithJuego.find((candidate) => candidate.id === p.id);
      this.clientMap.get(p.id)?.send("juego-validation-start", {
        hasJuego: Boolean(playerWithJuego),
        handType: playerWithJuego ? evaluateHand(p.cards).type : "NINGUNA",
        minPique: this.state.minPique,
        timeLimit: 30,
      });
    }

    // Timeout: si no responden en 30s, auto-pass para todos
    this.juegoValidationTimer = this.clock.setTimeout(() => {
      if (this.financialReviewLocked || this.recoveryLocked || this.state.phase !== 'JUEGO_VALIDACION') return;
      console.log(`[MesaRoom] JUEGO_VALIDACION timeout — auto-pass`);
      // El ghost restore sustituye el objeto Player y su sesión mientras
      // corre el timer. Resolver contra el roster actual, no objetos obsoletos.
      const currentPlayers = this.getPlayers();
      const currentActive = activePlayers.flatMap(original => {
        const matches = currentPlayers.filter(player => player === original
          || (original.supabaseUserId && !player.isWaiting && player.supabaseUserId === original.supabaseUserId));
        return matches.length === 1 ? [matches[0]] : [];
      });
      if (currentActive.length !== activePlayers.length || new Set(currentActive).size !== currentActive.length) {
        this.financialReviewLocked = true;
        this.autoDispose = false;
        this.state.turnPlayerId = '';
        this.state.lastAction = 'Mesa bloqueada: validación requiere revisión manual.';
        return;
      }
      const currentWithJuego = this.juegoValidationPlayersWithJuego
        .map(id => this.state.players.get(id))
        .filter((player): player is Player => Boolean(player));
      for (const id of this.juegoValidationPendingIds) {
        this.juegoValidationResponses.set(id, { action: 'pass' });
      }
      this.juegoValidationPendingIds.clear();
      this.resolveJuegoValidation(currentActive, currentWithJuego);
    }, 30_000);
  }

  /**
   * Resuelve la fase JUEGO_VALIDACION tras recibir todas las respuestas (o timeout).
   */
  public resolveJuegoValidation(_activePlayers: Player[], _playersWithJuego: Player[]) {
    if (this.closingRefundInFlight || this.roomDisposed || this.financialReviewLocked || this.recoveryLocked) return;
    // Limpiar timer
    if (this.juegoValidationTimer) {
      this.juegoValidationTimer.clear();
      this.juegoValidationTimer = undefined;
    }

    const claimants: string[] = [];
    const callers: { playerId: string; amount: number }[] = [];

    for (const [playerId, response] of this.juegoValidationResponses) {
      // Una reconexión cambia la clave de sesión, nunca el autor de la intención.
      if (response.userId !== undefined && this.state.players.get(playerId)?.supabaseUserId !== response.userId) {
        this.lockForFinancialReview('Mesa bloqueada: cambió el titular de la respuesta de validación.');
        return;
      }
      if (response.action === 'claim-juego') {
        claimants.push(playerId);
      } else if (response.action === 'call') {
        callers.push({
          playerId,
          amount: response.amount || this.state.minPique,
        });
      }
    }
    callers.sort((a, b) => this.seatOrder.indexOf(a.playerId) - this.seatOrder.indexOf(b.playerId));

    // ── CASO: Hay claimant(s) ──
    if (claimants.length > 0) {
      this.resolveClaimantsWithCallers(claimants, callers);
      return;
    }

    // ── CASO: Solo callers, sin claimants ──
    if (callers.length > 0) {
      void this.applyCallersAndReopenBetting(callers);
      return;
    }

    // ── CASO: Todos pasaron ──
    // Flujo normal: sin reclamantes, el pique se integra al pozo principal.
    this.resolvePiqueAfterApuesta4();
    this.startPhaseDescarte();
  }

  /**
   * Resuelve cuando al menos un jugador reclamó juego (claim-juego).
   * 1. Determina el claimant ganador (jerarquía SEGUNDA > CHIVO > PRIMERA)
   * 2. Paga el pique al ganador (con 5% rake)
   * 3. Todos los claimants salen del pot principal (isFolded = true)
   * 4. Si hay callers, reabre la ronda de apuestas
   * 5. Si no hay callers y solo queda 1 → devolución + nueva ronda
   * 6. Si 2+ quedan → DESCARTE
   */
  private resolveClaimantsWithCallers(
    claimants: string[],
    callers: { playerId: string; amount: number }[],
  ) {
    // 1. Determinar todos los ganadores con la regla única de comparación.
    // El bono se aplica antes de decidir si el pique debe dividirse.
    const claimantPlayers: Player[] = [];
    for (const id of claimants) {
      const player = this.state.players.get(id);
      if (!player || player.isWaiting || player.isFolded) return this.lockForUnpayablePot();
      claimantPlayers.push(player);
    }
    const winnerIds = resolveHandWinners(claimantPlayers, this.state.activeManoId);

    // Validar el grupo completo antes de retirar, revelar o transferir la Mano.
    for (const p of claimantPlayers) {
      p.isFolded = true;
      p.passedWithJuego = true;
      p.revealedCards = p.cards;
      if (p.id === this.state.activeManoId) this.transferMano();
    }
    for (const p of claimantPlayers) {
      this.broadcast("pique-fold-reveal", {
        playerId: p.id,
        llevaJuego: true,
        cards: p.cards,
      });
    }

    if (callers.length === 0) {
      const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
        .filter(p => !p.isFolded && !p.isWaiting);
      this.startApuesta4PiqueShowdown(claimants, winnerIds, remaining.length <= 1 ? "CLEANUP" : "DESCARTE");
      return;
    }

    this.startApuesta4PiqueShowdown(claimants, winnerIds, "REOPEN_BETTING", callers);
  }

  /**
   * Aplica las apuestas de los callers y reabre la ronda de apuestas.
   * Los jugadores que no igualaron deberán actuar (igualar, subir o pasar).
   */
  private async applyCallersAndReopenBetting(callers: { playerId: string; amount: number }[]) {
    const applied = await this.collectValidationCallerContributions(callers);
    if (!applied || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;
    if (applied.size === 0) {
      this.resolvePiqueAfterApuesta4();
      if (this.state.piquePot === 0) this.startPhaseDescarte();
      return;
    }
    this.reopenBettingAfterValidation();
  }

  private reopenBettingAfterValidation() {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;
    this.state.phase = "APUESTA_4_CARTAS";
    // Reabrir ronda: los que no han actuado o no igualaron deben hacerlo
    // Empezar desde La Mano para mantener orden correcto
    this.state.turnPlayerId = this.state.activeManoId;
    this.advanceTurnBetting(this.state.activeManoId, () => this.resolveAndStartDescarte());
  }

  private async collectValidationCallerContributions(
    callers: { playerId: string; amount: number }[],
  ): Promise<Map<string, number> | null> {
    const applied = new Map<string, number>();
    const gameId = this.currentGameId;
    const phase = this.state.phase;
    const canContinue = () => this.currentGameId === gameId && this.state.phase === phase
      && !this.roomDisposed && !this.financialReviewLocked && !this.recoveryLocked;
    // Una respuesta posterior puede pertenecer a una nueva sesión del
    // mismo titular. El importe y la identidad se fijan antes del primer débito.
    const originals = callers.map(({ playerId }) => {
      const player = this.state.players.get(playerId);
      return player && betSnapshot(player);
    });
    for (const [index, caller] of callers.entries()) {
      if (!canContinue()) return null;
      const original = originals[index];
      if (!original) continue;
      const player = this.resolveBetParticipant(original);
      if (!player || !original.supabaseUserId.trim()) {
        this.lockForFinancialReview('Mesa bloqueada: no se pudo verificar el asiento de validación.');
        return null;
      }
      if (player.chips <= 0) continue;
      const actualBet = Math.min(caller.amount, player.chips);
      if (!Number.isSafeInteger(caller.amount) || !Number.isSafeInteger(actualBet) || actualBet <= 0) {
        this.lockForFinancialReview('Mesa bloqueada: no se pudo validar el aporte de juego.');
        return null;
      }

      const pot = this.state.pot;
      this.ledgerWritesInFlight += 1;
      let result: Awaited<ReturnType<typeof SupabaseService.recordBet>>;
      try {
        result = await SupabaseService.recordBet(
          original.supabaseUserId,
          actualBet,
          gameId,
          undefined,
          {
            recoveryWriter: this.recoveryWriter,
            roomId: this.roomId,
            tableName: this.metadata?.tableName,
            phase: 'JUEGO_VALIDACION',
            operationId: `validation-call-${gameId}-${original.id}`,
          },
        );
      } catch (cause) {
        result = { success: false, uncertain: true, error: String(cause) };
      } finally {
        this.ledgerWritesInFlight -= 1;
      }
      if (this.hasPendingHandCancellation() || this.currentGameId !== gameId || this.roomDisposed) return null;
      const current = this.resolveBetParticipant(original);
      if (result?.success === false && !result.uncertain && !result.requiresReview) {
        if (!canContinue()) return null;
        if (current) this.clientMap.get(current.id)?.send('error', { message: 'No se pudo registrar tu apuesta. Intenta de nuevo.' });
        continue;
      }
      if (result?.success !== true || result.uncertain || result.requiresReview
          || !canContinue() || !current || this.state.pot !== pot) {
        if (!this.financialReviewLocked) this.lockForFinancialReview('Mesa bloqueada: débito de validación sin conciliar.');
        void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
        return null;
      }
      current.chips -= actualBet;
      current.isAllIn = current.chips === 0;
      current.roundBet += actualBet;
      current.totalMainBet += actualBet;
      this.state.pot += actualBet;
      current.hasActed = true;
      if (current.roundBet > this.state.currentMaxBet) {
        this.state.currentMaxBet = current.roundBet;
        this.state.highestBetPlayerId = current.id;
      }
      applied.set(current.id, actualBet);
    }
    return applied;
  }

  /** Resuelve la competencia de pique entre jugadores que pasaron con juego en APUESTA_4_CARTAS. */
  public resolvePiqueAfterApuesta4() {
    if (this.state.piquePot <= 0) return;

    const contestants = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => p.passedWithJuego);

    if (contestants.length === 0) {
      const unresolvedPiquePot = this.state.piquePot;
      this.state.pot += unresolvedPiquePot;
      this.state.piquePot = 0;
      this.recordEvent({ event: 'pique_added_to_main_pot', piquePot: unresolvedPiquePot, time: Date.now(), rng_state: this.getRngState() });
      console.log(`[MesaRoom] Nadie ganó el pique — $${unresolvedPiquePot} se suma al pozo principal`);
      return;
    }

    if (contestants.length === 1) {
      contestants[0].revealedCards = contestants[0].cards;
      this.startApuesta4PiqueShowdown([contestants[0].id], [contestants[0].id]);
      return;
    }

    const winnerIds = resolveHandWinners(contestants, this.state.activeManoId);

    for (const contestant of contestants) {
      contestant.revealedCards = contestant.cards;
    }

    this.startApuesta4PiqueShowdown(
      contestants.map((contestant) => contestant.id),
      winnerIds,
    );
  }

  private async confirmPotAward(
    player: Player, payout: number, rake: number, operationId: string, apply?: (recipient: Player) => void,
    observation?: { onReceipt: () => void; withTableContext: boolean; resolveRecipient?: () => Player | undefined },
  ): Promise<boolean> {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return false;
    const userId = player.supabaseUserId;
    const original = apply && betSnapshot(player);
    const { pot, piquePot } = this.state;
    if (!userId.trim()) {
      this.lockForFinancialReview('Mesa bloqueada: premio sin titular.');
      return false;
    }
    const gameId = this.currentGameId;
    const phase = this.state.phase;
    let confirmed = false;
    this.ledgerWritesInFlight += 1;
    if (apply) this.apuesta4CreditsInFlight.add(userId);
    try {
      try {
        const context = observation?.withTableContext ? {
          roomId: this.roomId, tableName: this.metadata?.tableName || 'Mesa VIP',
          playersPresent: this.getPlayers().map(p => ({ odisplayName: p.nickname })),
        } : {};
        const receipt = await SupabaseService.awardPot(userId, payout, rake, gameId, undefined,
          { ...context, recoveryWriter: this.recoveryWriter, operationId, requireReceipt: true });
        confirmed = receipt?.success === true;
        if (confirmed) observation?.onReceipt();
      } catch {
        // Un transporte roto no equivale a un rechazo ni habilita otro premio.
      }
      if (this.hasPendingHandCancellation() || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed
          || this.currentGameId !== gameId) return false;
      const recipient = original ? this.resolveBetParticipant(original) : observation?.resolveRecipient?.();
      if (confirmed && this.state.phase === phase && recipient?.supabaseUserId === userId
          && (!apply || (this.state.pot === pot && this.state.piquePot === piquePot))) {
        apply?.(recipient);
        return true;
      }
      this.lockForFinancialReview('Mesa bloqueada: no se pudo conciliar el premio.');
      void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
      return false;
    } finally {
      this.ledgerWritesInFlight -= 1;
      if (apply) this.apuesta4CreditsInFlight.delete(userId);
    }
  }

  private async runClosingAwards<T extends { player: Player; payout: number; rake: number; operationId: string }>(
    plan: readonly T[],
    publish: (confirmed: readonly T[]) => void,
    withTableContext = false,
    resolveSeat?: () => Player | undefined,
  ): Promise<void> {
    if (this.closingAwardsInFlight || this.closingRefundInFlight || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;
    const gameId = this.currentGameId;
    const { phase, pot, piquePot } = this.state;
    // Las referencias de operación son inmutables. Al publicar, acreditar solo el
    // asiento actual del mismo titular y con las mismas cartas, fichas y apuestas.
    const rows = plan.map(row => ({ ...row, userId: row.player.supabaseUserId, original: betSnapshot(row.player) }));
    this.closingAwardsInFlight = true;
    this.ledgerWritesInFlight += 1;
    const users = new Set(rows.map(row => row.userId).filter(Boolean));
    users.forEach(user => this.apuesta4CreditsInFlight.add(user));
    const confirmed: string[] = [];
    const recipient = (row: typeof rows[number]) => {
      const current = resolveSeat ? resolveSeat() : this.resolveBetParticipant(row.original);
      if (!current || current.supabaseUserId !== row.userId) return;
      row.player = current;
      return current;
    };
    const canContinue = () => !this.financialReviewLocked && !this.recoveryLocked && !this.roomDisposed
      && this.currentGameId === gameId && this.state.phase === phase && this.state.pot === pot && this.state.piquePot === piquePot
      && rows.every(row => row.userId.trim() && recipient(row) !== undefined);
    const noteInterrupted = (next: number, unconfirmed: string | null = null) => {
      if (this.roomDisposed || this.currentGameId !== gameId) return;
      if (!this.financialReviewLocked) {
        this.lockForFinancialReview('Mesa bloqueada: la liquidación no coincide con la mano activa.');
        void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
      }
      this.recordUnconfirmedAwards(confirmed, unconfirmed, rows.slice(next).map(item => item.operationId));
    };
    try {
      for (const [i, row] of rows.entries()) {
        if (!canContinue()) return noteInterrupted(i);
        let received = false;
        if (!await this.confirmPotAward(row.player, row.payout, row.rake, row.operationId, undefined, {
          withTableContext,
          resolveRecipient: () => recipient(row),
          onReceipt: () => {
            received = true;
            confirmed.push(row.operationId);
          },
        })) {
          return noteInterrupted(i + 1, received ? null : row.operationId);
        }
      }
      if (!canContinue()) return noteInterrupted(rows.length);
    } finally {
      this.closingAwardsInFlight = false;
      this.ledgerWritesInFlight -= 1;
      users.forEach(user => this.apuesta4CreditsInFlight.delete(user));
    }
    // El premio definitivo ya está confirmado. Concluir la sesión antes
    // de publicar el replay impide que un reinicio vuelva a cargar la mano.
    if (this.verifiedRecovery && withTableContext) {
      if (!await this.finishPublishedHand(this.adminHandId) || !canContinue()) return;
    }
    // La publicación puede iniciar el cierre de la sesión. Liberar solo los
    // indicadores de este pago antes de entregarle el control, sin otro await.
    publish(rows);
  }

  private scheduleEarlyCleanup(gameId: string, phase: string) {
    // El final anticipado no genera replay. Confirmar desde ahora, aunque la
    // sala se destruya antes de que expire el reloj de presentación.
    const closing = this.recoveryGameSessionReady ? this.finishPublishedHand(this.adminHandId) : undefined;
    this.clock.setTimeout(async () => {
      if (closing && !await closing) return;
      if (!this.apuesta4CleanupPending || this.roomDisposed || this.financialReviewLocked || this.recoveryLocked
          || this.currentGameId !== gameId || this.state.phase !== phase) return;
      this.cleanupRound();
    }, 3000);
  }

  private recordUnconfirmedAwards(confirmed: string[], unconfirmed: string | null, notSent: string[]) {
    // Falta de acuse no equivale a reverso. Este diagnóstico no reanuda la mano.
    const metadata = { confirmed, unconfirmed, notSent };
    this.recordEvent({ event: 'closing_awards_unconfirmed', ...metadata, time: Date.now() }, { checkpoint: false });
    const reference = confirmed[0] ?? unconfirmed ?? notSent[0];
    if (reference) return AlertService.emitAsync({
      severity: 'critical', category: 'settlement',
      title: 'Liquidación requiere conciliación',
      room_id: this.roomId, game_id: this.currentGameId, metadata,
      dedupe_key: `settlement-review:${reference}`,
    }).catch(() => undefined);
  }

  private async confirmInterimAwards<T extends { payout: number; rake: number; operationId: string }>(
    plan: readonly T[], resolvePlayer: (row: T) => Player | undefined,
  ): Promise<boolean> {
    const gameId = this.currentGameId;
    const phase = this.state.phase;
    const confirmed: string[] = [];
    const canContinue = () => this.currentGameId === gameId && this.state.phase === phase
      && !this.financialReviewLocked && !this.recoveryLocked && !this.roomDisposed;
    const stop = (next: number, unconfirmed: string | null = null) => {
      if (!this.roomDisposed && this.currentGameId === gameId) {
        this.recordUnconfirmedAwards(confirmed, unconfirmed, plan.slice(next).map(row => row.operationId));
      }
      return false;
    };
    for (const [index, row] of plan.entries()) {
      const player = resolvePlayer(row);
      if (!player || !canContinue()) return stop(index);
      let received = false;
      const mayApply = await this.confirmPotAward(player, row.payout, row.rake, row.operationId, undefined, {
        withTableContext: false,
        resolveRecipient: () => resolvePlayer(row),
        onReceipt: () => {
          received = true;
          confirmed.push(row.operationId);
        },
      });
      if (!mayApply) return stop(index + 1, received ? null : row.operationId);
    }
    return canContinue() || stop(plan.length);
  }

  private async payApuesta4Pique(winnerIds: string[]): Promise<boolean> {
    if (this.state.piquePot === 0) return true;

    const totalPique = this.state.piquePot;
    const staked = winnerIds.reduce((sum, id) => sum + (this.piqueStaked.get(id) ?? 0), 0);
    const plan = planPotAwards(totalPique, winnerIds, this.seatOrder, staked);
    const split = winnerIds.length > 1;
    const gameId = this.currentGameId;
    const phase = this.state.phase;
    const awards: {
      snapshot: ReturnType<typeof betSnapshot>; folded: boolean; stake?: number;
      payout: number; rake: number; operationId: string;
    }[] = [];
    const users = new Set<string>();
    for (const { winnerId: id, payout, rake } of plan ?? []) {
      const player = this.state.players.get(id);
      if (!player?.supabaseUserId.trim() || users.has(player.supabaseUserId)) {
        this.lockForUnpayablePot();
        return false;
      }
      users.add(player.supabaseUserId);
      awards.push({
        snapshot: betSnapshot(player), folded: player.isFolded, stake: this.piqueStaked.get(id),
        payout, rake, operationId: `pique-${split ? 'split' : 'apuesta4'}-${gameId}-${id}`,
      });
    }
    if (!awards.length) {
      this.lockForUnpayablePot();
      return false;
    }
    // Los reclamantes ya se retiraron del principal. El pique conserva sus
    // titulares y aportes originales aunque Colyseus remapee sus sesiones.
    const recipients = () => {
      if (this.state.piquePot !== totalPique || this.currentGameId !== gameId || this.state.phase !== phase) return;
      const seats = awards.map(({ snapshot, folded }) => this.resolveBetParticipant(snapshot, folded));
      if (seats.every((p, i): p is Player => !!p && this.piqueStaked.get(p.id) === awards[i].stake)) return seats;
    };
    users.forEach(userId => this.apuesta4CreditsInFlight.add(userId));
    try {
      const paid = await this.confirmInterimAwards(awards, row =>
        recipients()?.find(p => p.supabaseUserId === row.snapshot.supabaseUserId));
      if (this.roomDisposed || this.currentGameId !== gameId || this.financialReviewLocked || this.recoveryLocked) return false;
      const seats = recipients();
      if (!paid || !seats) {
        if (paid) this.recordUnconfirmedAwards(awards.map(row => row.operationId), null, []);
        this.lockForFinancialReview('Mesa bloqueada: cambió el reparto durante el pago de pique.');
        return false;
      }
      this.state.piquePot = 0;
      this.piqueStaked.clear();
      for (const [index, player] of seats.entries()) {
        const { payout, rake } = awards[index];
        player.chips += payout;
        this.recordEvent({
          event: split ? 'pique_split_apuesta4' : 'pique_won_apuesta4',
          winner: player.id,
          piquePot: totalPique,
          payout,
          rake,
          winners: seats.map(seat => seat.id),
          time: Date.now(),
          rng_state: this.getRngState(),
        });
      }
      const names = seats.map(seat => seat.nickname).join(' y ');
      this.state.lastAction = split ? `¡Pique dividido entre ${names}!` : `¡${names} gana el Pique!`;
      return true;
    } finally {
      users.forEach(userId => this.apuesta4CreditsInFlight.delete(userId));
    }
  }

  /** Recoge las cartas del jugador y las devuelve al naipe. Si shuffle=true, las baraja antes. */
  public collectPlayerCards(playerId: string, shuffle: boolean) {
    const player = this.state.players.get(playerId);
    if (!player || !player.cards) return;

    const cards = player.cards.split(',').filter(Boolean);
    if (shuffle) {
      for (let i = cards.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [cards[i], cards[j]] = [cards[j], cards[i]];
      }
    }
    for (const card of cards) {
      this.deck.push(card);
    }
    this.setPlayerCards(playerId, "");

    this.broadcast("fold-return-cards", {
      playerId,
      cardCount: cards.length
    });
  }

  /**
   * Avance de turno unificado para todas las fases de apuesta (APUESTA_4_CARTAS, GUERRA, CANTICOS).
   * Un jugador "necesita actuar" si:
  /**
   * Retorna el callback de siguiente fase según la fase de apuestas actual.
   */
  /**
   * Retorna el callback de siguiente fase según la fase de apuestas actual.
   * Usa el PhaseRouter como fuente de verdad para las transiciones puras
   * (CANTICOS → DECLARAR_JUEGO, GUERRA → CANTICOS, GUERRA_JUEGO → SHOWDOWN).
   * APUESTA_4_CARTAS conserva su helper específico porque resuelve estado intermedio.
   */
  public getNextPhaseCallback(phase: string): () => void | Promise<void> {
    if (phase === "APUESTA_4_CARTAS") return () => this.resolveAndStartDescarte();
    if (phase === 'GUERRA_LATERAL') return () => this.finishDeclarationLateralRound();
    const nextId = MesaRoom.NEXT_PHASE_TRANSITIONS[phase] ?? "SHOWDOWN";
    return () => { enterPhase(this, nextId); };
  }

  /**
   *  - no se botó, no está restiado, está conectado
   *  - Y no ha actuado aún O su apuesta de ronda es menor que la máxima (ronda reabierta por raise)
   */
  public async advanceTurnBetting(startFromId?: string, nextPhaseCallback?: () => void | Promise<void>) {
    if (this.financialReviewLocked || this.recoveryLocked || this.uncalledRefundInFlight
        || this.closingAwardsInFlight || this.closingRefundInFlight || this.earlyAwardsPublished) return;
    const phase = this.state.phase;
    // Una caída de transporte no es un retiro. El reloj solo arranca si el titular está conectado.
    const keepRoster = phase === 'APUESTA_4_CARTAS' || this.isLateDecisionPhase;
    const competes = (p: Player) => !p.isFolded && !p.isWaiting
      && (phase !== 'GUERRA_JUEGO' || p.declaredJuego === true)
      && (phase !== 'GUERRA_LATERAL' || this.isDeclarationLateralContender(p));
    // Si solo queda 1 jugador activo (no folded), ir directo a showdown o siguiente fase
    const activePlayers = this.getPlayers().filter(p => competes(p) && (p.connected || p.isAllIn || keepRoster));
    if (phase === 'APUESTA_4_CARTAS' && activePlayers.length > 0 && activePlayers.every(p => !p.connected)) {
      this.clearTurnTimer();
      this.state.turnPlayerId = '';
      return;
    }
    const gameId = this.currentGameId;
    const waitForLateral = () => {
      if (phase !== 'GUERRA_LATERAL' || this.getPlayers().filter(p => competes(p) && p.connected).length === 2) return false;
      this.clearTurnTimer();
      this.state.turnPlayerId = '';
      this.state.lateralDecision = '';
      return true;
    };
    if (waitForLateral()) return;
    if (phase === 'GUERRA_LATERAL' && this.declarationLateral?.readyToFinish) return this.finishDeclarationLateralRound();
    const canAdvance = () => !this.roomDisposed && !this.recoveryLocked && !this.financialReviewLocked
      && this.currentGameId === gameId && this.state.phase === phase;
    const canAdvanceAfterRefund = () => {
      if (!canAdvance()) return false;
      if (phase === 'GUERRA_LATERAL' && this.declarationLateral) this.declarationLateral.readyToFinish = true;
      return !waitForLateral();
    };
    const mayCloseWithRoster = () => {
      const contenders = this.getPlayers().filter(competes);
      if (contenders.some(p => p.connected)) return true;
      // La devolución del exceso no cancela una reserva de reconexión. El
      // turno vacío se reevalúa al volver un titular.
      if (contenders.length > 0) return false;
      if (this.state.pot === 0 && this.state.piquePot === 0) return true;
      this.lockForFinancialReview('Mesa bloqueada: el pozo quedó sin participantes.');
      void AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
      return false;
    };
    if (activePlayers.length <= 1) {
      // Devolver apuesta no igualada antes de avanzar
      this.clearTurnTimer();
      this.state.turnPlayerId = "";
      const refund = this.refundUncalledBet();
      if (typeof refund !== 'number' && await refund === null) return;
      if (!canAdvanceAfterRefund() || !mayCloseWithRoster()) return;

      // En APUESTA_4_CARTAS, resolver pique diferido antes de avanzar
      const wasApuesta4 = this.state.phase === 'APUESTA_4_CARTAS';
      if (wasApuesta4) {
        this.resolvePiqueAfterApuesta4();
        if (this.pendingPiqueWinnerIds.length > 0) {
          return;
        }
      }

      if (this.state.pot === 0 && activePlayers.length === 0 && this.state.piquePot === 0) {
        this.endHandEarlyAfterFoldOut();
        return;
      }
      // 1 jugador restante: usar nextPhaseCallback si existe (respeta pique diferido en APUESTA_4_CARTAS),
      // o ir a showdown para revelacion obligatoria
      if (nextPhaseCallback) return nextPhaseCallback();
      return this.startPhase6Showdown();
    }

    let startSeatIdx = this.seatOrder.indexOf(startFromId || this.state.turnPlayerId);
    // Guard: si el ID no se encuentra en seatOrder, intentar con activeManoId
    if (startSeatIdx === -1) {
      if (startFromId) {
        startSeatIdx = this.seatOrder.indexOf(this.state.activeManoId);
      }
      if (startSeatIdx === -1) {
        if (nextPhaseCallback) nextPhaseCallback();
        else this.startPhase6Showdown();
        return;
      }
    }
    const total = this.seatOrder.length;
    const loopStart = startFromId ? 0 : 1;

    for (let i = loopStart; i <= total; i++) {
      const idx = (startSeatIdx + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      if (p && (p.connected || keepRoster) && competes(p) && !p.isAllIn && !p.passedWithJuego && !p.declinedGuerraJuegoBet &&
          !(this.state.phase === 'APUESTA_4_CARTAS' && p.declinedApuesta4Bet) &&
          (!p.hasActed || p.roundBet < this.state.currentMaxBet)) {
        this.state.turnPlayerId = id;
        if (phase === 'GUERRA_LATERAL') this.state.lateralDecision = crypto.randomUUID();
        this.startTurnTimer();
        return;
      }
    }
    // Nadie más necesita actuar — verificar apuesta no igualada

    this.clearTurnTimer();
    this.state.turnPlayerId = "";
    if (phase === 'GUERRA_LATERAL') this.state.lateralDecision = '';
    const refund = this.refundUncalledBet();
    if (typeof refund !== 'number' && await refund === null) return;
    if (!canAdvanceAfterRefund() || !mayCloseWithRoster()) return;
    {
      const remainingAfterRefund = Array.from(this.state.players.values() as IterableIterator<Player>)
        .filter(p => competes(p) && (p.connected || p.isAllIn));
      if (remainingAfterRefund.length === 0) {
        this.clearTurnTimer();
        this.endHandEarlyAfterFoldOut();
        return;
      }
    }
    this.clearTurnTimer();
    if (nextPhaseCallback) return nextPhaseCallback();
    return this.startPhase6Showdown();
  }

  public advanceTurnPhaseDescarte(startFromId?: string) {
    if (this.financialReviewLocked || this.recoveryLocked) return;
    const contenders = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting);
    if (contenders.length === 0) {
      if (this.state.pot > 0 || this.state.piquePot > 0) lockInterruptedDeal(this);
      else this.cleanupRound();
      return;
    }
    if (!this.hasUniqueSeats(contenders)) return lockInterruptedDeal(this);
    // Si nadie que disputa la mano está conectado, esperar incluso si ya
    // terminaron de descartar. Un asiento en espera no sustituye al titular.
    if (contenders.every(p => !p.connected)) {
      const seat = startFromId && contenders.find(p => p.id === startFromId);
      this.state.turnPlayerId = (seat || contenders.find(p => !p.hasActed) || contenders[0]).id;
      this.clearTurnTimer();
      void this.persistRecoveryCheckpoint();
      return;
    }
    let startSeatIdx = this.seatOrder.indexOf(startFromId || this.state.turnPlayerId);
    if (startSeatIdx === -1) {
      if (startFromId) {
        startSeatIdx = this.seatOrder.indexOf(this.state.activeManoId);
      }
      if (startSeatIdx === -1) {
        this.clearTurnTimer();
        return this.startPhaseReemplazoDescarte();
      }
    }
    const total = this.seatOrder.length;
    const loopStart = startFromId ? 0 : 1;

    for (let i = loopStart; i <= total; i++) {
      const idx = (startSeatIdx + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      if (p && !p.isFolded && !p.isWaiting && !p.hasActed) {
        this.state.turnPlayerId = id;
        if (p.connected) this.startTurnTimer();
        else {
          this.clearTurnTimer();
          // También sin reloj se guarda el descarte completo y el siguiente titular.
          void this.persistRecoveryCheckpoint();
        }
        return;
      }
    }
    this.clearTurnTimer();
    this.startPhaseReemplazoDescarte();
  }

  /**
   * Repartir reemplazos: todas las cartas de un jugador antes de pasar al siguiente (reparto por bloque),
   * en orden desde activeManoId, tomando del fondo del mazo.
   */
  public startPhaseReemplazoDescarte() {
    reemplazoDescartePhase.enter(this);
  }

  /**
   * NUEVA Fase: REVELAR_CARTA
   * Revela la última carta del mazo boca arriba. Queda visible el resto de la partida.
   */
  public startPhaseRevealBottomCard() {
    revealBottomCardPhase.enter(this);
  }

  /**
   * Fase 4: Cánticos
   * Ronda de declaraciones y apuestas finales antes del Showdown.
   * Cuando todos pasan (check), se activa DECLARAR_JUEGO para que
   * cada jugador declare si lleva juego o no.
   */
  public startPhase4Canticos() {
    canticosPhase.enter(this);
  }

  /**
   * Fase de Declaración de Juego.
   * Después de que todos pasan en CANTICOS, cada jugador declara:
   * - "Tengo Juego" → sigue compitiendo (puede seguir apostando)
   * - "No Tengo Juego" → se foldea
   * Luego los que tienen juego pueden apostar entre sí hasta que
   * decidan parar, momento en el que se van al showdown.
   */
  public startPhaseDeclararJuego() {
    declararJuegoPhase.enter(this);
  }

  /**
   * Avanza el turno en la fase DECLARAR_JUEGO.
   * Busca el siguiente jugador activo que aún no ha declarado.
   * When all have declared: if 2+ have juego → GUERRA_JUEGO;
   * if 1 has juego → that player wins (standard showdown);
   * if 0 have juego → points-based resolution (all non-folded players compete).
   */
  public advanceTurnDeclarar(startFromId?: string) {
    if (this.financialReviewLocked || this.recoveryLocked) return;
    const preserveLateralRoster = this.needsLateralDeclarationRoster();
    const activePlayers = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting);

    if (activePlayers.length <= 1) {
      this.clearTurnTimer();
      this.startPhase6Showdown();
      return;
    }

    let startSeatIdx = this.seatOrder.indexOf(startFromId || this.state.turnPlayerId);
    if (startSeatIdx === -1) {
      startSeatIdx = this.seatOrder.indexOf(this.state.activeManoId);
      if (startSeatIdx === -1) {
        this.clearTurnTimer();
        this.startPhase6Showdown();
        return;
      }
    }
    const total = this.seatOrder.length;
    const loopStart = startFromId ? 0 : 1;

    for (let i = loopStart; i <= total; i++) {
      const idx = (startSeatIdx + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      if (p && !p.isFolded && !p.hasActed && !p.isWaiting) {
        this.state.turnPlayerId = id;
        this.startTurnTimer();
        return;
      }
    }

    this.clearTurnTimer();
    if (preserveLateralRoster && activePlayers.some(p => !p.connected)) {
      this.state.turnPlayerId = '';
      return;
    }

    // All players have declared — evaluate outcomes
    const withJuego = activePlayers.filter(p => p.declaredJuego === true);
    const withoutJuego = activePlayers.filter(p => p.declaredJuego === false);
    this.forcedShowdownRevealWinnerId = "";

    if (withJuego.length >= 2) {
      // 2+ players with juego → fold the "no tengo juego" players, then betting round
      for (const p of withoutJuego) {
        p.isFolded = true;
        if (p.id === this.state.activeManoId) this.transferMano();
      }
      this.startPhaseGuerraJuego();
    } else if (withJuego.length === 1) {
      const winner = withJuego[0];
      if (this.getPlayers().some(p => p.totalMainBet > winner.totalMainBet)) {
        if (!this.startDeclarationLateral(winner)) this.lockDeclarationLateral();
        return;
      }
      // 1 player with juego → fold the rest (standard showdown win)
      for (const p of withoutJuego) {
        p.isFolded = true;
        if (p.id === this.state.activeManoId) this.transferMano();
      }
      this.forcedShowdownRevealWinnerId = winner.id;
      this.startPhase6Showdown();
    } else {
      // Nobody has juego → points-based resolution among all active players
      console.log(`[MesaRoom] Nadie tiene juego — resolución por puntos`);
      this.startPhase6Showdown();
    }
  }

  /**
   * Ronda de apuestas entre jugadores que declararon tener juego.
   * Cuando termina → Showdown directo.
   */
  public startPhaseGuerraJuego() {
    guerraJuegoPhase.enter(this);
  }

  public isDeclarationLateralContender(player: Player): boolean {
    return this.declarationLateral?.lateralUserIds.includes(player.supabaseUserId) === true;
  }

  public needsLateralDeclarationRoster(): boolean {
    const participants = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting);
    return participants.some(p => p.isAllIn && p.chips === 0 && p.totalMainBet > 0
      && participants.filter(other => other.totalMainBet > p.totalMainBet).length >= 2
      && evaluateHand(p.cards).type !== 'NINGUNA');
  }

  /** Un cambio verificado de transporte no altera el asiento financiero. */
  public resolveDeclarationLateralPlayer(previous: ReturnType<typeof betSnapshot>): Player | undefined {
    const lateral = this.declarationLateral;
    const userId = previous.supabaseUserId;
    if (!lateral || !userId || (lateral.principalUserId !== userId && !lateral.lateralUserIds.includes(userId))) return;
    return this.resolveBetParticipant(previous);
  }

  private resolveBetParticipant(previous: ReturnType<typeof betSnapshot>, folded = false): Player | undefined {
    const userId = previous.supabaseUserId;
    const matches = this.getPlayers().filter(p => p.supabaseUserId === userId && !p.isWaiting && p.isFolded === folded);
    if (matches.length !== 1) return;
    const [current] = matches;
    if (current.roundBet !== previous.roundBet || current.totalMainBet !== previous.totalMainBet
        || current.chips !== previous.chips || current.cards !== previous.cards
        || current.isAllIn !== previous.isAllIn || current.declaredJuego !== previous.declaredJuego
        || current.hasActed !== previous.hasActed || current.declinedGuerraJuegoBet !== previous.declinedGuerraJuegoBet) return;
    return current;
  }

  private lockDeclarationLateral(): void {
    if (this.financialReviewLocked) return;
    this.lockForFinancialReview('Mesa bloqueada: el principal y el lateral requieren conciliación.');
    void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
  }

  private startDeclarationLateral(winner: Player): boolean {
    if (!winner.isAllIn || winner.chips !== 0 || !winner.supabaseUserId || winner.totalMainBet <= 0
        || !this.currentGameId || this.state.piquePot !== 0) return false;
    const roster = this.getPlayers();
    const active = roster.filter(p => !p.isFolded && !p.isWaiting);
    if (active.some(p => !p.connected || !p.hasActed || !p.supabaseUserId)
        || new Set(active.map(p => p.supabaseUserId)).size !== active.length) return false;
    const pots = calculateSidePotsPure(roster.filter(p => p.totalMainBet > 0).map(p => ({
      id: p.id, totalMainBet: p.totalMainBet, eligible: !p.isWaiting && !p.isFolded,
    })));
    const [principal, lateral] = pots;
    // Sólo se automatiza el caso acordado: dos niveles y dos rivales en el lateral.
    if (pots.length !== 2 || !principal.eligiblePlayerIds.includes(winner.id)
        || lateral.eligiblePlayerIds.includes(winner.id) || lateral.eligiblePlayerIds.length !== 2) return false;
    const lateralPlayers = lateral.eligiblePlayerIds.map(id => roster.find(p => p.id === id)!);
    if (lateralPlayers.some(p => p.declaredJuego !== false)) return false;

    // El pique ya integrado pertenece al principal sólo si su traza explica el importe.
    const integrations = this.currentTimeline.filter(event => event.event === 'pique_added_to_main_pot');
    const integratedPique: unknown = integrations[0]?.piquePot ?? 0;
    if (integrations.length > 1 || typeof integratedPique !== 'number' || !Number.isSafeInteger(integratedPique)
        || integratedPique < 0 || principal.amount + integratedPique > MAX_LEDGER_ENTRY_CENTS || lateral.amount > MAX_LEDGER_ENTRY_CENTS
        || principal.amount + lateral.amount + integratedPique !== this.state.pot) return false;
    const manoIdx = this.seatOrder.indexOf(this.state.activeManoId);
    const manoOrder = manoIdx >= 0 ? [...this.seatOrder.slice(manoIdx), ...this.seatOrder.slice(0, manoIdx)] : this.seatOrder;
    const lateralMano = manoOrder.find(id => lateral.eligiblePlayerIds.includes(id));
    if (!lateralMano || !this.hasUniqueSeats(active)) return false;

    this.declarationLateral = {
      gameId: this.currentGameId,
      principalUserId: winner.supabaseUserId,
      lateralUserIds: lateralPlayers.map(p => p.supabaseUserId),
      integratedPique,
      principalAmount: principal.amount + integratedPique,
      principalStake: winner.totalMainBet,
    };
    this.state.phase = 'GUERRA_LATERAL';
    this.state.reservedMainPot = this.declarationLateral.principalAmount;
    this.state.activeManoId = lateralMano;
    this.state.lastAction = 'Principal definido. Se disputa el pozo lateral.';
    this.recordEvent({ event: 'declaration_lateral_opened', principal: this.declarationLateral.principalAmount,
      lateral: lateral.amount, time: Date.now(), rng_state: this.getRngState() });
    void this.openDeclarationLateralRound(this.declarationLateral);
    return true;
  }

  private openDeclarationLateralRound(lateral: NonNullable<MesaRoom['declarationLateral']>): Promise<void> {
    lateral.readyToFinish = false;
    this.state.currentMaxBet = 0;
    this.state.highestBetPlayerId = '';
    for (const p of this.getPlayers()) {
      p.roundBet = 0;
      p.hasActed = false;
      p.declinedGuerraJuegoBet = false;
    }
    return this.advanceTurnBetting(this.state.activeManoId, this.getNextPhaseCallback('GUERRA_LATERAL'));
  }

  private async finishDeclarationLateralRound(): Promise<void> {
    const lateral = this.declarationLateral;
    if (!lateral || lateral.settlement || this.financialReviewLocked || this.recoveryLocked
        || this.state.phase !== 'GUERRA_LATERAL' || lateral.gameId !== this.currentGameId) return;
    const roster = this.getPlayers();
    const contenders = roster.filter(p => !p.isFolded && !p.isWaiting && this.isDeclarationLateralContender(p));
    const principal = roster.find(p => p.supabaseUserId === lateral.principalUserId);
    if (!principal || principal.isFolded || principal.isWaiting || principal.declaredJuego !== true
        || contenders.length !== 2 || !contenders.every(p => p.connected)
        || this.state.reservedMainPot !== lateral.principalAmount
        || !contenders.some(p => p.id === this.state.activeManoId)) {
      this.lockDeclarationLateral();
      return;
    }
    if (this.state.currentMaxBet > 0
        && contenders.every(p => !p.declinedGuerraJuegoBet && !p.isAllIn && p.chips > 0)) {
      await this.openDeclarationLateralRound(lateral);
      return;
    }
    const sideAmount = this.state.pot - lateral.principalAmount;
    const accounted = roster.reduce((sum, p) => sum + p.totalMainBet, lateral.integratedPique);
    const winners = resolveHandWinners(contenders, this.state.activeManoId)
      .sort((a, b) => this.seatOrder.indexOf(a) - this.seatOrder.indexOf(b));
    if (accounted !== this.state.pot || sideAmount <= 0 || winners.length === 0
        || principal.totalMainBet !== lateral.principalStake
        || this.state.piquePot !== 0 || contenders[0].totalMainBet !== contenders[1].totalMainBet) {
      this.lockDeclarationLateral();
      return;
    }
    // El aporte de un retirado intermedio no limita lo que los dos
    // contendientes pudieron igualar después de reservar el principal.
    const levels = [lateral.principalStake, contenders[0].totalMainBet];
    const plan = [
      { name: 'principal', amount: lateral.principalAmount, ids: [principal.id] },
      { name: 'lateral', amount: sideAmount, ids: winners },
    ].flatMap(({ name, amount, ids }, index) => {
      const staked = winnerStakeAtLevel(levels, index, ids.length)
        + (index === 0 ? ids.reduce((sum, id) => sum + (this.piqueStaked.get(id) ?? 0), 0) : 0);
      return (planPotAwards(amount, ids, this.seatOrder, staked) ?? []).map(share => {
        const player = this.state.players.get(share.winnerId)!;
        return {
          winnerId: player.id, userId: player.supabaseUserId, potAmount: amount,
          payout: share.payout, rake: share.rake,
          operationId: `h2-${lateral.gameId}-${name}-${player.supabaseUserId}`,
        };
      });
    });
    if (plan.reduce((sum, row) => sum + row.payout + row.rake, 0) !== this.state.pot
        || plan.some(row => !row.userId || row.payout <= 0 || row.payout + row.rake > MAX_LEDGER_ENTRY_CENTS)) {
      this.lockDeclarationLateral();
      return;
    }
    lateral.settlement = plan;
    const players = [principal, ...contenders].map(betSnapshot);
    const { pot, reservedMainPot } = this.state;
    const mano = this.state.players.get(this.state.activeManoId)!.supabaseUserId;
    const sameHand = () => this.currentGameId === lateral.gameId && !this.roomDisposed;
    const resolveSeats = () => {
      if (this.declarationLateral !== lateral || this.state.phase !== 'GUERRA_LATERAL'
          || this.state.pot !== pot || this.state.reservedMainPot !== reservedMainPot || this.state.piquePot !== 0
          || this.state.players.get(this.state.activeManoId)?.supabaseUserId !== mano) return;
      const seats = players.map(p => this.resolveDeclarationLateralPlayer(p));
      if (seats.every((p): p is Player => !!p)) return seats;
    };
    plan.forEach(row => this.apuesta4CreditsInFlight.add(row.userId));
    try {
      // Una sustitución de sala no debe bloquear ni pagar en la partida nueva.
      const saved = await this.persistRecoveryCheckpoint();
      if (!sameHand()) return;
      if (!saved || this.financialReviewLocked || this.recoveryLocked || !resolveSeats()) {
        this.lockDeclarationLateral();
        return;
      }
      const paid = await this.confirmInterimAwards(plan, row =>
        resolveSeats()?.find(player => player.supabaseUserId === row.userId));
      if (!sameHand()) return;
      const seatsForPublication = () => !this.financialReviewLocked && !this.recoveryLocked && resolveSeats();
      let currentPlayers = seatsForPublication();
      if (paid && currentPlayers && this.verifiedRecovery) {
        if (!await this.finishPublishedHand(this.adminHandId) || !sameHand()) return;
        // Una reconexión durante el cierre puede haber cambiado el objeto Player.
        currentPlayers = seatsForPublication();
      }
      if (!paid || !currentPlayers) {
        if (paid) this.recordUnconfirmedAwards(plan.map(row => row.operationId), null, []);
        this.lockDeclarationLateral();
        return;
      }
      const currentByUser = new Map(currentPlayers.map(p => [p.supabaseUserId, p]));
      const overallWinner = currentByUser.get(players.find(p => p.id === winners[0])!.supabaseUserId)!;
      const awards = plan.map(({ userId, potAmount, payout, rake }) => ({
        winnerId: currentByUser.get(userId)!.id, potIndex: Number(userId !== lateral.principalUserId), potAmount, payout, rake,
      }));
      lateral.settled = true;
      for (const row of plan) currentByUser.get(row.userId)!.chips += row.payout;
      for (const p of currentPlayers) p.revealedCards = p.cards;
      this.state.lateralAwards.push(...awards.map(award => Object.assign(new LateralAward(), award)));
      this.state.phase = 'SHOWDOWN';
      this.state.lastAction = winners.length > 1 ? 'Pozo lateral dividido.' : `${overallWinner.nickname} gana el lateral.`;
      const data = {
        overallWinnerId: overallWinner.id,
        potWinners: awards,
        totalPayout: plan.reduce((sum, row) => sum + row.payout, 0), totalRake: plan.reduce((sum, row) => sum + row.rake, 0),
        activePlayers: currentPlayers, persisted: true,
      };
      this.pendingShowdownData = data;
      this.persistShowdownResults(data.overallWinnerId, data.potWinners, data.totalPayout, data.totalRake, currentPlayers);
      this.startShowdownAutoTimer();
    } finally {
      for (const row of plan) this.apuesta4CreditsInFlight.delete(row.userId);
    }
  }

  /**
   * Fase 5: Guerra Principal
   * Ronda de apuestas del pozo. Inicia en La Mano activa (activeManoId).
   */
  public startPhase5Guerra() {
    guerraPhase.enter(this);
  }

  /**
   * Fase 6: Showdown
   * Muestra las cartas por 20 segundos, luego premia al ganador.
   * Soporta side pots básicos cuando hay jugadores restiados (all-in).
   */
  public startPhase6Showdown() {
    return showdownPhase.enter(this);
  }

  private tracedPiqueInMainPot(): number | null {
    const events = this.currentTimeline.filter(event => event.event === 'pique_added_to_main_pot');
    if (events.length === 0) return 0;
    const amount: unknown = events[0].piquePot;
    return events.length === 1 && typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 ? amount : null;
  }

  /** Una diferencia en el bruto no prueba que sea pique ni quién la aportó. */
  public ensureMainPotReconciled(): boolean {
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed || this.closingRefundInFlight) return false;
    const contributions = this.getPlayers().map(player => player.totalMainBet);
    const tracedPique = this.tracedPiqueInMainPot();
    if (tracedPique !== null && contributions.every(amount => Number.isSafeInteger(amount) && amount >= 0)
        && contributions.reduce((total, amount) => total + amount, tracedPique) === this.state.pot) return true;
    this.lockForFinancialReview('Mesa bloqueada: el pozo principal no coincide con los aportes registrados.');
    void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
    return false;
  }

  /**
   * Calcula side pots basados en las contribuciones totales de cada jugador.
   * Ordena por totalMainBet ascendente y crea pots proporcionales.
   */
  public calculateSidePots(activePlayers: Player[]): { amount: number; eligiblePlayerIds: string[] }[] {
    // Los folds siguen financiando el pozo, pero ya no pueden ganarlo.
    const contributors = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter((player) => player.totalMainBet > 0)
      .map((player) => ({
        id: player.id,
        totalMainBet: player.totalMainBet,
        eligible: activePlayers.some((activePlayer) => activePlayer.id === player.id),
      }));
    const sidePots = calculateSidePotsPure(contributors);
    const allocatedPot = sidePots.reduce((sum, sidePot) => sum + sidePot.amount, 0);
    const unallocatedPot = this.state.pot - allocatedPot;

    if (unallocatedPot > 0 && unallocatedPot === this.tracedPiqueInMainPot()) {
      const principal = sidePots[0];
      if (principal) principal.amount += unallocatedPot;
      else sidePots.push({
        amount: unallocatedPot,
        eligiblePlayerIds: activePlayers.map(player => player.id),
      });
    }

    return sidePots;
  }

  public ensureShowdownPotsHaveEligiblePlayers(pots: readonly { eligiblePlayerIds: readonly string[] }[]): boolean {
    if (pots.every(pot => pot.eligiblePlayerIds.length > 0)) return true;
    this.lockForFinancialReview('Mesa bloqueada: hay un nivel del pozo sin jugadores elegibles.');
    void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
    return false;
  }

  public ensurePiqueResolvedForClose(): boolean {
    if (this.state.piquePot === 0) return true;
    if (!this.financialReviewLocked) {
      this.lockForFinancialReview('Mesa bloqueada: no se puede cerrar con el pique pendiente de resolver.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
    }
    return false;
  }

  /** Niveles de aporte al principal; el índice coincide con el de `calculateSidePots`. */
  public mainPotLevels(): number[] {
    return contributionLevels(this.getPlayers().map(player => player.totalMainBet));
  }

  public lockForUnpayablePot(): void {
    if (this.financialReviewLocked) return;
    this.lockForFinancialReview('Mesa bloqueada: no se puede liquidar un pozo con los importes o asientos disponibles.');
    void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
  }

  private planSingleWinnerMainAward(winner: Player, additionalPique = 0) {
    const pots = this.calculateSidePots([winner]);
    if (!this.ensureShowdownPotsHaveEligiblePlayers(pots)) return null;
    const amounts = pots.map(pot => pot.amount);
    if (additionalPique > 0) amounts[0] = (amounts[0] ?? 0) + additionalPique;
    const levels = this.mainPotLevels();
    let payout = 0;
    let rake = 0;
    for (const [index, amount] of amounts.entries()) {
      // piqueStaked solo sigue vivo si el pique se integró al principal (se limpia al pagarse aparte).
      const staked = winnerStakeAtLevel(levels, index, 1)
        + (index === 0 ? (this.piqueStaked.get(winner.id) ?? 0) : 0);
      const award = planPotAwards(amount, [winner.id], undefined, staked)?.[0];
      if (!award) {
        this.lockForUnpayablePot();
        return null;
      }
      payout += award.payout;
      rake += award.rake;
    }
    if (payout + rake > MAX_LEDGER_ENTRY_CENTS) {
      this.lockForUnpayablePot();
      return null;
    }
    return { payout, rake };
  }

  /** Confirma cada premio por separado y publica solo tras el último acuse. */
  public async settleMainShowdown(data: NonNullable<MesaRoom['pendingShowdownData']>, result: string) {
    if (this.pendingShowdownData || this.closingAwardsInFlight) return;
    const aggregate = new Map<Player, { payout: number; rake: number }>();
    for (const { winnerId, payout, rake } of data.potWinners) {
      const player = this.state.players.get(winnerId);
      if (!player) return this.lockForUnpayablePot();
      const total = aggregate.get(player) ?? { payout: 0, rake: 0 };
      total.payout += payout;
      total.rake += rake;
      aggregate.set(player, total);
    }
    this.pendingShowdownData = data;
    this.state.lastAction = 'Confirmando los premios…';
    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    const plan = [...aggregate].map(([player, amounts]) => ({
      player, ...amounts, operationId: `showdown-${this.currentGameId}-${player.id}`,
    }));
    await this.runClosingAwards(plan, confirmed => {
      for (const { player, payout } of confirmed) player.chips += payout;
      data.activePlayers.forEach(player => { player.revealedCards = player.cards; });
      this.state.lastAction = result;
      this.persistShowdownResults(data.overallWinnerId, data.potWinners, data.totalPayout, data.totalRake, data.activePlayers);
      this.startShowdownAutoTimer();
    }, true);
  }

  /** Publica replay y estadísticas de premios ya acreditados. */
  public persistShowdownResults(
    overallWinnerId: string,
    potWinners: { winnerId: string; potAmount: number; payout: number; rake: number }[],
    totalPayout: number,
    totalRake: number,
    activePlayers: Player[],
  ) {
    if (!this.ensurePiqueResolvedForClose()) return;
    const winner = this.state.players.get(overallWinnerId);
    if (!winner) return;

    const totalPot = this.state.pot;

    this.recordEvent({ event: 'end', winner: overallWinnerId, pot: totalPot, payout: totalPayout, rake: totalRake, sidePots: potWinners, time: Date.now(), rng_state: this.getRngState() });

    const playersSnapshot = this.getPlayers().map(p => ({
      userId: p.supabaseUserId || p.id,
      sessionId: p.id,
      nickname: p.nickname,
      cards: p.cards,
      chips: p.chips
    }));

    // Persist aggregate payout per unique winner
    const winnerPayouts = new Map<string, { payout: number; rake: number }>();
    for (const pw of potWinners) {
      const existing = winnerPayouts.get(pw.winnerId) || { payout: 0, rake: 0 };
      existing.payout += pw.payout;
      existing.rake += pw.rake;
      winnerPayouts.set(pw.winnerId, existing);
    }
    // Build enriched pot_breakdown and final_hands for the replay record
    const potBreakdown = {
      totalPot,
      mainPot: this.state.pot,
      piquePot: this.state.piquePot,
      payout: totalPayout,
      rake: totalRake,
      sidePots: potWinners
    };
    const finalHands: Record<string, any> = {};
    const lastKnownCardsByPlayerId = this.snapshotBuilder.lastKnownCards;
    this.getPlayers().forEach(p => {
      const cardsCsv = (p.cards && p.cards.length > 0)
        ? p.cards
        : (lastKnownCardsByPlayerId.get(p.id) ?? '');
      if (cardsCsv) {
        const hand = evaluateHand(cardsCsv);
        finalHands[p.supabaseUserId || p.id] = {
          cards: cardsCsv,
          handType: hand.type,
          handPoints: hand.points,
          nickname: p.nickname,
          isFolded: p.isFolded,
        };
      }
    });

    // Save replay
    const adminTimeline = [...this.currentTimeline];
    const playerTimeline = this.currentTimeline.map(({ rng_state, ...event }) => event);
    const replayFrames = this.snapshotBuilder.build();
    SupabaseService.saveReplay(this.currentGameId, this.state.lastSeed, playerTimeline, playersSnapshot, adminTimeline, potBreakdown, finalHands, this.roomId, this.metadata?.tableName || 'Mesa VIP', replayFrames).catch(console.error);

    // Update stats for all participating players
    this.getPlayers().forEach(p => {
      const wp = winnerPayouts.get(p.id);
      const isWinner = wp !== undefined;
      const playerPayout = wp ? wp.payout : -p.totalMainBet;
      const playerRake = wp?.rake ?? 0;

      let specialPlay: string | null = null;
      if (p.cards) {
        const pHand = evaluateHand(p.cards);
        const typeLower = pHand.type.toLowerCase();
        if (['primera', 'chivo', 'segunda'].includes(typeLower)) {
          specialPlay = typeLower;
        }
      }

      if (p.supabaseUserId) {
        SupabaseService.updatePlayerStats(p.supabaseUserId, isWinner, playerPayout, playerRake, specialPlay).catch(console.error);
      }
    });

    // Mark as persisted so dismiss-showdown doesn't re-persist
    if (this.pendingShowdownData) {
      this.pendingShowdownData.persisted = true;
    }
  }

  /**
   * Handles visual cleanup after dismiss-showdown. Transitions to LOBBY.
   * Financial settlement already happened in persistShowdownResults.
   */
  public finalizeShowdown(
    overallWinnerId: string,
    potWinners: { winnerId: string; potAmount: number; payout: number; rake: number }[],
    totalPayout: number,
    totalRake: number,
    activePlayers: Player[]
  ) {

    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    this.cleanupRound();
  }

  public get handAwardsPublished(): boolean {
    return this.pendingShowdownData?.persisted === true || this.earlyAwardsPublished
      || (this.apuesta4CleanupPending && this.state.pot === 0 && this.state.piquePot === 0);
  }

/**
   * Limpieza centralizada de fin de ronda (M2).
   * Se llama desde TODOS los caminos de finalización: showdown, early fold, refund, etc.
   * Resetea pots, cartas, flags, rota La Mano y promueve espectadores.
   */
  public cleanupRound() {
    if (this.closingAwardsInFlight || this.closingRefundInFlight || this.financialReviewLocked || this.recoveryLocked) return;
    if (this.declarationLateral && !this.declarationLateral.settled) {
      this.lockDeclarationLateral();
      return;
    }
    if (this.verifiedRecovery) {
      void this.finishPublishedHand(this.adminHandId).then(closed => {
        if (closed && !this.roomDisposed) this.cleanupRound();
      });
      return;
    }
    this.declarationLateral = null;
    this.state.reservedMainPot = 0;
    this.state.lateralDecision = '';
    this.state.lateralAwards.clear();
    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    this.apuesta4CleanupPending = false;
    this.earlyAwardsPublished = false;
    this.pendingShowdownData = null;
    this.pendingPiqueWinnerId = "";
    this.pendingPiqueWinnerIds = [];
    this.pendingPiqueContestantIds = [];
    this.pendingPiqueContinuation = "DESCARTE";
    this.pendingPiqueReopenCallers = [];
    this.forcedShowdownRevealWinnerId = "";
    this.apuesta4OriginalManoId = "";
    this.piqueStaked.clear();

    Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => {
      p.isReady = false;
      p.revealedCards = "";
      p.totalMainBet = 0;
      p.roundBet = 0;
    });

    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.bottomCard = "";
    this.state.activeManoId = "";
    this.state.showdownTimer = 0;

    this.promoteWaitingPlayers();
    this.state.phase = "LOBBY";
    this.notifyInsufficientBalance();

    // Rotar La Mano solo si no rotó ya durante esta partida
    if (!this.dealerRotatedThisGame) {
      const dealerSeatIdx = this.seatOrder.indexOf(this.state.dealerId);
      if (dealerSeatIdx !== -1 && this.seatOrder.length > 1) {
        const nextSeatIdx = (dealerSeatIdx + 1) % this.seatOrder.length;
        this.state.dealerId = this.seatOrder[nextSeatIdx];
      }
    }
    this.assignTurnOrders();
  }

  /**
    * Entrega el pot completo a un único ganador (usado en SHOWDOWN_WAIT cuando solo queda 1 jugador).
    * Delegación simple a finalizeShowdown con un solo pot.
    */
  public awardPot(winnerId: string) {
    if (this.closingAwardsInFlight || this.pendingShowdownData || this.apuesta4CleanupPending) return;
    if (this.declarationLateral) return this.lockDeclarationLateral();
    if (!this.ensureMainPotReconciled() || !this.ensurePiqueResolvedForClose()) return;
    const winner = this.state.players.get(winnerId);
    if (!winner || winner.isFolded || winner.isWaiting) return;
    const totalPot = this.state.pot;
    if (totalPot === 0) {
      this.cleanupRound();
      return;
    }
    if (this.getPlayers().some(p => p !== winner && !p.isWaiting && !p.isFolded)) return this.lockForUnpayablePot();
    const award = this.planSingleWinnerMainAward(winner);
    if (!award) return;

    const { rake, payout } = award;

    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    return this.runClosingAwards([{ player: winner, payout, rake, operationId: `showdown-single-${this.currentGameId}-${winner.id}` }], ([{ player }]) => {
      player.chips += payout;
      this.persistShowdownResults(player.id, [{ winnerId: player.id, potAmount: totalPot, payout, rake }], payout, rake, [player]);
      this.cleanupRound();
    }, true);
  }

  public endRound() {
    console.log(`[MesaRoom] Fin de la ronda (Showdown/Muck finalizado).`);
    this.clock.setTimeout(() => {
      this.restartLobby();
    }, 5000); // 5s to see winners
  }

  public restartLobby() {
    if (this.declarationLateral) return this.lockDeclarationLateral();
    this.promoteWaitingPlayers();
    this.state.players.forEach((p: Player, sessionId: string) => {
      p.isReady = false;
      this.setPlayerCards(sessionId, "");
      p.revealedCards = "";
    });
    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.phase = "LOBBY";
    this.notifyInsufficientBalance();
  }

  public endHandEarly() {
    if (this.declarationLateral) return this.lockDeclarationLateral();
    const winner = Array.from(this.state.players.values() as IterableIterator<Player>).find(p => !p.isFolded && !p.isWaiting && p.connected);
    if (winner) {
      console.log(`[MesaRoom] Ganador sin showdown (Rival retirado/Farol). Ofreciendo mostrar cartas a ${winner.id}...`);
      this.state.lastAction = `¡${winner.nickname} gana!`;
      this.state.phase = "SHOWDOWN_WAIT";
      this.state.turnPlayerId = winner.id;
      this.state.showdownTimer = 0;
    } else {
      console.log(`[MesaRoom] Fin de mano prematuro, pero no hay un ganador claro. Se aborta partida.`);
      Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => p.isReady = false);
      this.state.pot = 0;
      this.state.piquePot = 0;
      this.promoteWaitingPlayers();
      this.state.phase = "LOBBY";
      this.notifyInsufficientBalance();
    }
  }

  /**
   * Asigna el número de turno relativo a La Mano a cada jugador activo.
   * La Mano recibe turnOrder = 1, el siguiente jugador a la derecha = 2, y así sucesivamente.
   * Permite que el cliente muestre visualmente el orden de rotación de la mano.
   */
  public assignTurnOrders(): void {
    const manoSeatIdx = this.seatOrder.indexOf(this.state.activeManoId || this.state.dealerId);
    if (manoSeatIdx === -1) return;

    this.state.players.forEach((player: Player) => {
      const playerSeatIdx = this.seatOrder.indexOf(player.id);
      if (playerSeatIdx === -1) {
        player.turnOrder = 0;
        return;
      }
      player.turnOrder = ((playerSeatIdx - manoSeatIdx + this.seatOrder.length) % this.seatOrder.length) + 1;
    });
  }

  /**
   * Transfiere la Mano activa al siguiente jugador activo en seatOrder.
   * Se llama cuando el activeManoId se retira en cualquier fase de apuesta.
   */
  /**
   * Rota dealerId inmediatamente si el jugador es la Mano actual y aún no rotó en esta partida.
   * Usado para "Mano Definitiva" (pasa/se bota) y "Mano Ganadora" (gana pique mostrando).
   */
  public attemptManoRotation(playerId: string, reason: string): void {
    if (playerId === this.state.dealerId && !this.dealerRotatedThisGame) {
      console.log(`[MesaRoom] Rotación de Mano (${reason}). Pasa al siguiente.`);
      this.dealerRotatedThisGame = true;
      const dealerSeatIdx = this.seatOrder.indexOf(this.state.dealerId);
      if (dealerSeatIdx !== -1 && this.seatOrder.length > 1) {
        const nextSeatIdx = (dealerSeatIdx + 1) % this.seatOrder.length;
        this.state.dealerId = this.seatOrder[nextSeatIdx];
        this.assignTurnOrders();
      }
    }
  }

  /**
   * Marca a los jugadores desconectados que no pueden igualar la apuesta máxima
   * como All-In implícito, para que el PotManager calcule los Side Pots correctamente.
   * Se llama después de cualquier Raise que suba currentMaxBet.
   */
  public markDisconnectedAsImplicitAllIn() {
    const maxBet = this.state.currentMaxBet;
    for (const [id, player] of this.state.players) {
      const p = player as Player;
      // Solo jugadores desconectados, no foldeados, que ya apostaron algo
      // pero no pueden igualar la nueva apuesta máxima
      if (!p.connected && !p.isFolded && !p.isAllIn && p.roundBet < maxBet && p.roundBet > 0) {
        p.isAllIn = true;
        console.log(`[MesaRoom] ${p.nickname} marcado como All-In implícito por desconexión (roundBet=$${p.roundBet}, maxBet=$${maxBet})`);
      }
    }
  }

  public transferMano(): void {
    const currentSeatIdx = this.seatOrder.indexOf(this.state.activeManoId);
    if (currentSeatIdx === -1) return;
    const total = this.seatOrder.length;
    for (let i = 1; i <= total; i++) {
      const idx = (currentSeatIdx + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      if (p && (p.connected || this.isLateDecisionPhase) && !p.isFolded && !p.isWaiting) {
        this.state.activeManoId = id;
        return;
      }
    }
  }

  /**
   * Plan de devolución del pique por aporte individual verificable.
   * `null` si el total rastreado no concilia con `piquePot` o un aportante ya
   * no se puede identificar: en ese caso no se redistribuye nada.
   */
  private planTrackedPiqueRefund(): { player: Player; userId: string; amount: number }[] | null {
    if (this.state.piquePot <= 0) return [];
    const plan: { player: Player; userId: string; amount: number }[] = [];
    let total = 0;
    for (const [sessionId, amount] of this.piqueContributions) {
      if (!Number.isSafeInteger(amount) || amount <= 0) return null;
      const player = this.state.players.get(sessionId);
      const userId = player?.supabaseUserId?.trim();
      if (!player || !userId) return null;
      total += amount;
      plan.push({ player, userId, amount });
    }
    if (total !== this.state.piquePot) return null;
    return plan.sort((x, y) => this.seatOrder.indexOf(x.player.id) - this.seatOrder.indexOf(y.player.id));
  }

  private planClosingRefund(): ClosingRefund[] | null {
    if (!this.ensureMainPotReconciled()) return null;
    const block = (message: string) => {
      this.lockForFinancialReview(message);
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return null;
    };
    // ensureMainPotReconciled ya rechazó trazas ambiguas o inválidas.
    if (this.tracedPiqueInMainPot()) {
      return block('Mesa bloqueada: el cierre no puede devolver el pique integrado por origen.');
    }
    const pique = this.planTrackedPiqueRefund();
    if (!pique) return block('Mesa bloqueada: el pique a devolver no concilia con sus aportes.');
    const plan: ClosingRefund[] = this.getPlayers().filter(p => p.totalMainBet > 0)
      .map(p => ({ userId: p.supabaseUserId?.trim(), amount: p.totalMainBet, origin: 'main' }));
    plan.push(...pique.map(({ userId, amount }) => ({ userId, amount, origin: 'pique' as const })));
    const references = new Set(plan.map(row => `${row.origin}:${row.userId}`));
    if (references.size !== plan.length || plan.some(row => !row.userId || row.amount > MAX_LEDGER_ENTRY_CENTS)) {
      return block('Mesa bloqueada: hay devoluciones con identidad o importe no verificable.');
    }
    return plan;
  }

  private runClosingRefund(plan: readonly ClosingRefund[], reason: string, publish: () => void) {
    if (plan.length === 0 && !this.recoveryGameSessionReady) return publish();
    this.closingRefundTask = this.confirmClosingRefunds(plan, reason, publish);
    return this.closingRefundTask;
  }

  /** Acuses por operación, no una transacción global. No publica un lote parcial en RAM. */
  private async confirmClosingRefunds(plan: readonly ClosingRefund[], reason: string, publish: () => void) {
    const gameId = this.currentGameId;
    const { phase, pot, piquePot } = this.state;
    const disposing = this.roomDisposed;
    const tableName = this.metadata?.tableName || 'Mesa VIP';
    const rows = plan.map(row => ({ ...row, ref: `refund-${row.origin}-${gameId}-${row.userId}` }));
    const users = new Set(rows.map(row => row.userId));
    const confirmed: string[] = [];
    const recipient = ({ userId, origin, amount }: ClosingRefund) => {
      const matches = this.getPlayers().filter(p => p.supabaseUserId === userId);
      if (matches.length !== 1) return;
      const [player] = matches;
      const current = origin === 'main' ? player.totalMainBet : this.piqueContributions.get(player.id);
      return current === amount ? player : undefined;
    };
    const canContinue = () => this.currentGameId === gameId && this.state.phase === phase && this.state.pot === pot
      && this.state.piquePot === piquePot && this.roomDisposed === disposing && !this.financialReviewLocked && !this.recoveryLocked;
    const stop = async (next: number, withoutReceipt: string | null = null) => {
      if (this.currentGameId !== gameId) return;
      if (!this.financialReviewLocked) this.lockForFinancialReview('Mesa bloqueada: no se pudo conciliar el cierre con devolución.');
      const diagnostic = this.recordUnconfirmedAwards(confirmed, withoutReceipt, rows.slice(next).map(row => row.ref));
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        // Espera acotada: una caída o una base inaccesible no garantiza la alerta.
        await Promise.race([diagnostic, new Promise<void>(resolve => { deadline = setTimeout(resolve, 5_000); })]);
      } finally {
        clearTimeout(deadline);
      }
    };
    this.closingRefundInFlight = true;
    this.ledgerWritesInFlight += 1;
    users.forEach(user => this.apuesta4CreditsInFlight.add(user));
    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    this.juegoValidationTimer?.clear();
    this.juegoValidationTimer = undefined;
    this.state.turnPlayerId = '';
    try {
      for (const [index, row] of rows.entries()) {
        if (!canContinue() || !recipient(row)) return await stop(index);
        let error: string | undefined;
        try {
          const result = await SupabaseService.refundPlayer(row.userId, row.amount, gameId, {
            recoveryWriter: this.recoveryWriter, roomId: this.roomId, tableName, reason: row.origin === 'pique' ? `${reason} (pique)` : reason,
            operationId: row.ref, requireReceipt: true,
          });
          if (result?.success !== true) error = String(result?.error ?? 'sin acuse');
        } catch (cause) {
          error = String(cause);
        }
        if (error !== undefined) {
          void AlertService.refundFailed(row.userId, row.amount, gameId, error, this.roomId).catch(() => undefined);
          return await stop(index + 1, row.ref);
        }
        confirmed.push(row.ref);
      }
      // El último recibo devuelve el dinero, pero el arranque sigue buscando
      // capturas mientras la partida figure en curso, incluso sin apuestas.
      if (this.recoveryGameSessionReady) {
        if (!canContinue() || !rows.every(recipient)) return await stop(rows.length);
        if (!await this.requestGameClosure(gameId)) return await stop(rows.length, `finish-game-${gameId}`);
        if (!canContinue()) return await stop(rows.length);
        await this.markGameClosed(gameId);
      }
      const recipients = rows.map(recipient);
      if (!canContinue() || !recipients.every((player): player is Player => player !== undefined)) return await stop(rows.length);
      recipients.forEach((player, i) => { player.chips += rows[i].amount; });
      this.state.piquePot = 0;
      this.piqueContributions.clear();
      this.piqueStaked.clear();
      publish();
    } finally {
      users.forEach(user => this.apuesta4CreditsInFlight.delete(user));
      this.ledgerWritesInFlight -= 1;
      this.closingRefundInFlight = false;
      this.closingRefundTask = undefined;
    }
  }

  /**
   * Reembolsa todas las apuestas activas (pot + piquePot) a los jugadores
   * que contribuyeron, cuando la mano se cancela por desconexión masiva.
   * Usa totalMainBet como registro de contribución para el pot principal.
   * Devuelve la sala a LOBBY después del reembolso.
   */
  public refundAllActiveBets() {
    if (this.declarationLateral) return this.lockDeclarationLateral();
    if (this.financialReviewLocked || this.recoveryLocked || this.roomDisposed || this.ledgerWritesInFlight > 0
        || this.apuesta4PiqueClosing || this.pendingPiqueSettlement || this.handAwardsPublished) return;
    const plan = this.planClosingRefund();
    if (plan === null) return;
    return this.runClosingRefund(plan, 'Reembolso: mano cancelada (sin jugadores conectados)', () => this.finishMassRefund());
  }

  private finishMassRefund() {
    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.turnPlayerId = "";
    this.state.activeManoId = "";
    this.state.showdownTimer = 0;
    this.pendingPiqueWinnerId = '';
    this.pendingLlevoJuegoPlayerId = '';
    this.phaseBeforePiqueReveal = '';

    Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => {
      p.isReady = false;
      p.hasActed = false;
      p.isFolded = false;
      p.revealedCards = "";
      p.totalMainBet = 0;
      p.roundBet = 0;
    });

    this.promoteWaitingPlayers();
    this.state.phase = "LOBBY";
    this.notifyInsufficientBalance();
  }

  public shuffleDeck() {
    // Delegado a core/DeckManager (refactor Fase 1.1). Comportamiento idéntico.
    shuffleDeckPure(this.deck);
  }

  /**
   * Actualiza las cartas de un jugador de forma segura:
   * 1. Almacena en la propiedad privada del servidor (nunca sincronizada).
   * 2. Actualiza el conteo público de cartas (cardCount) para que los demás dibujen dorsos.
   * 3. Envía las cartas reales SOLO al dueño vía mensaje privado.
   * @param reveal Si true, también establece revealedCards (para SORTEO/SHOWDOWN).
   */
  public setPlayerCards(sessionId: string, cards: string, reveal: boolean = false): void {
    const player = this.state.players.get(sessionId);
    if (!player) return;
    player.cards = cards;
    player.cardCount = cards ? cards.split(',').filter(Boolean).length : 0;
    if (reveal) player.revealedCards = cards;
    this.sendPrivateCards(sessionId);
  }

  /**
   * Envía las cartas reales a un solo cliente mediante mensaje privado de Colyseus.
   * Ningún otro navegador recibe este dato.
   */
  public sendPrivateCards(sessionId: string): void {
    const client = this.clientMap.get(sessionId);
    const player = this.state.players.get(sessionId);
    if (!client || !player || client.sessionId !== sessionId || !connectedPlayer(this, client) || player.isWaiting) return;
    const cards = player.cards ? player.cards.split(',').filter(Boolean) : [];
    try {
      client.send("private-cards", cards);
    } catch {
      // Las cartas ya están asignadas. La sesión recuperada pedirá la misma mano.
      console.warn("[MesaRoom] No se pudo enviar la mano privada.");
    }
  }

  /**
   * Generates a deterministic RNG state hash for the current action.
   * Used in the admin timeline for step-by-step cryptographic auditing.
   */
  public getRngState(): string {
    this.rngCounter++;
    return crypto
      .createHash('sha256')
      .update(`${this.state.lastSeed}:${this.rngCounter}`)
      .digest('hex')
      .substring(0, 16);
  }

  // ── Pique Fijo: helpers de votación ──

  public clearPiqueProposal() {
    this.state.proposedPique = 0;
    this.state.proposedPiqueBy = "";
    this.state.piqueVotesFor = 0;
    this.state.piqueVotesAgainst = 0;
    this.state.piqueVotersTotal = 0;
    this.piqueVoters.clear();
    this.piqueProposerId = "";
  }

  public resolvePiqueVoteIfReady() {
    if (this.state.proposedPique === 0 || this.state.piqueVotersTotal === 0) return;

    const majority = Math.floor(this.state.piqueVotersTotal / 2) + 1;

    if (this.state.piqueVotesFor >= majority) {
      this.state.minPique = this.state.proposedPique;
      this.state.lastAction = `¡Pique Fijo aprobado! Nuevo mínimo: $${(this.state.minPique / 100).toLocaleString()}`;
      console.log(`[MesaRoom] Pique fijo aprobado: $${this.state.minPique / 100}`);
      this.broadcast("pique_approved", { amount: this.state.minPique });
      this.clearPiqueProposal();
      this.checkStartCountdown();
    } else if (this.state.piqueVotesAgainst >= majority) {
      this.state.lastAction = "Propuesta de Pique Fijo rechazada";
      console.log(`[MesaRoom] Pique fijo rechazado`);
      this.broadcast("pique_rejected", {});
      this.clearPiqueProposal();
    }
    // Si no hay mayoría aún, seguir esperando
  }

  // ── Single-session policy: Redis pub/sub ──

  // ── Wrappers para preservar compatibilidad con tests existentes ──
  public setupSessionKickListener() {
    setupSessionKickListener(this);
  }

  public handleSessionKick(userId: string, newDeviceId: string) {
    handleSessionKick(this, userId, newDeviceId);
  }

  override onBeforeShutdown() {
    // Solo el servidor puede iniciar el relevo. Al desconectar, Colyseus
    // rechaza incluso las reservas de 60 s que ya estaban pendientes.
    if (process.env.MESA_AUTOMATIC_RECOVERY === 'true' && this.recoveryGameSessionReady
        && this.recoveryCheckpointVersion > 0 && isRecoverableGamePhase(this.state.phase)
        && !this.financialReviewLocked && !this.closingRefundInFlight
        && !this.closingAwardsInFlight && !this.handAwardsPublished) {
      this.preservingHandOnShutdown = true;
      this.recoveryLocked = true;
      this.clearTurnTimer();
      this.clearShowdownAutoTimer();
      this.juegoValidationTimer?.clear();
    }
    super.onBeforeShutdown();
  }

  onDispose() {
    updateCommunityTable(this, true);
    if (this.roomDisposed) return this.closingRefundTask;
    const pendingRefund = this.closingRefundTask;
    const activeRestoredHand = this.restoredGameId === this.currentGameId && this.state.phase !== 'LOBBY';
    const ledgerInFlight = this.ledgerWritesInFlight > 0 || this.apuesta4PiqueClosing
      || this.declarationLateral !== null || this.pendingPiqueSettlement !== null;
    const refundPendingBets = !this.preservingHandOnShutdown && !activeRestoredHand && !ledgerInFlight && !this.discardRecoveryReplacementWithoutRefund
      && this.state.phase !== 'LOBBY' && !this.handAwardsPublished;
    const plan = refundPendingBets ? this.planClosingRefund() : null;
    this.roomDisposed = true;
    clearTimeout(this.leaseTimer);
    this.leaseRequest?.abort();
    clearWaitingRoomTimers(this);
    // ── Settlement: refund unsettled bets if a game was in progress ──
    if (((activeRestoredHand && !this.preservingHandOnShutdown) || ledgerInFlight) && !this.discardRecoveryReplacementWithoutRefund && !this.financialReviewLocked) {
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
    }
    // Cleanup Redis subscriber when room is destroyed
    if (this.redisSub) {
      this.redisSub.unsubscribe("session_kick").catch(() => {});
      this.redisSub.unsubscribe(WALLET_CREDIT_CHANNEL).catch(() => {});
      this.redisSub.disconnect();
      this.redisSub = undefined;
    }
    // Como en una caída abrupta, el heartbeat mantiene bloqueados los
    // retiros durante el relevo. La nueva sala validará la captura y el ledger.
    if (this.preservingHandOnShutdown) return this.recoveryCheckpointQueue.then(() => undefined);
    const refund = plan === null ? pendingRefund : this.runClosingRefund(plan, 'Reembolso por cierre de sala en partida activa', () => {
      this.state.pot = 0;
      this.state.players.forEach(player => { player.totalMainBet = 0; player.roundBet = 0; });
    });
    if (refund) return refund.finally(() => releaseAllTableSeats(this));
    return releaseAllTableSeats(this);
  }

  // ──────────────────────────────────────────────────────────────────
  // Replay v2 — captura de eventos + frames para reconstruccion visual
  // ──────────────────────────────────────────────────────────────────

  /**
   * Empuja un evento al timeline y captura un frame con el estado actual.
   * Sustituye el uso directo de `this.currentTimeline.push(...)`.
   */
  public recordEvent(event: any, options?: { checkpoint?: boolean }): void {
    this.currentTimeline.push(event);
    const hint = this.deriveHint(event);
    this.snapshotBuilder.captureFrame(
      this.state as unknown as StateLike,
      this.currentTimeline.length - 1,
      hint,
    );
    if (options?.checkpoint !== false) this.persistRecoveryCheckpoint();
  }

  /**
   * Conserva el estado privado necesario para reanudar una mano después de un
   * crash. El checkpoint queda bajo RLS de service_role y nunca se comparte
   * con el panel admin ni con clientes que no pertenezcan al roster original.
   */
  public async persistRecoveryCheckpoint(): Promise<boolean> {
    if (this.preservingHandOnShutdown) return false;
    const recordsLateralIntent = this.state.phase === 'GUERRA_LATERAL' && this.declarationLateral !== null;
    if ((!isRecoverableGamePhase(this.state.phase) && !recordsLateralIntent) || !this.recoveryGameSessionReady) return false;
    const rosterUserIds = this.recoveryRosterUserIds;

    if (rosterUserIds.length === 0 || new Set(rosterUserIds).size !== rosterUserIds.length) return false;

    const privateState = this.captureCheckpointPayload();
    const stateHash = crypto.createHash("sha256").update(stableJson(privateState)).digest("hex");
    const checkpointVersion = ++this.recoveryCheckpointVersion;
    const gameId = this.currentGameId;

    const recoveryWriter = this.recoveryWriter;
    const saveRecoveryCheckpoint = SupabaseService.saveRecoveryCheckpoint;
    if (typeof saveRecoveryCheckpoint !== "function") return false;

    this.recoveryCheckpointQueue = this.recoveryCheckpointQueue
      .catch(() => undefined)
      .then(async () => {
        const result = await saveRecoveryCheckpoint({
          recoveryWriter,
          gameId,
          roomId: this.roomId,
          checkpointVersion,
          stateHash,
          privateState,
          rosterUserIds,
        });
        if (!result.success) {
          await AlertService.emitAsync({
            severity: "critical",
            category: "recovery_checkpoint",
            title: "No se pudo guardar checkpoint de recuperación",
            message: "La mano requiere revisión manual si la mesa se interrumpe.",
            room_id: this.roomId,
            game_id: gameId,
            metadata: { checkpointVersion, error: result.error },
          });
        }
        return result.success;
      }).catch(async () => {
        await AlertService.recoveryManualReview(gameId, this.roomId).catch(() => undefined);
        return false;
      });
    return this.recoveryCheckpointQueue;
  }

  private captureCheckpointPayload(): Record<string, unknown> {
    const snapshot = this.createRecoverySnapshot();
    if (!this.recoveryContext || this.verifiedRecovery) {
      snapshot.recoveryProtocol = 2;
      if (this.metadata) {
        const { tableName, minEntry, minPique, disabledChips, isCustom } = this.metadata;
        snapshot.table = { tableName, minEntry, minPique, disabledChips, isCustom };
      }
    }
    return JSON.parse(JSON.stringify(this.declarationLateral
      ? { ...snapshot, declarationLateral: this.declarationLateral }
      : snapshot)) as Record<string, unknown>;
  }

  /** Llamado desde la cola de acciones, después de avanzar el turno, nunca desde recordEvent. */
  public async recordCompletedRecoveryTurn(gameId: string, oldTurn: string, oldTimelineLength: number): Promise<void> {
    if (this.verifiedRecovery) {
      // La acción puede haber cambiado de fase tras publicar su último evento.
      // Esperar la captura del nuevo actor sin volver a registrar el turno.
      await this.recoveryCheckpointQueue;
      return;
    }
    const base = this.recoveredTurnBase;
    const ctx = this.recoveryContext;
    if (!base || !ctx || this.recoveryLocked || this.financialReviewLocked || base.gameId !== gameId || gameId !== this.currentGameId
      || oldTimelineLength >= this.currentTimeline.length || !this.state.turnPlayerId || oldTurn === this.state.turnPlayerId
      || !isRecoverableGamePhase(this.state.phase)) return;
    const snapshot = this.captureCheckpointPayload();
    const stateHash = crypto.createHash('sha256').update(stableJson(snapshot)).digest('hex');
    const saved = await SupabaseService.recordRecoveryNextTurn({gameId, roomId:this.roomId, ownerId:ctx.ownerId, fence:ctx.fence,
      baseVersion:base.version, baseStateHash:base.hash, stateHash, privateState:snapshot, rosterUserIds:[...this.recoveryRosterUserIds]});
    if (this.recoveredTurnBase !== base || this.currentGameId !== gameId) return;
    if (!saved) {
      this.lockForFinancialReview('Mesa bloqueada: no se confirmó el turno posterior a la recuperación.');
      void AlertService.recoveryManualReview(gameId,this.roomId).catch(() => undefined);
      return;
    }
    this.recoveredTurnBase = { gameId, version:base.version+1, hash:stateHash };
  }

  private createRecoverySnapshot(): RecoverySnapshotV1 {
    // La espera pertenece a la sala, no al chico recuperable. No excluir a
    // quien sí pertenece al roster original aunque cambie su estado público.
    const roster = new Set(this.recoveryRosterUserIds);
    const entries = this.getPlayerEntries();
    const waitingOutsideHand = new Set(entries
      .filter(([, player]) => player.isWaiting && !roster.has(player.supabaseUserId))
      .map(([sessionId]) => sessionId));
    return {
      version: 1,
      gameState: {
        phase: this.state.phase,
        dealerId: waitingOutsideHand.has(this.state.dealerId) ? this.state.activeManoId : this.state.dealerId,
        activeManoId: this.state.activeManoId,
        pot: this.state.pot,
        piquePot: this.state.piquePot,
        turnPlayerId: this.state.turnPlayerId,
        minPlayers: this.state.minPlayers,
        maxPlayers: this.state.maxPlayers,
        countdown: this.state.countdown,
        lastSeed: this.state.lastSeed,
        lastAction: this.state.lastAction,
        showdownTimer: this.state.showdownTimer,
        currentMaxBet: this.state.currentMaxBet,
        highestBetPlayerId: this.state.highestBetPlayerId,
        isFirstGame: this.state.isFirstGame,
        bottomCard: this.state.bottomCard,
        minPique: this.state.minPique,
        proposedPique: this.state.proposedPique,
        proposedPiqueBy: this.state.proposedPiqueBy,
        piqueVotesFor: this.state.piqueVotesFor,
        piqueVotesAgainst: this.state.piqueVotesAgainst,
        piqueVotersTotal: this.state.piqueVotersTotal,
      },
      players: entries.filter(([sessionId]) => !waitingOutsideHand.has(sessionId)).map(([sessionId, player]) => ({
        sessionId,
        publicState: {
          id: player.id,
          nickname: player.nickname,
          avatarUrl: player.avatarUrl,
          isFolded: player.isFolded,
          hasActed: player.hasActed,
          isReady: player.isReady,
          isWaiting: player.isWaiting,
          isAllIn: player.isAllIn,
          passedWithJuego: player.passedWithJuego,
          chips: player.chips,
          roundBet: player.roundBet,
          turnOrder: player.turnOrder,
          cardCount: player.cardCount,
          revealedCards: player.revealedCards,
        },
        serverState: {
          cards: player.cards,
          deviceId: player.deviceId,
          pendingDiscardCards: [...player.pendingDiscardCards],
          supabaseUserId: player.supabaseUserId,
          totalMainBet: player.totalMainBet,
          declaredJuego: player.declaredJuego,
          declinedGuerraJuegoBet: player.declinedGuerraJuegoBet,
          declinedApuesta4Bet: player.declinedApuesta4Bet,
        },
      })),
      deck: [...this.deck],
      seatOrder: this.seatOrder.filter(sessionId => !waitingOutsideHand.has(sessionId)),
      currentGameId: this.currentGameId,
      rosterUserIds: [...this.recoveryRosterUserIds],
      runtime: {
        apuesta4OriginalManoId: this.apuesta4OriginalManoId,
        pasoPendienteIds: [...this.pasoPendienteIds],
        currentTimeline: [...this.currentTimeline],
        rngCounter: this.rngCounter,
        juegoCallers: [...this.juegoCallers],
        pendingPiqueWinnerId: this.pendingPiqueWinnerId,
        pendingPiqueWinnerIds: [...this.pendingPiqueWinnerIds],
        pendingPiqueContestantIds: [...this.pendingPiqueContestantIds],
        pendingPiqueContinuation: this.pendingPiqueContinuation,
        pendingPiqueReopenCallers: this.pendingPiqueReopenCallers.map((caller) => ({ ...caller })),
        pendingLlevoJuegoPlayerId: this.pendingLlevoJuegoPlayerId,
        piqueVoters: [...this.piqueVoters.entries()],
        piqueProposerId: this.piqueProposerId,
        piquePassPlayerIds: [...this.piquePassPlayerIds],
        piquePreBetPasserIds: [...this.piquePreBetPasserIds],
        piqueReopenActive: this.piqueReopenActive,
        piqueReopenPendingIds: [...this.piqueReopenPendingIds],
        dealerRotatedThisGame: this.dealerRotatedThisGame,
        piqueRestartCount: this.piqueRestartCount,
        piqueFoldCount: [...this.piqueFoldCount.entries()],
        forcedShowdownRevealWinnerId: this.forcedShowdownRevealWinnerId,
        pendingPasoJuegoPlayerId: this.pendingPasoJuegoPlayerId,
        pendingPasoJuegoPhase: this.pendingPasoJuegoPhase,
        phaseBeforePiqueReveal: this.phaseBeforePiqueReveal,
        piqueRoundNo: this.piqueRoundNo,
        piqueContributions: [...this.piqueContributions.entries()],
        piqueStaked: [...this.piqueStaked.entries()],
        pendingPiqueSettlement: this.pendingPiqueSettlement
          ? { ...this.pendingPiqueSettlement, payers: this.pendingPiqueSettlement.payers.map((payer) => ({ ...payer })) }
          : null,
      },
    };
  }

  /** Deriva una pista de animacion a partir del evento para el reproductor visual. */
  public deriveHint(event: any): AnimationHint | undefined {
    if (!event || typeof event !== 'object') return undefined;
    switch (event.event) {
      case 'start':
        return { kind: 'phase_change' };
      case 'action': {
        if (Array.isArray(event.droppedCards) && event.droppedCards.length > 0) {
          return { kind: 'discard', targetPlayerId: event.player, cards: event.droppedCards };
        }
        if (event.action === 'bote' || event.action === 'botarse' || event.action === 'me-boto') {
          return { kind: 'fold', targetPlayerId: event.player };
        }
        if (event.action === 'paso' || event.action === 'pasar') {
          return { kind: 'pass', targetPlayerId: event.player };
        }
        if (typeof event.amount === 'number' && event.amount > 0) {
          return { kind: 'bet', targetPlayerId: event.player, amount: event.amount };
        }
        return { kind: 'pass', targetPlayerId: event.player };
      }
      case 'declarar_juego':
        return { kind: 'reveal', targetPlayerId: event.player };
      case 'pique_won':
      case 'pique_won_early':
      case 'pique_won_apuesta4':
        return { kind: 'pique_award', targetPlayerId: event.winner, amount: event.payout };
      case 'pique_restart':
        return { kind: 'phase_change' };
      case 'banda':
        return { kind: 'pot_award', targetPlayerId: event.winner, amount: event.totalBanda };
      case 'end':
        return { kind: 'pot_award', targetPlayerId: event.winner, amount: event.payout };
      default:
        return undefined;
    }
  }
}
