import { Room, Client } from "colyseus";
import { GameState, Player } from "../schemas/GameState";
import { SupabaseService, type RecoveryFinancialEvidence, type RecoveryFinancialExpectation } from "../services/SupabaseService";
import { AlertService } from "../services/AlertService";
import { createRedisSubscriber } from "../services/redis";
import type Redis from "ioredis";
import * as crypto from "crypto";
import { evaluateHand, compareHands, resolveHandWinners, splitAmount } from "./combinations";
import { createDeck as createDeckPure, shuffleDeck as shuffleDeckPure } from "./core/DeckManager";
import { calculateSidePots as calculateSidePotsPure } from "./core/PotManager";
import { activeDealContains, lockInterruptedDeal, startDealGeneration } from "./core/DealParticipants";
import { handleAdminKick, handleAdminMute, handleAdminUnmute, handleAdminBan, handleDeleteRoom, handleAdminResolvePlayer, handleSanctionKick } from "./commands/AdminCommand";
import { handleProposePique, handleVotePique } from "./commands/PiqueVotingCommand";
import { handleLookupPlayer } from "./commands/LookupCommand";
import { handleTransfer } from "./commands/TransferCommand";
import { handleToggleReady, handleAbandon, handleRequestResync } from "./commands/RoomLifecycleCommand";
import { handleDismissShowdown, handleShowMuck, handleDeclararJuego, handleDismissReveal, handleLlevoJuego, handlePasoJuegoResponse, handleJuegoValidationResponse } from "./commands/ShowdownCommand";
import { handlePlayerAction } from "./commands/PlayerActionCommand";
import { setupSessionKickListener, handleSessionKick } from "../services/SessionEnforcer";
import { WALLET_CREDIT_CHANNEL, clearWalletCursor, setWalletCursor, syncAllSeatedWallets } from "./core/WalletSync";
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
import { MIN_BALANCE_CENTS, COLYSEUS_CONSENTED_CLOSE_CODE, TURN_TIMEOUT_SECONDS, SHOWDOWN_TIMEOUT_SECONDS } from "./core/constants";
import { isRecoverableGamePhase, stableJson, type RecoveryRoomContext } from "../services/RecoveryPolicy";
import { isRecoverySnapshotV1 } from "./core/RecoverySnapshot";
import { resolveVoiceAuthorization, type VoiceAuthorizationResult } from "./voice-authorization";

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
  serverState: Pick<Player, "cards" | "deviceId" | "pendingDiscardCards" | "supabaseUserId" | "totalMainBet" | "declaredJuego" | "declinedGuerraJuegoBet">;
}

export interface RecoverySnapshotV1 {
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

export class MesaRoom extends Room<{ state: GameState, metadata: MesaMetadata }> {
  maxClients = 7;
  public countdownTimer?: any;
  /** Timer de auto-acción: al expirar, el servidor ejecuta la acción por defecto del jugador. */
  public turnTimer?: any;
  /** Timer de showdown: al expirar (30s), el servidor avanza automáticamente a LOBBY. */
  public showdownAutoTimer?: any;
  public currentGameId: string = crypto.randomUUID();
  public currentTimeline: any[] = [];
  /** Versión monotónica del último checkpoint durable de recuperación. */
  private recoveryCheckpointVersion = 0;
  private recoveryGameSessionReady = false;
  private introBeforeGameCreation?: string;
  public transfersInFlight = 0;
  /** Usuarios con una transferencia de mesa en vuelo (una por usuario). */
  public transferringUserIds = new Set<string>();
  private recoveryGameCreation?: Promise<void>;
  private discardRecoveryReplacementWithoutRefund = false;
  private recoveryContext?: RecoveryRoomContext;
  private recoveryBaseHash?: string;
  private recoveredTurnBase?: { gameId: string; version: number; hash: string };
  private restoredGameId?: string;
  private roomDisposed = false;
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
  /** E-010: operación de cancelación pendiente; se reutiliza al reintentar. */
  private pendingHandCancellation: { gameId: string; operationId: string } | null = null;
  private handCancellationInFlight: Promise<boolean> | null = null;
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
  /** ID del jugador que declaró "llevo juego" en DESCARTE, pendiente de dismiss. */
  public pendingLlevoJuegoPlayerId: string = "";
  public pendingShowdownData: { overallWinnerId: string; potWinners: any[]; totalPayout: number; totalRake: number; activePlayers: Player[]; persisted?: boolean } | null = null;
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
  public juegoValidationResponses = new Map<string, { action: string; amount?: number }>();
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
      const evidence = await SupabaseService.verifyRecoveryFinancials(
        options.recovery.currentGameId, MesaRoom.recoveryFinancialExpectation(options.recovery));
      if (!evidence.verified) {
        console.error(`[MesaRoom] Recovery sin coincidencia con el ledger (game=${options.recovery.currentGameId}): ${JSON.stringify(evidence.mismatches ?? evidence.errorCode)}`);
      }
      this.restoreFromRecoverySnapshot(options.recovery, evidence);
      if (context !== undefined) {
        this.recoveryContext = context;
        this.recoveryBaseHash = crypto.createHash('sha256').update(stableJson(options.recovery)).digest('hex');
        this.recoveryCheckpointVersion = context.checkpointVersion;
      }
    }

    // ── Subscribe to single-session kick events ──
    setupSessionKickListener(this);
    startTableSeatHeartbeat(this);

    this.onMessage("delete-room", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleDeleteRoom(this, client, message);
    });

    this.onMessage("toggleReady", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleToggleReady(this, client, message);
    });

    // ── Pique Fijo: Propuesta y Votación Democrática ──

    this.onMessage("propose_pique", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleProposePique(this, client, message);
    });

    this.onMessage("vote_pique", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleVotePique(this, client, message);
    });

    // ── Sala de espera: jugador sin saldo ──
    this.onMessage("broke-choice", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      void handleBrokeChoice(this, client, message);
    });
    this.onMessage("spectator-vote", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleSpectatorVote(this, client, message);
    });
    this.onMessage("recharge-wait-vote", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleRechargeWaitVote(this, client, message);
    });

    // Abandono explícito: el jugador decidió irse voluntariamente
    this.onMessage("abandon", (client) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleAbandon(this, client);
    });

    this.onMessage("action", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      await handlePlayerAction(this, client, message);
    });

    this.onMessage("dismiss-reveal", (client) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleDismissReveal(this, client);
    });

    // ── Llevo Juego: jugador que pasó con juego reclama el pique durante DESCARTE ──
    this.onMessage("llevo-juego", (client) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleLlevoJuego(this, client);
    });

    // ── Resolución inmediata de Llevo Juego / No Llevo en cualquier fase de apuestas ──
    this.onMessage("paso-juego-response", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handlePasoJuegoResponse(this, client, message);
    });

    // ── Respuesta a la re-pregunta de juego tras all-check con juego detectado ──
    this.onMessage("juego-validation-response", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleJuegoValidationResponse(this, client, message);
    });

    this.onMessage("dismiss-showdown", (client) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleDismissShowdown(this, client);
    });

    this.onMessage("declarar-juego", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleDeclararJuego(this, client, message);
    });

    this.onMessage("show-muck", (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
      handleShowMuck(this, client, message);
    });

    // ── Admin Moderation (spectator-only) ──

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
      await handleLookupPlayer(this, client, message);
    });

    // ── Transferencia P2P entre jugadores ──
    this.onMessage("transfer", async (client, message) => {
      if (this.recoveryLocked || this.financialReviewLocked) return;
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
    this.pendingPiqueSettlement = snapshot.runtime.pendingPiqueSettlement
      ? { ...snapshot.runtime.pendingPiqueSettlement, payers: snapshot.runtime.pendingPiqueSettlement.payers.map((payer) => ({ ...payer })) }
      : null;
    this.recoveryLocked = true;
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
    const stillCurrent = () => generation === this.recoveryRosterGeneration && this.hasExactRecoveryRoster()
      && !this.roomDisposed && !this.financialReviewLocked && !this.discardRecoveryReplacementWithoutRefund && this.recoveryLocked;
    const work = async () => {
      // Congelar los valores (incluidos eventos anidados) tal como JSON los transporta a PostgreSQL.
      const snapshot = this.captureCheckpointPayload();
      if (!isRecoverySnapshotV1(snapshot)) { this.discardFailedRecoveryReplacement(); return; }
      const stateHash = crypto.createHash('sha256').update(stableJson(snapshot)).digest('hex');
      const saved = await SupabaseService.recordRecoveryRosterCheckpoint({
        gameId: this.currentGameId, roomId: this.roomId, ownerId: context.ownerId, fence: context.fence,
        baseVersion: context.checkpointVersion, baseStateHash, rosterUserIds: snapshot.rosterUserIds,
        privateState: snapshot as unknown as Record<string, unknown>,
        stateHash,
      });
      if (!saved || !stillCurrent()) { this.discardFailedRecoveryReplacement(); return; }
      const identity = {
        gameId: this.currentGameId,
        recoveredRoomId: this.roomId,
        ownerId: context.ownerId,
        fence: context.fence,
      };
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
      if (!await this.renewResumedLease(identity)) return;
      if (!stillCurrent()) { this.discardFailedRecoveryReplacement(); return; }
      this.recoveredTurnBase = { gameId: this.currentGameId, version: context.checkpointVersion + 1, hash: stateHash };
      this.recoveryLocked = false;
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
      && !this.financialReviewLocked && identity.gameId === this.currentGameId && this.state.phase !== 'LOBBY';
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
      confirmed = await Promise.race([SupabaseService.renewResumedGameLease(identity, request.signal), expired]);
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
    return handleConnectionJoin(this, client, options);
  }

  async onAuth(_client: Client, options: any) {
    if (process.env.NODE_ENV !== "test" && !process.env.VITEST && options?.spectator !== true) {
      if (!options?.userId || !options?.accessToken) {
        throw new Error("Identidad de jugador no verificada");
      }
      const identityIsValid = await SupabaseService.validateRecoveryIdentity(options.accessToken, options.userId);
      if (!identityIsValid) {
        throw new Error("Identidad de jugador no verificada");
      }
    }

    if (this.recoveryLocked && options?.spectator !== true) {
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
    return handleConnectionLeave(this, client, code);
  }

  public removePlayer(sessionId: string) {
    const leavingPlayer = this.state.players.get(sessionId);
    if (leavingPlayer && this.state.phase === 'STARTING') this.cancelUnwrittenIntro(leavingPlayer);
    if (leavingPlayer && (activeDealContains(this, leavingPlayer) || ((this.state.phase === "DESCARTE" || this.state.phase === "COMPLETAR_DESCARTE") && !leavingPlayer.isFolded && leavingPlayer.pendingDiscardCards.length > 0))) {
      lockInterruptedDeal(this);
      return;
    }
    const removedUserId = this.state.players.get(sessionId)?.supabaseUserId;
    this.state.players.delete(sessionId);
    this.clientMap.delete(sessionId);
    if (removedUserId) {
      clearWalletCursor(this, removedUserId);
      void releaseTableSeat(this, removedUserId);
    }
    // Liberar el asiento del jugador del orden estable
    const seatIdx = this.seatOrder.indexOf(sessionId);
    if (seatIdx !== -1) this.seatOrder.splice(seatIdx, 1);
    this.updateLobbyMetadata();
    onWaitingRoomPlayerRemoved(this, sessionId);

    // ── Sanitizar IDs huérfanos tras remoción ──
    // dealerId
    if (this.state.dealerId === sessionId && this.state.players.size > 0) {
      if (this.seatOrder.length > 0) {
        this.state.dealerId = this.seatOrder[0];
      } else {
        this.state.dealerId = this.getPlayerIds()[0] ?? "";
      }
    }
    // activeManoId: si el jugador removido era La Mano, transferir al siguiente activo
    if (this.state.activeManoId === sessionId && this.state.players.size > 0 && this.state.phase !== "LOBBY") {
      this.transferMano();
      // Si transferMano no encontró candidato (devuelve sin efecto), usar dealerId como fallback
      if (this.state.activeManoId === sessionId) {
        this.state.activeManoId = this.state.dealerId;
      }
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
    }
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
  public hasPendingHandCancellation(): boolean {
    return this.pendingHandCancellation?.gameId === this.currentGameId && Boolean(this.currentGameId);
  }

  public cancelActiveHand(offenderSessionId: string, reason: string): Promise<boolean> {
    // Dos órdenes simultáneas comparten la misma cancelación.
    if (this.handCancellationInFlight) return this.handCancellationInFlight;
    const run = this.runHandCancellation(offenderSessionId, reason);
    this.handCancellationInFlight = run;
    void run.finally(() => { if (this.handCancellationInFlight === run) this.handCancellationInFlight = null; }).catch(() => undefined);
    return run;
  }

  private async runHandCancellation(offenderSessionId: string, reason: string): Promise<boolean> {
    if (this.state.phase === 'LOBBY') return true;
    const gameId = this.currentGameId;
    const offender = this.state.players.get(offenderSessionId);
    if (!offender || !gameId || this.roomDisposed || this.recoveryLocked || this.restoredGameId === gameId) return false;
    const retry = this.pendingHandCancellation?.gameId === gameId ? this.pendingHandCancellation : null;
    if (this.financialReviewLocked && !retry) return false;
    const pending = retry ?? { gameId, operationId: crypto.randomUUID() };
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

    const result = await SupabaseService.cancelActiveHand({
      gameId, operationId: pending.operationId, offenderUserId: offender.supabaseUserId || null, reason,
    });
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
    this.financialLockState = false;
    this.resetRoomState({ refundedByLedger: true });
    this.state.lastAction = 'Mano cancelada por moderación. Se devolvieron los aportes.';
    return true;
  }

  public resetRoomState(options: { refundedByLedger?: boolean } = {}) {
    if (this.financialReviewLocked) return;
    if (this.restoredGameId === this.currentGameId && this.state.phase !== 'LOBBY') {
      this.lockForFinancialReview('Mano recuperada pendiente de revisión antes del cierre.');
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
      return;
    }
    console.log(`[MesaRoom] Reseteando estado completo de la sala.`);
    this.clearTurnTimer();
    clearWaitingRoomTimers(this);
    this.clearShowdownAutoTimer();

    // Refundar apuestas pendientes si hay partida en curso
    if (!options.refundedByLedger && !this.discardRecoveryReplacementWithoutRefund && this.state.phase !== "LOBBY") {
      const tableName = (this as any).metadata?.tableName || 'Mesa VIP';
      for (const [, player] of this.state.players) {
        const p = player as Player;
        if (!p.supabaseUserId || p.totalMainBet <= 0) continue;
        console.log(`[MesaRoom] Refunding ${p.nickname}: $${p.totalMainBet} (reset room)`);
        void Promise.resolve(
          SupabaseService.refundPlayer(
            p.supabaseUserId,
            p.totalMainBet,
            this.currentGameId,
            { roomId: this.roomId, tableName, reason: 'Reembolso: todos los jugadores se desconectaron' },
          ),
        ).catch(err => AlertService.refundFailed(p.supabaseUserId, p.totalMainBet, this.currentGameId, String(err), this.roomId));
      }
    }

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
      p.totalMainBet = 0;
      p.revealedCards = "";
      p.declaredJuego = null;
      this.setPlayerCards(sessionId, "");
    }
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
          client.send("insufficient-balance", { required: minRequired, current: p.chips, message: `Tu saldo es insuficiente para el pique mínimo (${formatted}). Recarga tu cuenta para seguir jugando.` });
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
    const readyPlayers = activePlayers.filter(p => p.isReady);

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
        this.countdownTimer = this.clock.setInterval(() => {
          this.state.countdown -= 1;

          if (this.state.countdown <= 0) {
            // Una transferencia en vuelo cambia fichas: se espera a que la base confirme.
            if (this.transfersInFlight > 0) {
              this.state.countdown = 1;
              return;
            }
            this.stopCountdown();
            console.log(`[MesaRoom] Countdown reached 0. Auto-starting game.`);
            this.startNewGame();
          }
        }, 1000);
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

  /**
   * Inicia el timer de auto-acción para el jugador con el turno actual.
   * Al expirar, el servidor ejecuta la acción por defecto según la fase:
   * - Fases de apuesta (APUESTA_4_CARTAS, GUERRA, CANTICOS, GUERRA_JUEGO):
   *   Check si currentMaxBet === 0 o roundBet >= currentMaxBet, sino Fold.
   * - DESCARTE: descartar 0 cartas.
   * - PIQUE: paso (fold).
   * - DECLARAR_JUEGO: declarar "no tengo juego" (server-validated).
   */
  public startTurnTimer() {
    this.clearTurnTimer();
    const currentPlayer = this.state.players.get(this.state.turnPlayerId);
    if (!currentPlayer || !currentPlayer.connected) return;

    console.log(`[MesaRoom] Turn timer started: ${TURN_TIMEOUT_SECONDS}s for ${currentPlayer.nickname} in ${this.state.phase}`);
    this.turnTimer = this.clock.setTimeout(() => {
      this.executeTimeoutAction();
    }, TURN_TIMEOUT_SECONDS * 1000);
  }

  /** Limpia el timer de turno sin ejecutar acción. */
  public clearTurnTimer() {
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
    this.showdownAutoTimer = this.clock.setTimeout(() => {
      console.log(`[MesaRoom] Showdown auto-timer expired — advancing to LOBBY`);
      this.showdownAutoTimer = undefined;
      if (this.state.phase === "SHOWDOWN" || this.state.phase === "SHOWDOWN_WAIT") {
        if (this.pendingShowdownData) {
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
    this.turnTimer = undefined;
    const playerId = this.state.turnPlayerId;
    const player = this.state.players.get(playerId);
    if (!player || !player.connected) return;

    // Verificar que sigue siendo el turno de este jugador (pudo cambiar mientras el timer corría)
    if (this.state.turnPlayerId !== playerId) return;

    const phase = this.state.phase;
    console.log(`[MesaRoom] TURN TIMEOUT: ${player.nickname} no actuó en ${phase} — ejecutando auto-acción`);

    const client = this.clientMap.get(playerId);
    if (!client) return;

    if (phase === 'APUESTA_4_CARTAS' || phase === 'GUERRA' || phase === 'CANTICOS' || phase === 'GUERRA_JUEGO') {
      if (this.state.currentMaxBet === 0 || player.roundBet >= this.state.currentMaxBet) {
        handlePlayerAction(this, client, { action: 'paso' });
      } else {
        handlePlayerAction(this, client, { action: 'paso' });
      }
    } else if (phase === 'DESCARTE') {
      handlePlayerAction(this, client, { action: 'discard', droppedCards: [] });
    } else if (phase === 'PIQUE') {
      handlePlayerAction(this, client, { action: 'paso' });
    } else if (phase === 'DECLARAR_JUEGO') {
      handleDeclararJuego(this, client, { tiene: false });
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
    this.apuesta4OriginalManoId = "";
    this.currentGameId = crypto.randomUUID();
    this.piqueRoundNo = 0;
    this.piqueContributions.clear();
    this.recoveryGameSessionReady = false;
    this.recoveryCheckpointVersion = 0;
    this.recoveryRosterUserIds = this.getPlayers()
      .filter((player) => player.isReady && !player.isWaiting && Boolean(player.supabaseUserId))
      .map((player) => player.supabaseUserId);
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
      if (!p.isReady || p.isWaiting) {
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
      p.totalMainBet = 0;
      p.declaredJuego = null;
      this.setPlayerCards(sessionId, "");
      p.revealedCards = "";
    });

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

  /**
   * Fase 1: Sorteo de La Mano
   */
  private beginGameCreation() {
    const gameId = this.currentGameId;
    this.introBeforeGameCreation = undefined;
    this.recoveryGameCreation = SupabaseService.createGameSession(gameId, this.metadata?.tableName || "Mesa VIP")
      .then((created) => {
        if (this.currentGameId !== gameId) return;
        this.recoveryGameSessionReady = created;
        if (created && !this.pendingPiqueSettlement) void this.persistRecoveryCheckpoint();
      }).catch(() => { /* Sin confirmación no hay sesión habilitada para pagos. */ });
  }

  public cancelUnwrittenIntro(player: Player): void {
    if (this.state.phase !== 'STARTING' || !activeDealContains(this, player)
      || this.introBeforeGameCreation !== this.currentGameId || this.recoveryLocked || this.financialReviewLocked
      || this.recoveryGameCreation || this.pendingPiqueSettlement || this.transfersInFlight || this.waitingRoom.debtInFlight.size
      || this.piqueContributions.size || this.state.pot || this.state.piquePot || this.state.currentMaxBet
      || this.getPlayers().some(p => p.cards || p.revealedCards || p.cardCount || p.roundBet || p.totalMainBet || p.pendingDiscardCards.length)) return;
    startDealGeneration(this);
    this.introBeforeGameCreation = undefined;
    this.state.phase = 'LOBBY';
    this.state.isFirstGame = true;
    this.state.lastAction = 'Sorteo cancelado antes del reparto.';
    this.state.turnPlayerId = '';
    for (const p of this.getPlayers()) { p.isReady = false; p.isFolded = false; }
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


  public advanceTurnPhase2(startFromId?: string) {
    // If only 1 active SEATED player remains AND no one is pending to act,
    // resolve immediately (restart or reopen).
    // IMPORTANT: Exclude isWaiting players — they are spectators and cannot act
    const activePlayers = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);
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

    let startSeatIdx = this.seatOrder.indexOf(startFromId || this.state.turnPlayerId);
    if (startSeatIdx === -1) {
      if (startFromId) {
        startSeatIdx = this.seatOrder.indexOf(this.state.activeManoId);
      }
      if (startSeatIdx === -1) {
        this.clearTurnTimer();
        return this.startPhase3CompletarMano();
      }
    }
    const total = this.seatOrder.length;
    const loopStart = startFromId ? 0 : 1;

    for (let i = loopStart; i <= total; i++) {
      const idx = (startSeatIdx + i) % total;
      const id = this.seatOrder[idx];
      const p = this.state.players.get(id);
      // El jugador conserva su turno durante la gracia de reconexión.
      if (p && !p.connected && !p.isFolded && !p.hasActed && !p.isWaiting) {
        this.state.turnPlayerId = id;
        this.clearTurnTimer();
        return;
      }
      if (p && p.connected && !p.isFolded && !p.hasActed) {
        this.state.turnPlayerId = id;
        this.startTurnTimer();
        return;
      }
    }
    // Nadie más necesita actuar
    const activeInPique = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);

    if (activeInPique.length < 2) {
      // ── REAPERTURA: solo si hay passers previos a la apuesta y no estamos ya en reapertura ──
      if (!this.piqueReopenActive && this.piquePreBetPasserIds.size > 0) {
        this.reopenPiqueForPassers();
        return;
      }
      this.restartPique();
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
    if (this.financialReviewLocked) return;
    if (this.pendingPiqueSettlement) return this.piqueSettlementInFlight;
    const seatedConnected = this.getPlayers().filter(p => p.connected && !p.isWaiting);
    const aborting = seatedConnected.length < 2 || this.piqueRestartCount + 1 > MesaRoom.MAX_PIQUE_RESTARTS;
    // El único "voy" se resuelve a su favor aunque esté desconectado dentro de su gracia.
    const voyEntry = this.getPlayerEntries().find(([, p]) => !p.isFolded && !p.isWaiting);
    const [voySessionId, voyPlayer] = voyEntry ?? ["", undefined];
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
      this.autoDispose = false;
      this.state.lastAction = "Liquidando el pique...";
      this.piqueSettlementInFlight = this.runPiqueSettlement();
      return this.piqueSettlementInFlight;
    }

    this.finishPiqueRestart(aborting, "", []);
  }

  private lockForFinancialReview(message: string) {
    this.financialReviewLocked = true;
    this.autoDispose = false;
    this.clearTurnTimer();
    this.state.turnPlayerId = "";
    this.state.lastAction = message;
  }

  /** Ejecuta (y reintenta ante resultado incierto) la liquidación pendiente con la misma clave. */
  private async runPiqueSettlement(): Promise<void> {
    const pending = this.pendingPiqueSettlement;
    if (!pending) return;
    if (!this.recoveryGameSessionReady && this.recoveryGameCreation) await this.recoveryGameCreation;
    if (pending.gameId !== this.currentGameId || pending !== this.pendingPiqueSettlement || this.financialReviewLocked) return;
    const saved = await this.persistRecoveryCheckpoint();
    if (pending !== this.pendingPiqueSettlement || pending.gameId !== this.currentGameId || this.financialReviewLocked) return;
    if (!saved) {
      this.lockForFinancialReview("Mesa bloqueada: no se confirmó el registro previo al pago del pique.");
      void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_checkpoint_unconfirmed op=${pending.operationId}`, this.roomId);
      return;
    }
    for (;;) {
      pending.attempts += 1;
      const result = await SupabaseService.settlePiqueRestart({
        operationId: pending.operationId,
        gameId: pending.gameId,
        roundNo: pending.roundNo,
        winnerUserId: pending.winnerUserId,
        refundCents: pending.refundCents,
        payers: pending.payers.map(({ userId, owedCents, chargedCents }) => ({ userId, owedCents, chargedCents })),
        roomId: this.roomId,
        tableName: this.metadata?.tableName,
      });
      if (this.pendingPiqueSettlement !== pending) return;
      if (result.status === "confirmed") {
        const expectedBanda = pending.payers.reduce((sum, p) => sum + p.chargedCents, 0);
        if (result.refundCents !== pending.refundCents || result.bandaTotalCents !== expectedBanda) {
          // La base confirmó otra cosa: no aplicar fichas inventadas.
          this.lockForFinancialReview("Mesa bloqueada: la liquidación confirmada no coincide con la mesa.");
          void AlertService.settlementFailed("pique", pending.winnerUserId, pending.gameId, `pique_settlement_mismatch op=${pending.operationId}`, this.roomId);
          return;
        }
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
      await new Promise<void>(resolve => this.clock.setTimeout(resolve, delay));
      if (this.pendingPiqueSettlement !== pending) return;
    }
  }

  private applyPiqueSettlement(pending: PendingPiqueSettlement) {
    const winner = this.state.players.get(pending.winnerSessionId);
    const totalBanda = pending.payers.reduce((sum, p) => sum + p.chargedCents, 0);
    const details: { playerId: string; nickname: string; amount: number; pending: number }[] = [];
    for (const payer of pending.payers) {
      const player = this.state.players.get(payer.sessionId);
      if (player) player.chips -= payer.chargedCents;
      details.push({ playerId: payer.sessionId, nickname: player?.nickname ?? "", amount: payer.chargedCents, pending: payer.owedCents - payer.chargedCents });
      if (payer.owedCents > payer.chargedCents) {
        this.clientMap.get(payer.sessionId)?.send("banda-pendiente", {
          owedCents: payer.owedCents, chargedCents: payer.chargedCents,
          pendingCents: payer.owedCents - payer.chargedCents,
        });
      }
    }
    if (winner) winner.chips += pending.refundCents + totalBanda;
    this.state.piquePot = 0;
    this.piqueContributions.clear();
    this.pendingPiqueSettlement = null;
    this.piqueSettlementInFlight = undefined;
    if (winner) {
      this.state.lastAction = `${winner.nickname} recupera su apuesta del Pique ($${(pending.refundCents / 100).toLocaleString()})`;
    }
    let cobradorBandaId = "";
    if (winner && totalBanda > 0) {
      cobradorBandaId = pending.winnerSessionId;
      const bandaPerPlayer = pending.payers[0]?.owedCents ?? 0;
      this.state.lastAction = `${winner.nickname} cobra Banda: $${(totalBanda / 100).toLocaleString()} de ${details.filter(d => d.amount > 0).length} jugador(es)`;
      this.broadcast("banda", { winnerId: winner.id, winnerNickname: winner.nickname, bandaPerPlayer, totalBanda, details });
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
    const remaining = this.getPlayers().filter(p => p.connected && !p.isWaiting);

    if (aborting || remaining.length < 2) {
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
        p.revealedCards = "";
        p.declaredJuego = null;
      });
      this.state.players.forEach((p: Player, sessionId: string) => {
        this.setPlayerCards(sessionId, "");
      });
      this.promoteWaitingPlayers();
      this.state.phase = "LOBBY";
      this.notifyInsufficientBalance();
      return;
    }
    this.notifyInsufficientBalance();

    // Rotar La Mano solo si no rotó ya durante esta partida. La exclusión del
    // cobrador de banda aplica únicamente a esta rotación.
    if (!this.dealerRotatedThisGame) {
      const dealerSeatIdx = this.seatOrder.indexOf(this.state.dealerId);
      if (dealerSeatIdx !== -1 && this.seatOrder.length > 1) {
        let nextSeatIdx = (dealerSeatIdx + 1) % this.seatOrder.length;
        if (this.seatOrder[nextSeatIdx] === cobradorBandaId) {
          nextSeatIdx = (nextSeatIdx + 1) % this.seatOrder.length;
        }
        this.state.dealerId = this.seatOrder[nextSeatIdx];
      }
    } else if (cobradorBandaId && this.state.dealerId === cobradorBandaId) {
      // La Mano ya pudo rotar al pasar durante este pique. Si el asiento
      // elegido entonces cobró banda, saltarlo para el chico que comienza.
      const dealerSeatIdx = this.seatOrder.indexOf(this.state.dealerId);
      if (dealerSeatIdx !== -1 && this.seatOrder.length > 1) {
        this.state.dealerId = this.seatOrder[(dealerSeatIdx + 1) % this.seatOrder.length];
      }
    }
    this.dealerRotatedThisGame = true;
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
    const winner = this.state.players.get(winnerId);
    if (!winner) {
      this.pendingPiqueWinnerId = "";
      this.afterPiqueResolution();
      return;
    }

    const piqueRake = Math.ceil(this.state.piquePot * 0.05 / 100) * 100;
    const piquePayout = this.state.piquePot - piqueRake;
    winner.chips += piquePayout;
    console.log(`[MesaRoom] ${winner.nickname} gana el pique: $${piquePayout} (Rake: $${piqueRake})`);
    this.state.lastAction = `¡${winner.nickname} gana el Pique! (+$${piquePayout})`;

    if (winner.supabaseUserId) {
      SupabaseService.awardPot(winner.supabaseUserId, piquePayout, piqueRake, this.currentGameId, undefined, {
        operationId: `pique-${this.currentGameId}-${winnerId}`,
      }).catch(console.error);
    }
    this.recordEvent({ event: 'pique_won', winner: winnerId, piquePot: this.state.piquePot, payout: piquePayout, rake: piqueRake, time: Date.now(), rng_state: this.getRngState() });
    this.state.piquePot = 0;

    // El ganador del pique ya no juega por el pot principal — se retira
    winner.isFolded = true;
    winner.revealedCards = "";
    // Devolver cartas del ganador al mazo
    if (winner.cards) {
      for (const card of winner.cards.split(',').filter(Boolean)) {
        this.deck.push(card);
      }
    }
    this.setPlayerCards(winnerId, "");
    if (winner.id === this.state.activeManoId) this.transferMano();

    this.pendingPiqueWinnerId = "";
    this.afterPiqueResolution();
  }

  /**
   * Después de completar las 4 cartas (o resolver el pique de 3 cartas),
   * verificar cuántos jugadores quedan para el pot principal.
   * - 0 jugadores → abortar
   * - 1 jugador → devolver su apuesta del pot principal y terminar
   * - 2+ jugadores → continuar a APUESTA_4_CARTAS
   */
  public afterPiqueResolution() {
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && (p.connected || p.isAllIn));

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
      // Solo queda 1 jugador → devolver su apuesta del pot principal
      const soloPlayer = remaining[0];
      if (this.state.pot > 0) {
        soloPlayer.chips += this.state.pot;
        this.state.lastAction = `${soloPlayer.nickname} recupera su apuesta ($${(this.state.pot / 100).toLocaleString()})`;
        console.log(`[MesaRoom] Devolviendo $${this.state.pot} a ${soloPlayer.nickname} (único jugador restante)`);

        // Revertir la apuesta en el ledger
        if (soloPlayer.supabaseUserId) {
          SupabaseService.awardPot(soloPlayer.supabaseUserId, this.state.pot, 0, this.currentGameId, undefined, {
            operationId: `refund-solo-abandon-${this.currentGameId}-${soloPlayer.id}`,
          }).catch(console.error);
        }
      }
      this.state.pot = 0;

      // Terminar la mano limpiamente
      this.clock.setTimeout(() => {
        Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => {
          p.isReady = false;
          p.revealedCards = "";
        });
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
      }, 3000);
      return;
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
  public refundUncalledBet(): number {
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

    highBetter.chips += uncalled;
    highBetter.roundBet -= uncalled;
    highBetter.totalMainBet -= uncalled;
    this.state.pot = Math.max(0, this.state.pot - uncalled);

    console.log(`[MesaRoom] Devolviendo apuesta no igualada: $${uncalled} a ${highBetter.nickname}`);
    this.state.lastAction = `${highBetter.nickname} recupera $${(uncalled / 100).toLocaleString()} (nadie igualó)`;

    // Revertir la porción no igualada en el ledger
    if (highBetter.supabaseUserId) {
      const userId = highBetter.supabaseUserId;
      const gameId = this.currentGameId;
      // Una referencia por devolución: puede haber varias en la misma partida.
      const operationId = `uncalled-${gameId}-${userId}-${this.state.phase}-${this.currentTimeline.length}`;
      const failed = (error: string) => {
        if (this.currentGameId === gameId) this.lockForFinancialReview('Mesa bloqueada: no se confirmó la devolución de una apuesta no igualada.');
        void AlertService.refundFailed(userId, uncalled, gameId, error, this.roomId).catch(() => undefined);
      };
      void Promise.resolve(
        SupabaseService.refundPlayer(userId, uncalled, gameId, { roomId: this.roomId, reason: 'Apuesta no igualada', operationId }),
      ).then(result => { if (result && result.success === false) failed(String(result.error ?? 'rechazo')); })
        .catch(error => failed(String(error)));
    }

    return uncalled;
  }

  /**
   * Termina la mano prematuramente cuando nadie igualó la apuesta y el pot principal queda en 0.
   * Resuelve el pique (si hay piquePot > 0) comparando las manos, limpia el estado y rota La Mano.
   */
  public endHandEarlyAfterFoldOut() {
    this.clearTurnTimer();
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);

    // Incluir jugadores desconectados no foldeados para scenarios de 1 jugador desconectado
    const allNonFolded = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);

    // Si no queda ningún jugador conectado, reembolsar todas las apuestas activas
    // y volver al lobby. Esto previene que los botes queden varados en memoria.
    if (remaining.length === 0) {
      this.refundAllActiveBets();
      return;
    }

    // Caso especial: 1 jugador conectado pero existe 1+ desconectado(s) no foldeado(s)
    // El conectado gana, pero los desconectados no compiten (ya no pueden).
    // Si hay exactamente 1 no-folded total (que es el conectado), entrega normal.

    // Entregar el pot principal al ultimo jugador restante antes de resetear
    if (remaining.length === 1 && this.state.pot > 0) {
      const soloPlayer = remaining[0];
      const potRake = Math.ceil(this.state.pot * 0.05 / 100) * 100;
      const potPayout = this.state.pot - potRake;
      soloPlayer.chips += potPayout;
      this.state.lastAction = `${soloPlayer.nickname} gana el pozo ($${(this.state.pot / 100).toLocaleString()})`;
      console.log(`[MesaRoom] Fin de mano prematuro — ${soloPlayer.nickname} gana el pot: $${potPayout} (Rake: $${potRake})`);

      if (soloPlayer.supabaseUserId) {
        SupabaseService.awardPot(soloPlayer.supabaseUserId, potPayout, potRake, this.currentGameId, undefined, {
          operationId: `early-end-pot-${this.currentGameId}-${soloPlayer.id}`,
        }).catch(console.error);
      }
      this.recordEvent({ event: 'pot_won_early', winner: soloPlayer.id, pot: this.state.pot, payout: potPayout, rake: potRake, time: Date.now(), rng_state: this.getRngState() });
    }

    // Resolución del pique: otorgar al mejor mano entre los jugadores restantes
    if (this.state.piquePot > 0 && remaining.length > 0) {
      const manoId = this.state.activeManoId || this.state.dealerId;
      let winner = remaining[0];
      let bestHand = evaluateHand(winner.cards);
      let bestPoints = bestHand.points + (winner.id === manoId ? 1 : 0);

      for (let i = 1; i < remaining.length; i++) {
        const p = remaining[i];
        const h = evaluateHand(p.cards);
        const pts = h.points + (p.id === manoId ? 1 : 0);
        const hWithBonus = { ...h, points: pts };
        const bestWithBonus = { ...bestHand, points: bestPoints };
        if (compareHands(hWithBonus, bestWithBonus) > 0) {
          winner = p; bestHand = h; bestPoints = pts;
        }
      }

      const piqueRake = Math.ceil(this.state.piquePot * 0.05 / 100) * 100;
      const piquePayout = this.state.piquePot - piqueRake;
      winner.chips += piquePayout;
      console.log(`[MesaRoom] Fin de mano prematuro — ${winner.nickname} gana el pique: $${piquePayout} (Rake: $${piqueRake})`);
      this.state.lastAction = `${winner.nickname} gana el Pique ($${(piquePayout / 100).toLocaleString()})`;

      if (winner.supabaseUserId) {
        SupabaseService.awardPot(winner.supabaseUserId, piquePayout, piqueRake, this.currentGameId, undefined, {
          operationId: `early-end-pique-${this.currentGameId}-${winner.id}`,
        }).catch(console.error);
      }
      this.recordEvent({ event: 'pique_won_early', winner: winner.id, piquePot: this.state.piquePot, payout: piquePayout, rake: piqueRake, time: Date.now(), rng_state: this.getRngState() });
    }

    // Limpiar estado y volver al lobby tras un breve delay para que el cliente vea el mensaje
    this.clock.setTimeout(() => {
      this.cleanupRound();
    }, 3000);
  }

  // ── Resolución de pique diferido tras APUESTA_4_CARTAS ──

  /** Resuelve el pique diferido y luego inicia DESCARTE o finaliza la mano. */
  public resolveAndStartDescarte() {
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);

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
    this.state.turnPlayerId = winnerIds[0] ?? "";
    this.state.showdownTimer = 0;
  }

  public finalizeApuesta4PiqueShowdown() {
    const contestantIds = [...this.pendingPiqueContestantIds];
    const winnerIds = [...this.pendingPiqueWinnerIds];
    const continuation = this.pendingPiqueContinuation;
    const reopenCallers = [...this.pendingPiqueReopenCallers];

    this.pendingPiqueContestantIds = [];
    this.pendingPiqueWinnerIds = [];
    this.pendingPiqueWinnerId = "";
    this.pendingPiqueContinuation = "DESCARTE";
    this.pendingPiqueReopenCallers = [];

    if (winnerIds.length === 1) {
      this.awardPiqueToContestant(winnerIds[0]);
    } else if (winnerIds.length > 1) {
      this.awardSplitPiqueToContestants(winnerIds);
    }

    for (const contestantId of contestantIds) {
      const contestant = this.state.players.get(contestantId);
      if (!contestant) continue;
      contestant.revealedCards = "";
      this.collectPlayerCards(contestantId, false);
    }

    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);

    if (remaining.length === 1 && this.state.pot > 0) {
      const soloPlayer = remaining[0];
      soloPlayer.chips += this.state.pot;
      this.state.lastAction = `${soloPlayer.nickname} recupera su apuesta ($${(this.state.pot / 100).toLocaleString()})`;
      console.log(`[MesaRoom] Devolviendo $${this.state.pot} a ${soloPlayer.nickname} tras resolver pique diferido`);

      if (soloPlayer.supabaseUserId) {
        SupabaseService.awardPot(soloPlayer.supabaseUserId, this.state.pot, 0, this.currentGameId, undefined, {
            operationId: `refund-solo-pique-deferred-${this.currentGameId}-${soloPlayer.id}`,
          }).catch(console.error);
      }

      this.state.pot = 0;
    }

    if (remaining.length <= 1) {
      this.clock.setTimeout(() => {
        this.cleanupRound();
      }, 3000);
      return;
    }

    if (continuation === "REOPEN_BETTING") {
      this.applyCallersAndReopenBetting(reopenCallers);
      return;
    }

    if (continuation === "CLEANUP") {
      this.clock.setTimeout(() => {
        this.cleanupRound();
      }, 3000);
      return;
    }

    this.startPhaseDescarte();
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
  public resolveJuegoValidation(activePlayers: Player[], playersWithJuego: Player[]) {
    // Limpiar timer
    if (this.juegoValidationTimer) {
      this.juegoValidationTimer.clear();
      this.juegoValidationTimer = undefined;
    }

    const claimants: string[] = [];
    const callers: { playerId: string; amount: number }[] = [];

    for (const [playerId, response] of this.juegoValidationResponses) {
      if (response.action === 'claim-juego') {
        claimants.push(playerId);
      } else if (response.action === 'call') {
        callers.push({
          playerId,
          amount: response.amount || this.state.minPique,
        });
      }
    }

    // ── CASO: Hay claimant(s) ──
    if (claimants.length > 0) {
      this.resolveClaimantsWithCallers(claimants, callers, activePlayers);
      return;
    }

    // ── CASO: Solo callers, sin claimants ──
    if (callers.length > 0) {
      this.resolveCallersOnly(callers, activePlayers, playersWithJuego);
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
    _activePlayers: Player[]
  ) {
    // 1. Determinar todos los ganadores con la regla única de comparación.
    // El bono se aplica antes de decidir si el pique debe dividirse.
    const claimantPlayers = claimants
      .map((id) => this.state.players.get(id))
      .filter((player): player is Player => Boolean(player));
    const winnerIds = resolveHandWinners(claimantPlayers, this.state.activeManoId);

    // 2. Todos los claimants: folded, revelar cartas
    for (const cid of claimants) {
      const p = this.state.players.get(cid);
      if (!p) continue;
      p.isFolded = true;
      p.passedWithJuego = true;
      p.revealedCards = p.cards;
      if (p.id === this.state.activeManoId) this.transferMano();
    }

    // Broadcast reveal para todos los claimants
    for (const cid of claimants) {
      const p = this.state.players.get(cid);
      if (p) {
        this.broadcast("pique-fold-reveal", {
          playerId: cid,
          llevaJuego: true,
          cards: p.cards,
        });
      }
    }

    if (callers.length === 0) {
      const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
        .filter(p => !p.isFolded && p.connected);
      this.startApuesta4PiqueShowdown(claimants, winnerIds, remaining.length <= 1 ? "CLEANUP" : "DESCARTE");
      return;
    }

    this.startApuesta4PiqueShowdown(claimants, winnerIds, "REOPEN_BETTING", callers);
    return;

    // 5. Sin callers: verificar cuántos quedan
    const remaining = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);

    if (remaining.length <= 1) {
      // Solo 1 jugador (o 0) → devolver apuesta sin rake, nueva ronda
      if (remaining.length === 1 && this.state.pot > 0) {
        const soloPlayer = remaining[0];
        soloPlayer.chips += this.state.pot;
        console.log(`[MesaRoom] Devolviendo $${this.state.pot} a ${soloPlayer.nickname} — sin oponentes (sin rake)`);
        if (soloPlayer.supabaseUserId) {
          SupabaseService.awardPot(soloPlayer.supabaseUserId, this.state.pot, 0, this.currentGameId, undefined, {
            operationId: `refund-solo-no-opponents-${this.currentGameId}-${soloPlayer.id}`,
          }).catch(console.error);
        }
        this.state.lastAction = `${soloPlayer.nickname} recupera su apuesta ($${(this.state.pot / 100).toLocaleString()})`;
        this.state.pot = 0;
      }
      this.clock.setTimeout(() => {
        this.cleanupRound();
      }, 3000);
      return;
    }

    // 6. 2+ jugadores → DESCARTE
    this.startPhaseDescarte();
  }

  /**
   * Resuelve cuando nadie reclamó juego pero hay jugadores que apostaron (callers).
   * Si el caller tiene juego → gana el pique implícitamente.
   * Devuelve el exceso de apuesta sobre minPique SIN rake.
   */
  private async resolveCallersOnly(
    callers: { playerId: string; amount: number }[],
    _activePlayers: Player[],
    _playersWithJuego: Player[]
  ) {
    const mainCaller = callers[0];
    const callerPlayer = this.state.players.get(mainCaller.playerId);
    if (!callerPlayer) {
      this.resolvePiqueAfterApuesta4();
      this.startPhaseDescarte();
      return;
    }

    // Toda respuesta Igualar se registra antes de tocar la memoria de la sala.
    // Esto evita que la validación de juego cree fichas que no existen en ledger.
    const appliedCallers = await this.collectValidationCallerContributions(callers);
    const actualMainBet = appliedCallers.get(mainCaller.playerId) ?? 0;
    if (actualMainBet <= 0) {
      this.resolvePiqueAfterApuesta4();
      this.startPhaseDescarte();
      return;
    }

    // Verificar si el caller tiene juego
    const callerHand = evaluateHand(callerPlayer.cards);
    const callerHasJuego = callerHand.type !== 'NINGUNA';

    if (!callerHasJuego) {
      // Caller no tiene juego → solo apostó, reabrir ronda normalmente
      this.applyCallersAndReopenBetting(callers);
      return;
    }

    // ── CASO B: Caller tiene juego y es el único que fue ──
    // Gana el pique implícitamente
    if (this.state.piquePot > 0) {
      this.awardPiqueToContestant(mainCaller.playerId);
    }

    // Devolver exceso sobre minPique SIN rake
    const excessBet = Math.max(0, actualMainBet - this.state.minPique);

    // Devolver exceso al caller SIN rake
    if (excessBet > 0) {
      callerPlayer.chips += excessBet;
      callerPlayer.roundBet -= excessBet;
      callerPlayer.totalMainBet -= excessBet;
      this.state.pot = Math.max(0, this.state.pot - excessBet);
      console.log(`[MesaRoom] ${callerPlayer.nickname} recupera exceso: $${excessBet} (sin rake)`);
    }

    // Ir a PIQUE_REVEAL para que el caller decida mostrar/ocultar cartas
    this.juegoValidationEffectiveBet = mainCaller.amount - excessBet; // = minPique
    this.juegoValidationCallerId = mainCaller.playerId;

    this.pendingPiqueWinnerId = mainCaller.playerId;
    this.phaseBeforePiqueReveal = "APUESTA_4_CARTAS";

    callerPlayer.revealedCards = callerPlayer.cards;
    this.state.phase = "PIQUE_REVEAL";
    this.state.turnPlayerId = mainCaller.playerId;

    this.broadcast("pique-fold-reveal", {
      playerId: mainCaller.playerId,
      llevaJuego: true,
      cards: callerPlayer.cards,
    });
  }

  /**
   * Aplica las apuestas de los callers y reabre la ronda de apuestas.
   * Los jugadores que no igualaron deberán actuar (igualar, subir o pasar).
   */
  private async applyCallersAndReopenBetting(callers: { playerId: string; amount: number }[]) {
    this.state.phase = "APUESTA_4_CARTAS";
    await this.collectValidationCallerContributions(callers);

    // Reabrir ronda: los que no han actuado o no igualaron deben hacerlo
    // Empezar desde La Mano para mantener orden correcto
    this.state.turnPlayerId = this.state.activeManoId;
    this.advanceTurnBetting(this.state.activeManoId, () => this.resolveAndStartDescarte());
  }

  private async collectValidationCallerContributions(
    callers: { playerId: string; amount: number }[],
  ): Promise<Map<string, number>> {
    const applied = new Map<string, number>();
    for (const caller of callers) {
      const player = this.state.players.get(caller.playerId);
      if (!player || player.chips <= 0) continue;

      const actualBet = Math.min(caller.amount, player.chips);
      if (actualBet <= 0) continue;

      if (player.supabaseUserId) {
        this.ledgerWritesInFlight += 1;
        let result: Awaited<ReturnType<typeof SupabaseService.recordBet>>;
        try {
          result = await SupabaseService.recordBet(
            player.supabaseUserId,
            actualBet,
            this.currentGameId,
            undefined,
            {
              roomId: this.roomId,
              tableName: this.metadata?.tableName,
              phase: 'JUEGO_VALIDACION',
              operationId: `validation-call-${this.currentGameId}-${player.id}`,
            },
          );
        } finally {
          this.ledgerWritesInFlight -= 1;
        }
        if (!result.success) {
          this.clientMap.get(player.id)?.send('error', { message: 'No se pudo registrar tu apuesta. Intenta de nuevo.' });
          continue;
        }
      }

      player.chips -= actualBet;
      player.roundBet += actualBet;
      player.totalMainBet += actualBet;
      this.state.pot += actualBet;
      player.hasActed = true;
      if (player.roundBet > this.state.currentMaxBet) {
        this.state.currentMaxBet = player.roundBet;
        this.state.highestBetPlayerId = player.id;
      }
      applied.set(player.id, actualBet);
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

  /** Paga el pique al ganador con 5% rake. */
  public awardPiqueToContestant(winnerId: string) {
    const winner = this.state.players.get(winnerId);
    if (!winner || this.state.piquePot <= 0) return;

    const piqueRake = Math.ceil(this.state.piquePot * 0.05 / 100) * 100;
    const piquePayout = this.state.piquePot - piqueRake;
    winner.chips += piquePayout;
    console.log(`[MesaRoom] ${winner.nickname} gana el pique (APUESTA_4_CARTAS): $${piquePayout} (Rake: $${piqueRake})`);
    this.state.lastAction = `¡${winner.nickname} gana el Pique! (+$${(piquePayout / 100).toLocaleString()})`;

    if (winner.supabaseUserId) {
      SupabaseService.awardPot(winner.supabaseUserId, piquePayout, piqueRake, this.currentGameId, undefined, {
        operationId: `pique-apuesta4-${this.currentGameId}-${winnerId}`,
      }).catch(console.error);
    }
    this.recordEvent({ event: 'pique_won_apuesta4', winner: winnerId, piquePot: this.state.piquePot, payout: piquePayout, rake: piqueRake, time: Date.now(), rng_state: this.getRngState() });
    this.state.piquePot = 0;
  }

  public awardSplitPiqueToContestants(winnerIds: string[]) {
    if (winnerIds.length === 0 || this.state.piquePot <= 0) return;

    const totalPique = this.state.piquePot;
    const orderedWinnerIds = [...winnerIds].sort((left, right) => {
      const leftSeat = this.seatOrder.indexOf(left);
      const rightSeat = this.seatOrder.indexOf(right);
      return (leftSeat === -1 ? Number.MAX_SAFE_INTEGER : leftSeat)
        - (rightSeat === -1 ? Number.MAX_SAFE_INTEGER : rightSeat);
    });
    const totalRake = Math.ceil(totalPique * 0.05 / 100) * 100;
    const payoutShares = splitAmount(totalPique - totalRake, orderedWinnerIds);
    const rakeShares = splitAmount(totalRake, orderedWinnerIds);
    let paidOut = 0;
    const winnerNicknames: string[] = [];

    for (let index = 0; index < orderedWinnerIds.length; index++) {
      const winnerId = orderedWinnerIds[index];
      const winner = this.state.players.get(winnerId);
      if (!winner) continue;

      const piquePayout = payoutShares[index]?.amount ?? 0;
      const piqueRake = rakeShares[index]?.amount ?? 0;
      winner.chips += piquePayout;
      paidOut += piquePayout;
      winnerNicknames.push(winner.nickname);

      if (winner.supabaseUserId) {
        SupabaseService.awardPot(winner.supabaseUserId, piquePayout, piqueRake, this.currentGameId, undefined, {
          operationId: `pique-split-${this.currentGameId}-${winnerId}`,
        }).catch(console.error);
      }

      this.recordEvent({
        event: 'pique_split_apuesta4',
        winner: winnerId,
        piquePot: totalPique,
        payout: piquePayout,
        rake: piqueRake,
        winners: orderedWinnerIds,
        time: Date.now(),
        rng_state: this.getRngState(),
      });
    }

    this.state.lastAction = `¡Pique dividido entre ${winnerNicknames.join(' y ')}! (+$${(paidOut / 100).toLocaleString()})`;
    this.state.piquePot = 0;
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
  public getNextPhaseCallback(phase: string): () => void {
    if (phase === "APUESTA_4_CARTAS") return () => this.resolveAndStartDescarte();
    const nextId = MesaRoom.NEXT_PHASE_TRANSITIONS[phase] ?? "SHOWDOWN";
    return () => { enterPhase(this, nextId); };
  }

  /**
   *  - no se botó, no está restiado, está conectado
   *  - Y no ha actuado aún O su apuesta de ronda es menor que la máxima (ronda reabierta por raise)
   */
  public advanceTurnBetting(startFromId?: string, nextPhaseCallback?: () => void) {
    // Si solo queda 1 jugador activo (no folded), ir directo a showdown o siguiente fase
    const activePlayers = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);
    if (activePlayers.length <= 1) {
      // Devolver apuesta no igualada antes de avanzar
      this.refundUncalledBet();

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
      if (nextPhaseCallback) nextPhaseCallback();
      else this.startPhase6Showdown();
      return;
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
      if (p && p.connected && !p.isFolded && !p.isAllIn && !p.passedWithJuego && !p.declinedGuerraJuegoBet &&
          (!p.hasActed || p.roundBet < this.state.currentMaxBet)) {
        this.state.turnPlayerId = id;
        this.startTurnTimer();
        return;
      }
    }
    // Nadie más necesita actuar — verificar apuesta no igualada

    this.refundUncalledBet();
    {
      const remainingAfterRefund = Array.from(this.state.players.values() as IterableIterator<Player>)
        .filter(p => !p.isFolded && p.connected);
      if (remainingAfterRefund.length === 0) {
        this.clearTurnTimer();
        this.endHandEarlyAfterFoldOut();
        return;
      }
    }
    this.clearTurnTimer();
    if (nextPhaseCallback) nextPhaseCallback();
    else this.startPhase6Showdown();
  }

  public advanceTurnPhaseDescarte(startFromId?: string) {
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
      if (p && p.connected && !p.isFolded && !p.hasActed) {
        this.state.turnPlayerId = id;
        this.startTurnTimer();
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
    const activePlayers = Array.from(this.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected && !p.isWaiting);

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
      if (p && p.connected && !p.isFolded && !p.hasActed && !p.isWaiting) {
        this.state.turnPlayerId = id;
        this.startTurnTimer();
        return;
      }
    }

    this.clearTurnTimer();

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
      // 1 player with juego → fold the rest (standard showdown win)
      for (const p of withoutJuego) {
        p.isFolded = true;
        if (p.id === this.state.activeManoId) this.transferMano();
      }
      this.forcedShowdownRevealWinnerId = withJuego[0].id;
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
    showdownPhase.enter(this);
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

    if (unallocatedPot > 0 && activePlayers.length > 0) {
      sidePots.push({
        amount: unallocatedPot,
        eligiblePlayerIds: activePlayers.map(player => player.id),
      });
    }

    return sidePots;
  }

  /**
   * Persists payout, replay, and stats to Supabase immediately when the winner is determined.
   * Called from startPhase6Showdown — does NOT transition to LOBBY.
   */
  public persistShowdownResults(
    overallWinnerId: string,
    potWinners: { winnerId: string; potAmount: number; payout: number; rake: number }[],
    totalPayout: number,
    totalRake: number,
    activePlayers: Player[]
  ) {
    const winner = this.state.players.get(overallWinnerId);
    if (!winner) return;

    const totalPot = this.state.pot + this.state.piquePot;
    // Also award pique pot to overall winner
    const piqueRake = Math.ceil(this.state.piquePot * 0.05 / 100) * 100;
    const piquePayout = this.state.piquePot - piqueRake;
    if (piquePayout > 0) {
      winner.chips += piquePayout;
      totalPayout += piquePayout;
      totalRake += piqueRake;
    }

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
    // Add pique pot to overall winner
    if (piquePayout > 0) {
      const existing = winnerPayouts.get(overallWinnerId) || { payout: 0, rake: 0 };
      existing.payout += piquePayout;
      existing.rake += piqueRake;
      winnerPayouts.set(overallWinnerId, existing);
    }

    const settlementGameId = this.currentGameId;
    for (const [wId, { payout, rake }] of winnerPayouts) {
      const w = this.state.players.get(wId);
      if (w?.supabaseUserId) {
        SupabaseService.awardPot(w.supabaseUserId, payout, rake, this.currentGameId, undefined, {
          roomId: this.roomId,
          tableName: (this as any).metadata?.tableName || 'Mesa VIP',
          operationId: `showdown-${this.currentGameId}-${wId}`,
          playersPresent: playersSnapshot.map(p => ({ odisplayName: p.nickname }))
        }).then(result => {
          if (!result.success) {
            if (this.currentGameId === settlementGameId) {
              const currentWinner = this.state.players.get(wId);
              if (currentWinner) currentWinner.chips = Math.max(0, currentWinner.chips - payout);
            }
            AlertService.settlementFailed(w.nickname, w.supabaseUserId, this.currentGameId, result.error || 'unknown', this.roomId);
          }
        }).catch(console.error);
      }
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
      const isWinner = winnerPayouts.has(p.id);
      const wp = winnerPayouts.get(p.id);
      const playerPayout = isWinner ? (wp?.payout || 0) : -p.totalMainBet;
      const playerRake = isWinner ? (wp?.rake || 0) : 0;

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

/**
   * Limpieza centralizada de fin de ronda (M2).
   * Se llama desde TODOS los caminos de finalización: showdown, early fold, refund, etc.
   * Resetea pots, cartas, flags, rota La Mano y promueve espectadores.
   */
  public cleanupRound() {
    this.clearTurnTimer();
    this.clearShowdownAutoTimer();
    this.pendingPiqueWinnerId = "";
    this.pendingPiqueWinnerIds = [];
    this.pendingPiqueContestantIds = [];
    this.pendingPiqueContinuation = "DESCARTE";
    this.pendingPiqueReopenCallers = [];
    this.forcedShowdownRevealWinnerId = "";
    this.apuesta4OriginalManoId = "";

    Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => {
      p.isReady = false;
      p.revealedCards = "";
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
    const winner = this.state.players.get(winnerId);
    if (!winner) return;

    const totalPot = this.state.pot + this.state.piquePot;
    const potRake = Math.ceil(this.state.pot * 0.05 / 100) * 100;
    const piqueRake = Math.ceil(this.state.piquePot * 0.05 / 100) * 100;
    const potPayout = this.state.pot - potRake;
    const piquePayout = this.state.piquePot - piqueRake;
    const rake = potRake + piqueRake;
    const payout = potPayout + piquePayout;

    winner.chips += payout;
    console.log(`[MesaRoom] Ganador único: ${winner.nickname} ganó $${payout} (Rake: $${rake})`);

    this.recordEvent({ event: 'end', winner: winnerId, pot: totalPot, payout, rake, time: Date.now(), rng_state: this.getRngState() });

    const playersSnapshot = this.getPlayers().map(p => ({
      userId: p.supabaseUserId || p.id,
      sessionId: p.id,
      nickname: p.nickname,
      cards: p.cards,
      chips: p.chips
    }));

    if (winner.supabaseUserId) {
      const settlementGameId = this.currentGameId;
      SupabaseService.awardPot(winner.supabaseUserId, payout, rake, this.currentGameId, undefined, {
        roomId: this.roomId,
        tableName: (this as any).metadata?.tableName || 'Mesa VIP',
        operationId: `showdown-single-${this.currentGameId}-${winner.id}`,
        playersPresent: playersSnapshot.map(p => ({ odisplayName: p.nickname }))
      }).then(result => {
        if (!result.success) {
          if (this.currentGameId === settlementGameId) {
            winner.chips = Math.max(0, winner.chips - payout);
          }
          AlertService.settlementFailed(winner.nickname, winner.supabaseUserId, this.currentGameId, result.error || 'unknown', this.roomId);
        }
      }).catch(console.error);
    }

    const potBreakdown = { totalPot, mainPot: this.state.pot, piquePot: this.state.piquePot, payout, rake };
    const finalHands: Record<string, any> = {};
    this.getPlayers().forEach(p => {
      if (p.cards) {
        const hand = evaluateHand(p.cards);
        finalHands[p.supabaseUserId || p.id] = { cards: p.cards, handType: hand.type, handPoints: hand.points, nickname: p.nickname };
      }
    });
    const adminTimeline = [...this.currentTimeline];
    const playerTimeline = this.currentTimeline.map(({ rng_state, ...event }) => event);
    SupabaseService.saveReplay(this.currentGameId, this.state.lastSeed, playerTimeline, playersSnapshot, adminTimeline, potBreakdown, finalHands, this.roomId, this.metadata?.tableName || 'Mesa VIP', this.snapshotBuilder.build()).catch(console.error);

    // Update stats
    this.getPlayers().forEach(p => {
      const isWinner = p.id === winner.id;
      const playerPayout = isWinner ? payout : -p.totalMainBet;
      const playerRake = isWinner ? rake : 0;
      let specialPlay: string | null = null;
      if (p.cards) {
        const pHand = evaluateHand(p.cards);
        const typeLower = pHand.type.toLowerCase();
        if (['primera', 'chivo', 'segunda'].includes(typeLower)) specialPlay = typeLower;
      }
      if (p.supabaseUserId) {
        SupabaseService.updatePlayerStats(p.supabaseUserId, isWinner, playerPayout, playerRake, specialPlay).catch(console.error);
      }
    });

    Array.from(this.state.players.values() as IterableIterator<Player>).forEach(p => p.isReady = false);
    this.cleanupRound();
  }

  public endRound() {
    console.log(`[MesaRoom] Fin de la ronda (Showdown/Muck finalizado).`);
    this.clock.setTimeout(() => {
      this.restartLobby();
    }, 5000); // 5s to see winners
  }

  public restartLobby() {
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
    const winner = Array.from(this.state.players.values() as IterableIterator<Player>).find(p => !p.isFolded && p.connected);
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
      if (p && p.connected && !p.isFolded) {
        this.state.activeManoId = id;
        return;
      }
    }
  }

  /**
   * Reembolsa todas las apuestas activas (pot + piquePot) a los jugadores
   * que contribuyeron, cuando la mano se cancela por desconexión masiva.
   * Usa totalMainBet como registro de contribución para el pot principal.
   * Devuelve la sala a LOBBY después del reembolso.
   */
  public refundAllActiveBets() {
    console.log(`[MesaRoom] Reembolsando todas las apuestas activas (desconexión masiva o sin jugadores conectados)`);

    const tableName = (this as any).metadata?.tableName || 'Mesa VIP';

    // Reembolsar contribuciones al pot principal (totalMainBet)
    for (const [, player] of this.state.players) {
      const p = player as Player;
      if (!p.supabaseUserId || p.totalMainBet <= 0) continue;
      console.log(`[MesaRoom] Refunding pot: ${p.nickname}: $${p.totalMainBet}`);
      p.chips += p.totalMainBet;
      void Promise.resolve(
        SupabaseService.refundPlayer(
          p.supabaseUserId,
          p.totalMainBet,
          this.currentGameId,
          { roomId: this.roomId, tableName, reason: 'Reembolso: mano cancelada (sin jugadores conectados)' },
        ),
      ).catch(err => AlertService.refundFailed(p.supabaseUserId, p.totalMainBet, this.currentGameId, String(err), this.roomId));
    }

    // Reembolsar piquePot: distribuir entre los jugadores que contribuyeron
    // (no tenemos tracking individual de quién puso qué en el pique, pero los
    // que no están folded contribuyeron. Distribuir proporcionalmente.)
    if (this.state.piquePot > 0) {
      const piqueContributors = Array.from(this.state.players.values() as IterableIterator<Player>)
        .filter(p => !p.isFolded && p.supabaseUserId);
      if (piqueContributors.length > 0) {
        const share = Math.floor(this.state.piquePot / piqueContributors.length);
        const remainder = this.state.piquePot - (share * piqueContributors.length);
        piqueContributors.forEach((p, i) => {
          const refundAmount = share + (i === 0 ? remainder : 0);
          if (refundAmount > 0) {
            p.chips += refundAmount;
            void Promise.resolve(
              SupabaseService.refundPlayer(
                p.supabaseUserId,
                refundAmount,
                this.currentGameId,
                { roomId: this.roomId, tableName, reason: 'Reembolso pique: mano cancelada (sin jugadores conectados)' },
              ),
            ).catch(err => AlertService.refundFailed(p.supabaseUserId, refundAmount, this.currentGameId, String(err), this.roomId));
          }
        });
      }
    }

    this.state.pot = 0;
    this.state.piquePot = 0;
    this.state.turnPlayerId = "";
    this.state.activeManoId = "";
    this.state.showdownTimer = 0;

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
    if (client && player) {
      const cards = player.cards ? player.cards.split(',').filter(Boolean) : [];
      client.send("private-cards", cards);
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

  onDispose() {
    this.roomDisposed = true;
    clearTimeout(this.leaseTimer);
    this.leaseRequest?.abort();
    clearWaitingRoomTimers(this);
    // ── Settlement: refund unsettled bets if a game was in progress ──
    const activeRestoredHand = this.restoredGameId === this.currentGameId && this.state.phase !== 'LOBBY';
    if (activeRestoredHand && !this.discardRecoveryReplacementWithoutRefund && !this.financialReviewLocked) {
      void AlertService.recoveryManualReview(this.currentGameId, this.roomId).catch(() => undefined);
    }
    if (!activeRestoredHand && !this.financialReviewLocked && !this.discardRecoveryReplacementWithoutRefund && this.state.phase !== "LOBBY") {
      console.log(`[MesaRoom] Room disposing during active game (phase: ${this.state.phase}). Refunding unsettled bets...`);
      const tableName = (this as any).metadata?.tableName || 'Mesa VIP';
      for (const [sessionId, player] of this.state.players) {
        const p = player as Player;
        if (!p.supabaseUserId || p.totalMainBet <= 0) continue;
        console.log(`[MesaRoom] Refunding ${p.nickname}: $${p.totalMainBet} (totalMainBet)`);
        void Promise.resolve(
          SupabaseService.refundPlayer(
            p.supabaseUserId,
            p.totalMainBet,
            this.currentGameId,
            { roomId: this.roomId, tableName, reason: 'Reembolso por cierre de sala en partida activa' },
          ),
        ).catch(err => AlertService.refundFailed(p.supabaseUserId, p.totalMainBet, this.currentGameId, String(err), this.roomId));
      }
      // Refund pique pot contributions (tracked via piquePot but not via totalMainBet in some phases)
      // piquePot is separate from main pot — if players contributed to pique but it wasn't settled
      // those amounts were already debited via recordBet but not awarded via awardPot
      // The piquePot contributions ARE included in totalMainBet only for ante-phase;
      // for pique phase they are separate bets. We need to track who contributed what.
      // For simplicity, if there's remaining piquePot we distribute it back proportionally.
      // However, pique bets go through recordBet() too, so they are already debited.
      // The totalMainBet does NOT include pique contributions (pique goes to piquePot, not pot).
      // We'll refund the piquePot to connected non-folded players proportionally.
      if (this.state.piquePot > 0) {
        const piqueContributors = this.getPlayers()
          .filter((p) => Boolean(p.supabaseUserId) && !p.isFolded && p.connected);
        if (piqueContributors.length > 0) {
          const share = Math.floor(this.state.piquePot / piqueContributors.length);
          const remainder = this.state.piquePot - (share * piqueContributors.length);
          piqueContributors.forEach((p, i) => {
            const refundAmount = share + (i === 0 ? remainder : 0);
            if (refundAmount > 0) {
              void Promise.resolve(
                SupabaseService.refundPlayer(
                  p.supabaseUserId,
                  refundAmount,
                  this.currentGameId,
                  { roomId: this.roomId, tableName, reason: 'Reembolso de pique por cierre de sala' },
                ),
              ).catch(err => AlertService.refundFailed(p.supabaseUserId, refundAmount, this.currentGameId, String(err), this.roomId));
            }
          });
        }
      }
    }

    // Cleanup Redis subscriber when room is destroyed
    if (this.redisSub) {
      this.redisSub.unsubscribe("session_kick").catch(() => {});
      this.redisSub.unsubscribe(WALLET_CREDIT_CHANNEL).catch(() => {});
      this.redisSub.disconnect();
      this.redisSub = undefined;
    }
    void releaseAllTableSeats(this);
  }

  // ──────────────────────────────────────────────────────────────────
  // Replay v2 — captura de eventos + frames para reconstruccion visual
  // ──────────────────────────────────────────────────────────────────

  /**
   * Empuja un evento al timeline y captura un frame con el estado actual.
   * Sustituye el uso directo de `this.currentTimeline.push(...)`.
   */
  public recordEvent(event: any): void {
    this.currentTimeline.push(event);
    const hint = this.deriveHint(event);
    this.snapshotBuilder.captureFrame(
      this.state as unknown as StateLike,
      this.currentTimeline.length - 1,
      hint,
    );
    this.persistRecoveryCheckpoint();
  }

  /**
   * Conserva el estado privado necesario para reanudar una mano después de un
   * crash. El checkpoint queda bajo RLS de service_role y nunca se comparte
   * con el panel admin ni con clientes que no pertenezcan al roster original.
   */
  public async persistRecoveryCheckpoint(): Promise<boolean> {
    if (!isRecoverableGamePhase(this.state.phase) || !this.recoveryGameSessionReady) return false;
    const rosterUserIds = this.recoveryRosterUserIds;

    if (rosterUserIds.length === 0 || new Set(rosterUserIds).size !== rosterUserIds.length) return false;

    const privateState = this.captureCheckpointPayload();
    const stateHash = crypto.createHash("sha256").update(stableJson(privateState)).digest("hex");
    const checkpointVersion = ++this.recoveryCheckpointVersion;
    const gameId = this.currentGameId;

    const saveRecoveryCheckpoint = SupabaseService.saveRecoveryCheckpoint;
    if (typeof saveRecoveryCheckpoint !== "function") return false;

    this.recoveryCheckpointQueue = this.recoveryCheckpointQueue
      .catch(() => undefined)
      .then(async () => {
        const result = await saveRecoveryCheckpoint({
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
      }).catch(() => false);
    return this.recoveryCheckpointQueue;
  }

  private captureCheckpointPayload(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(this.createRecoverySnapshot())) as Record<string, unknown>;
  }

  /** Llamado desde la cola de acciones, después de avanzar el turno, nunca desde recordEvent. */
  public async recordCompletedRecoveryTurn(gameId: string, oldTurn: string, oldTimelineLength: number): Promise<void> {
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
    return {
      version: 1,
      gameState: {
        phase: this.state.phase,
        dealerId: this.state.dealerId,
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
      players: this.getPlayerEntries().map(([sessionId, player]) => ({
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
        },
      })),
      deck: [...this.deck],
      seatOrder: [...this.seatOrder],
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
