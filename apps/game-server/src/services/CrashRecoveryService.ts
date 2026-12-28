import { isPlayableRecoverySnapshot } from '../rooms/core/RecoverySnapshot';
import { matchMaker } from "colyseus";
import { createHash, randomUUID } from "node:crypto";
import { AlertService } from "./AlertService";
import type { LoadedSuccessorDiscard, PreparedRecoverySuccessor, RecoveredDiscardCommand, RecoveredReplacementsCommand, RecoverySuccessorInput, SuccessorCheck } from "./RecoverySuccessor";
import { isRecoverableGamePhase, stableJson, type RecoveryRoomContext } from "./RecoveryPolicy";
import { IncompleteRecoveryBatch, bindLeaseRenewal, bindRecoveryExpiration, bindReplacementLifecycle, continueIncident, coordinateDeadline, coordinateExpiration, coordinateGuardedExpiration, coordinateLeaseAttempt, createDeferredReviewCleanup, discardTrackedReplacement, runReplacementLifecycle, type ReplacementQuarantine } from "./RecoveryCoordination";
import {
  markRecoveryDegraded,
  markRecoveryHealthy,
  recoveryObserver,
  type RecoveryObserver,
} from "./RecoveryObservability";
import {
  SupabaseService,
  type PendingRecoveryCheckpoint,
  type RecoveryClaimInput,
  type RecoveredRoomMappingInput,
  type RecoveryIncidentInput,
} from "./SupabaseService";

export interface CrashRecoveryDependencies {
  checkGameRecovery?: typeof SupabaseService.checkGameRecovery;
  expireVerifiedGame?: typeof SupabaseService.expireVerifiedGame;
  reopenExpiredRecoveredGames?: typeof SupabaseService.reopenExpiredRecoveredGames;
  applyRecoveredDiscard?: (cmd: RecoveredDiscardCommand) => Promise<boolean>;
  applyNextRecoveredDiscard?: (cmd: RecoveredDiscardCommand) => Promise<boolean>;
  dealRecoveredReplacements?: (cmd: RecoveredReplacementsCommand) => Promise<boolean>;
  materializeSuccessorDiscards?: () => Promise<number>;
  loadSuccessorDiscard?: (input: RecoverySuccessorInput) => Promise<LoadedSuccessorDiscard | null>;
  claimRecoverySuccessor?: (input: RecoverySuccessorInput) => Promise<PreparedRecoverySuccessor | null>;
  acceptSuccessorCheck?: (input: SuccessorCheck, witness?: {connected: string[]; canonical: string}) => Promise<boolean>;
  reserveExpiredResumedReviews?: (reviewerId: string) => Promise<number>;
  loadPendingRecoveryCheckpoints: () => Promise<PendingRecoveryCheckpoint[]>;
  // Un resultado negativo solo es válido con evidencia durable del checkpoint
  // y exclusión de operaciones concurrentes; una consulta aislada no basta.
  hasUnresolvedFinancialOperation: (gameId: string) => Promise<{ success: boolean; unresolved?: boolean; error?: string }>;
  createRecoveryIncident: (input: RecoveryIncidentInput) => Promise<{ success: boolean; recoveryDeadlineAt?: Date; error?: string }>;
  claimRecoveryIncident: (input: RecoveryClaimInput) => Promise<{ claimed: boolean; fence?: number; error?: string }>;
  saveRecoveredRoomMapping: (input: RecoveredRoomMappingInput) => Promise<{ success: boolean; error?: string }>;
  renewRecoveredRoomMappingLease: (input: RecoveredRoomMappingInput) => Promise<{ renewed: boolean; inactive?: boolean; error?: string }>;
  createReplacementRoom: (options: {
    recovery: Record<string, unknown>;
    recoveryContext: RecoveryRoomContext;
  }) => Promise<{ roomId: string }>;
  disposeReplacementRoom: (roomId: string) => Promise<void>;
  deriveRecoveryRefunds: (gameId: string) => Promise<{ success: boolean; refunds?: Array<{ userId: string; amountCents: number }>; error?: string }>;
  expireRecoveryIncidentAndRefund: (input: { gameId: string; refunds: Array<{ userId: string; amountCents: number; operationId: string }> }) => Promise<{ success: boolean; status?: string; error?: string }>;
  markRecoveryIncidentManualReview: (input: { gameId: string; reason: string }) => Promise<{ success: boolean; status?: string; updated?: boolean; error?: string }>;
  emitRecoveryManualReviewAlert: (input: { gameId?: string; roomId?: string; reason: string }) => Promise<void>;
  emitRecoveryInfrastructureAlert: (input: { event: "checkpoint_load_failed" | "replacement_retry"; gameId?: string; roomId?: string; reason: string }) => Promise<void>;
  schedule: (callback: () => Promise<void>, delayMs: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
  now: () => Date;
}

function isRecoverableCheckpoint(
  checkpoint: PendingRecoveryCheckpoint,
): boolean {
  return (
    isIntegrityCheckedCheckpoint(checkpoint)
    && isRecoverableGamePhase(checkpointPhase(checkpoint))
  );
}

function isIntegrityCheckedCheckpoint(checkpoint: PendingRecoveryCheckpoint): boolean {
  return (
    hasRecoveryIdentifiers(checkpoint)
    && Number.isSafeInteger(checkpoint.checkpointVersion)
    && checkpoint.checkpointVersion > 0
    && hasNonEmptyString(checkpoint.stateHash)
    && typeof checkpoint.privateState === "object"
    && checkpoint.privateState !== null
    && !Array.isArray(checkpoint.privateState)
    && createHash("sha256").update(stableJson(checkpoint.privateState)).digest("hex") === checkpoint.stateHash
    && Array.isArray(checkpoint.rosterUserIds)
    && checkpoint.rosterUserIds.length > 0
    && checkpoint.rosterUserIds.every(hasNonEmptyString)
    && new Set(checkpoint.rosterUserIds).size === checkpoint.rosterUserIds.length
  );
}

function isUnsupportedPhaseCheckpoint(checkpoint: PendingRecoveryCheckpoint): boolean {
  const phase = checkpointPhase(checkpoint);
  return isIntegrityCheckedCheckpoint(checkpoint) && typeof phase === "string" && !isRecoverableGamePhase(phase);
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasRecoveryIdentifiers(checkpoint: PendingRecoveryCheckpoint): boolean {
  return hasNonEmptyString(checkpoint.gameId) && hasNonEmptyString(checkpoint.roomId);
}

function checkpointPhase(checkpoint: PendingRecoveryCheckpoint): string | undefined {
  const privateState = checkpoint.privateState;
  if (typeof privateState !== "object" || privateState === null || Array.isArray(privateState)) {
    return undefined;
  }
  const gameState = (privateState as { gameState?: unknown }).gameState;
  if (typeof gameState !== "object" || gameState === null || Array.isArray(gameState)) {
    return undefined;
  }
  const phase = (gameState as { phase?: unknown }).phase;
  return typeof phase === "string" ? phase : undefined;
}

const defaultDependencies: CrashRecoveryDependencies = {
  applyRecoveredDiscard: cmd => SupabaseService.applyRecoveredDiscard(cmd),
  applyNextRecoveredDiscard: cmd => SupabaseService.applyNextRecoveredDiscard(cmd),
  dealRecoveredReplacements: cmd => SupabaseService.dealRecoveredReplacements(cmd),
  materializeSuccessorDiscards: () => SupabaseService.materializeSuccessorDiscards(),
  loadSuccessorDiscard: input => SupabaseService.loadSuccessorDiscard(input),
  claimRecoverySuccessor: input => SupabaseService.claimRecoverySuccessor(input),
  acceptSuccessorCheck: (input,witness) => SupabaseService.acceptSuccessorCheck(input,witness),
  reserveExpiredResumedReviews: reviewerId => SupabaseService.reserveExpiredResumedReviews(reviewerId),
  loadPendingRecoveryCheckpoints: () => SupabaseService.loadPendingRecoveryCheckpoints(),
  checkGameRecovery: checkpoint => SupabaseService.checkGameRecovery(checkpoint),
  expireVerifiedGame: checkpoint => SupabaseService.expireVerifiedGame(checkpoint),
  reopenExpiredRecoveredGames: () => SupabaseService.reopenExpiredRecoveredGames(),
  hasUnresolvedFinancialOperation: async () => ({ success: false, error: "No existe evidencia financiera suficiente para recuperar el checkpoint" }),
  createRecoveryIncident: (input) => SupabaseService.createRecoveryIncident(input),
  claimRecoveryIncident: (input) => SupabaseService.claimRecoveryIncident(input),
  saveRecoveredRoomMapping: (input) => SupabaseService.saveRecoveredRoomMapping(input),
  renewRecoveredRoomMappingLease: (input) => SupabaseService.renewRecoveredRoomMappingLease(input),
  async createReplacementRoom(options) {
    // Crear una sala sin reservar un asiento ficticio para el proceso.
    const reservation = await matchMaker.createRoom("mesa", options);
    return { roomId: reservation.roomId };
  },
  async disposeReplacementRoom(roomId) {
    await matchMaker.remoteRoomCall(roomId, "discardFailedRecoveryReplacement");
  },
  deriveRecoveryRefunds: (gameId) => SupabaseService.deriveRecoveryRefunds(gameId),
  expireRecoveryIncidentAndRefund: (input) => SupabaseService.expireRecoveryIncidentAndRefund(input),
  markRecoveryIncidentManualReview: (input) => SupabaseService.markRecoveryIncidentManualReview(input),
  emitRecoveryManualReviewAlert: async (input) => {
    if (input.gameId) await AlertService.recoveryManualReview(input.gameId, input.roomId);
  },
  emitRecoveryInfrastructureAlert: async (input) => {
    await AlertService.emitAsync({
      severity: "critical",
      category: "recovery_infrastructure",
      title: input.event === "checkpoint_load_failed"
        ? "No se pudieron cargar checkpoints de recuperación"
        : "Reintento de sala de recuperación",
      message: input.reason,
      game_id: input.gameId,
      room_id: input.roomId,
      metadata: { event: input.event, reason: input.reason },
    });
  },
  schedule: (callback, delayMs) => setTimeout(() => { void callback(); }, delayMs),
  cancelSchedule: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => new Date(),
};

/** Detecta checkpoints de juegos interrumpidos al iniciar el proceso. */
export class CrashRecoveryService {
  private readonly recoveryOwnerId = randomUUID();
  private readonly replacementRoomIds = new Map<string, string>();
  // Solo memoria: no constituye un registro durable ni prueba de ownership.
  private readonly quarantinedReplacements = new Map<string, Array<ReplacementQuarantine & { gameId: string; originalRoomId: string; ownerId: string }>>();
  private readonly deferredReviewCleanup = createDeferredReviewCleanup(async (gameId, roomId) => {
    if (this.replacementRoomIds.get(gameId) !== roomId) {
      // No se puede demostrar propiedad/fence de la sala antigua: conservar pendiente.
      throw new Error('No se puede verificar la identidad vigente del replacement pendiente');
    }
    await this.disposeReplacementRoom(gameId);
  });
  private checkpointLoadRetries = 0;
  private readonly replacementRetries = new Map<string, number>();
  private readonly leaseRenewalRetries = new Map<string, number>();
  private readonly manualReviewRetries = new Map<string, { attempt: number; cancel?: () => void }>();
  private readonly manualReviewInFlight = new Map<string, Promise<{ success: boolean; status?: string; error?: string }>>();
  private readonly cleanupRetries = new Map<string, { attempt: number; cancel?: () => void }>();
  private readonly cleanupInFlight = new Map<string, Promise<void>>();
  private readonly incidentRetries = new Map<string, { attempt: number; cancel?: () => void }>();
  private readonly incidentInFlight = new Map<string, Promise<{ success: boolean; recoveryDeadlineAt?: Date; error?: string }>>();
  private readonly scheduledTasks = new Set<() => void>();
  private stopped = false;
  private expiryScanStarted = false;

  constructor(
    private readonly dependencies: CrashRecoveryDependencies = defaultDependencies,
    private readonly observer: RecoveryObserver = recoveryObserver,
  ) {}

  /** Petición interna explícita; no registra una sala ni activa el juego. */
  async prepareRecoverySuccessor(input: Omit<RecoverySuccessorInput, 'ownerId'>): Promise<PreparedRecoverySuccessor | null> {
    if (this.stopped || !this.dependencies.claimRecoverySuccessor) throw new Error('Preparación de sucesor no disponible');
    const capture = await this.dependencies.claimRecoverySuccessor({ ...input, ownerId: this.recoveryOwnerId });
    if (this.stopped) throw new Error('Preparación de sucesor no disponible');
    return capture;
  }

  async loadSuccessorDiscard(request: Omit<RecoverySuccessorInput, 'ownerId'>): Promise<LoadedSuccessorDiscard | null> {
    if (this.stopped || !this.dependencies.loadSuccessorDiscard) throw new Error('Carga del descarte no disponible');
    const discard = await this.dependencies.loadSuccessorDiscard({ ...request, ownerId: this.recoveryOwnerId });
    if (this.stopped) throw new Error('Carga del descarte no disponible');
    return discard;
  }

  async applyRecoveredDiscard(cmd: Omit<RecoveredDiscardCommand,'ownerId'>): Promise<boolean> {
    if (this.stopped || !this.dependencies.applyRecoveredDiscard) throw new Error('Descarte no disponible');
    const accepted = await this.dependencies.applyRecoveredDiscard({...cmd, ownerId:this.recoveryOwnerId});
    if (this.stopped) throw new Error('No se confirmó el descarte');
    return accepted;
  }

  /** Descartes posteriores al de la Mano, en orden de asiento. */
  async applyNextRecoveredDiscard(cmd: Omit<RecoveredDiscardCommand,'ownerId'>): Promise<boolean> {
    if (this.stopped || !this.dependencies.applyNextRecoveredDiscard) throw new Error('Descarte no disponible');
    const accepted = await this.dependencies.applyNextRecoveredDiscard({...cmd, ownerId:this.recoveryOwnerId});
    if (this.stopped) throw new Error('No se confirmó el descarte');
    return accepted;
  }

  /** Reparto de reemplazos de la mano recuperada; no mueve dinero. */
  async dealRecoveredReplacements(cmd: Omit<RecoveredReplacementsCommand,'ownerId'>): Promise<boolean> {
    if (this.stopped || !this.dependencies.dealRecoveredReplacements) throw new Error('Reparto no disponible');
    const accepted = await this.dependencies.dealRecoveredReplacements({...cmd, ownerId:this.recoveryOwnerId});
    if (this.stopped) throw new Error('No se confirmó el reparto');
    return accepted;
  }

  async start(): Promise<Record<string, string>> {
    if (!this.expiryScanStarted && !this.stopped && (this.dependencies.reserveExpiredResumedReviews || this.dependencies.materializeSuccessorDiscards)) {
      this.expiryScanStarted = true;
      // Hacer visible una segunda caída antes de leer las capturas de arranque.
      if (this.dependencies.reopenExpiredRecoveredGames) await this.reopenExpiredGames();
      const [rooms] = await Promise.all([this.recoverPendingCheckpoints(), this.inspectExpiredResumedRooms(true)]);
      return rooms;
    }
    return this.recoverPendingCheckpoints();
  }

  /** Presencia en el instante del comando: solo se admiten transportes del servidor, nunca IDs del mensaje. */
  async acceptConnectedSuccessorCheck<C extends {sessionId:string}>(capture: PreparedRecoverySuccessor, room: {
    roomId:string; currentGameId:string; clients: {includes(client:C):boolean}; clientMap:{get(id:string):C|undefined};
    state:{players:Iterable<[string,{connected:boolean;supabaseUserId:string}]> & {get(id:string):{supabaseUserId:string}|undefined}};
  }, client: C, operationId: string): Promise<boolean> {
    if (this.stopped || !this.dependencies.acceptSuccessorCheck) throw new Error('Sucesor no disponible');
    const { gameId,roomId,fence,checkpointVersion,stateHash,privateState }=capture;
    if (roomId!==room.roomId || gameId!==room.currentGameId || room.clientMap.get(client.sessionId)!==client) return false;
    const connected: string[]=[];
    for (const [id,player] of room.state.players) {
      const live=room.clientMap.get(id);
      if (!player.connected || !live || live.sessionId!==id || !room.clients.includes(live)) return false;
      connected.push(player.supabaseUserId);
    }
    const roster=new Set(privateState.rosterUserIds);
    if (connected.length!==roster.size || new Set(connected).size!==roster.size || connected.some(id=>!roster.has(id))) return false;
    const actorId=room.state.players.get(client.sessionId)?.supabaseUserId;
    if (!actorId || privateState.players.find(p=>p.sessionId===privateState.gameState.turnPlayerId)?.serverState.supabaseUserId!==actorId) return false;
    return this.dependencies.acceptSuccessorCheck({gameId,roomId,fence,checkpointVersion,stateHash,ownerId:this.recoveryOwnerId,actorId,operationId},
      {connected,canonical:stableJson(privateState)});
  }

  /** Compatibilidad: un check sin presencia contemporánea no permite proyectar la fase. */
  async acceptSuccessorCheck(capture: PreparedRecoverySuccessor, actorId: string, operationId: string): Promise<boolean> {
    if (this.stopped || !this.dependencies.acceptSuccessorCheck) throw new Error('Sucesor no disponible');
    const {gameId,roomId,fence,checkpointVersion,stateHash} = capture;
    return this.dependencies.acceptSuccessorCheck({gameId,roomId,fence,checkpointVersion,stateHash,
      ownerId:this.recoveryOwnerId,actorId,operationId});
  }

  private async reopenExpiredGames(): Promise<number | null> {
    try {
      return await this.dependencies.reopenExpiredRecoveredGames?.() ?? 0;
    } catch {
      this.observer.record({level: 'error', event: 'checkpoint_load_failed', errCode: 'recovery_reopen_failed'});
      // El cambio a pendiente pudo confirmarse aunque se perdiera el acuse.
      return null;
    }
  }

  private async inspectExpiredResumedRooms(initial = false): Promise<void> {
    if (this.stopped) return;
    if (!initial && await this.reopenExpiredGames() !== 0) await this.recoverPendingCheckpoints(true);
    try {
      await this.dependencies.reserveExpiredResumedReviews?.(this.recoveryOwnerId);
    } catch {
      this.observer.record({ level: 'error', event: 'checkpoint_load_failed', errCode: 'resumed_lease_scan_failed' });
    }
    try {
      if (!this.stopped) await this.dependencies.materializeSuccessorDiscards?.();
    } catch {
      this.observer.record({ level: 'error', event: 'checkpoint_load_failed', errCode: 'successor_discard_materialization_failed' });
    } finally {
      this.scheduleTask(() => this.inspectExpiredResumedRooms(), 15_000);
    }
  }

  /** Cancela timers locales; no cancela ni espera operaciones externas en vuelo. */
  public stop(): void {
    this.stopped = true;
    for (const cancel of this.scheduledTasks) cancel();
    this.scheduledTasks.clear();
    this.manualReviewRetries.clear();
    this.cleanupRetries.clear();
    this.incidentRetries.clear();
    this.deferredReviewCleanup.clear();
  }

  private scheduleTask(callback: () => Promise<void>, delayMs: number): () => void {
    if (this.stopped) return () => {};
    let active = true;
    let handle: unknown;
    const cancel = () => {
      if (!active) return;
      active = false;
      this.scheduledTasks.delete(cancel);
      this.dependencies.cancelSchedule?.(handle);
    };
    this.scheduledTasks.add(cancel);
    handle = this.dependencies.schedule(async () => {
      if (!active || this.stopped) return;
      active = false;
      this.scheduledTasks.delete(cancel);
      await callback();
    }, delayMs);
    return cancel;
  }

  async recoverPendingCheckpoints(onlyOpened = false): Promise<Record<string, string>> {
    const recoveredRooms: Record<string, string> = {};
    if (this.stopped) return recoveredRooms;
    let checkpoints: PendingRecoveryCheckpoint[];
    try {
      checkpoints = await this.dependencies.loadPendingRecoveryCheckpoints();
      this.checkpointLoadRetries = 0;
      markRecoveryHealthy();
    } catch (error) {
      if (this.stopped) return recoveredRooms;
      const reason = "No se pudieron cargar los checkpoints de recuperación.";
      this.observer.record({ level: "error", event: "checkpoint_load_failed", errCode: "checkpoint_load_failed" });
      markRecoveryDegraded("checkpoint_load_failed");
      this.scheduleTask(
        () => this.recoverPendingCheckpoints(onlyOpened).then(() => undefined),
        this.retryDelay(this.checkpointLoadRetries++),
      );
      void Promise.resolve().then(() => this.dependencies.emitRecoveryInfrastructureAlert({ event: "checkpoint_load_failed", reason })).catch(() => {
        this.observer.record({ level: "error", event: "checkpoint_load_failed", errCode: "checkpoint_load_alert_failed" });
      });
      if (error instanceof IncompleteRecoveryBatch) {
        for (const { gameId, roomId } of error.affected) {
          void Promise.resolve().then(() => this.dependencies.emitRecoveryManualReviewAlert({ gameId, roomId, reason }))
            .catch(() => this.observer.record({ level: "error", event: "manual_review", gameId, roomId, errCode: "checkpoint_load_alert_failed" }));
        }
      }
      return recoveredRooms;
    }

    for (const checkpoint of checkpoints) {
      if (this.stopped) break;
      // Un barrido periódico nunca debe declarar caída otra mesa en juego.
      if (onlyOpened && (!checkpoint.recoveryDeadlineAt || checkpoint.recoveredRoomId)) continue;
      const context = {
        roomId: hasNonEmptyString(checkpoint.roomId) ? checkpoint.roomId : undefined,
        gameId: hasNonEmptyString(checkpoint.gameId) ? checkpoint.gameId : undefined,
        phase: checkpointPhase(checkpoint),
      };
      this.observer.record({ level: "info", event: "recovery_detected", ...context });

      if (isUnsupportedPhaseCheckpoint(checkpoint)) {
        const incident = await this.createIncidentWithRetry(checkpoint, {
          gameId: checkpoint.gameId,
          roomId: checkpoint.roomId,
          detectedAt: this.dependencies.now(),
          causeCode: "unsupported_phase",
        });
        if (incident.success) await this.continueOpenedIncident(checkpoint, 'unsupported_phase', incident.recoveryDeadlineAt);
        continue;
      }

      if (!isRecoverableCheckpoint(checkpoint)) {
        if (!hasRecoveryIdentifiers(checkpoint)) {
          await this.dependencies.emitRecoveryManualReviewAlert({
            gameId: hasNonEmptyString(checkpoint.gameId) ? checkpoint.gameId : undefined,
            roomId: hasNonEmptyString(checkpoint.roomId) ? checkpoint.roomId : undefined,
            reason: "Checkpoint inválido sin identificadores de juego o sala",
          });
          continue;
        }

        const incident = await this.createIncidentWithRetry(checkpoint, {
          gameId: checkpoint.gameId,
          roomId: checkpoint.roomId,
          detectedAt: this.dependencies.now(),
          causeCode: "invalid_checkpoint",
        });
        if (incident.success) {
          await this.continueOpenedIncident(checkpoint, 'invalid_checkpoint', incident.recoveryDeadlineAt);
        }
        continue;
      }

      const incident = await this.createIncidentWithRetry(checkpoint, {
        gameId: checkpoint.gameId,
        roomId: checkpoint.roomId,
        detectedAt: this.dependencies.now(),
        causeCode: "process_restart",
      });
      if (!incident.success) continue;

      const recoveredRoomId = await this.continueOpenedIncident(checkpoint, 'process_restart', incident.recoveryDeadlineAt);
      if (recoveredRoomId) recoveredRooms[checkpoint.roomId] = recoveredRoomId;
    }

    return recoveredRooms;
  }

  private async continueOpenedIncident(checkpoint: PendingRecoveryCheckpoint, cause: 'invalid_checkpoint' | 'unsupported_phase' | 'process_restart', deadline?: Date): Promise<string | undefined> {
    let recovery: (PendingRecoveryCheckpoint & { recoveryDeadlineAt: Date }) | undefined;
    return continueIncident(cause, {
      gate: async () => !this.stopped && await this.financialStateAllowsRecovery({ ...checkpoint, recoveryDeadlineAt: deadline ?? checkpoint.recoveryDeadlineAt }) && !this.stopped,
      invalid: async () => { if (!this.stopped) await this.markManualReview(checkpoint, 'Checkpoint inválido o no recuperable'); },
      deadline: async () => {
        if (this.stopped) return false;
        recovery = await this.scheduleOrExpireRecovery(checkpoint, deadline);
        return !!recovery && !this.stopped;
      },
      replacement: async () => !this.stopped && recovery ? this.createReplacement(recovery) : undefined,
    });
  }

  private async createIncidentWithRetry(checkpoint: PendingRecoveryCheckpoint, input: RecoveryIncidentInput): Promise<{ success: boolean; recoveryDeadlineAt?: Date; error?: string }> {
    if (this.stopped) return { success: false, error: "Servicio detenido" };
    const existing = this.incidentInFlight.get(checkpoint.gameId);
    if (existing) return existing;
    const operation = Promise.resolve().then(async () => {
      try { return await this.dependencies.createRecoveryIncident(input); }
      catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) }; }
    });
    this.incidentInFlight.set(checkpoint.gameId, operation);
    let result: { success: boolean; recoveryDeadlineAt?: Date; error?: string };
    try { result = await operation; } finally {
      if (this.incidentInFlight.get(checkpoint.gameId) === operation) this.incidentInFlight.delete(checkpoint.gameId);
    }
    if (result.success) {
      this.incidentRetries.get(checkpoint.gameId)?.cancel?.();
      this.incidentRetries.delete(checkpoint.gameId);
    } else if (!this.stopped) {
      const retry = this.incidentRetries.get(checkpoint.gameId) ?? { attempt: 0 };
      this.incidentRetries.set(checkpoint.gameId, retry);
      if (!retry.cancel) {
        retry.cancel = this.scheduleTask(async () => {
          if (this.incidentRetries.get(checkpoint.gameId) !== retry) return;
          retry.cancel = undefined;
          const next = await this.createIncidentWithRetry(checkpoint, input);
          if (next.success && !this.stopped) {
            if (input.causeCode === 'invalid_checkpoint' || input.causeCode === 'unsupported_phase' || input.causeCode === 'process_restart') {
              await this.continueOpenedIncident(checkpoint, input.causeCode, next.recoveryDeadlineAt);
            }
          }
        }, this.retryDelay(retry.attempt++));
        this.observer.record({ level: 'error', event: 'manual_review', roomId: checkpoint.roomId, gameId: checkpoint.gameId, errCode: 'incident_create_retry_scheduled' });
      }
      void Promise.resolve().then(() => this.dependencies.emitRecoveryManualReviewAlert({ gameId: checkpoint.gameId, roomId: checkpoint.roomId, reason: result.error ?? 'No se pudo abrir el incidente' })).catch(() => {
        this.observer.record({ level: 'error', event: 'manual_review', roomId: checkpoint.roomId, gameId: checkpoint.gameId, errCode: 'manual_review_alert_failed' });
      });
    }
    return result;
  }

  private async createReplacement(
    checkpoint: PendingRecoveryCheckpoint & { recoveryDeadlineAt: Date },
  ): Promise<string | undefined> {
    const context = {
      roomId: checkpoint.roomId,
      gameId: checkpoint.gameId,
      phase: checkpointPhase(checkpoint),
    };
    return runReplacementLifecycle(checkpoint.recoveryDeadlineAt.getTime(), bindReplacementLifecycle({
      gameId: checkpoint.gameId, roomId: checkpoint.roomId, ownerId: this.recoveryOwnerId,
      checkpointVersion: checkpoint.checkpointVersion,
      recovery: checkpoint.privateState as Record<string, unknown>,
    }, {
      now: () => this.dependencies.now().getTime(),
      getAttempt: () => this.replacementRetries.get(checkpoint.gameId) ?? 0,
      setAttempt: (attempt) => { this.replacementRetries.set(checkpoint.gameId, attempt); },
      resetAttempt: () => { this.replacementRetries.delete(checkpoint.gameId); },
      schedule: (callback, delay) => { this.scheduleTask(callback, delay); },
      gate: () => this.financialStateAllowsRecovery(checkpoint),
      expire: () => this.expireRecovery(checkpoint),
      claim: (input) => this.dependencies.claimRecoveryIncident(input),
      create: (input) => this.dependencies.createReplacementRoom(input),
      mapping: (input) => this.dependencies.saveRecoveredRoomMapping(input),
      dispose: (roomId) => this.dependencies.disposeReplacementRoom(roomId),
      remember: (roomId) => { this.replacementRoomIds.set(checkpoint.gameId, roomId); },
      forget: (roomId) => {
        if (this.replacementRoomIds.get(checkpoint.gameId) === roomId) this.replacementRoomIds.delete(checkpoint.gameId);
      },
      event: (event, errCode) => this.observer.record({ level: event === 'replacement_retry' ? 'warn' : 'info', event, ...context, errCode }),
      alert: (input) => this.dependencies.emitRecoveryInfrastructureAlert(input),
      lease: (mapping) => this.renewRecoveredRoomMappingLease(mapping, checkpoint),
      quarantine: async (item) => {
        const records = this.quarantinedReplacements.get(checkpoint.gameId) ?? [];
        const record = { ...item, gameId: checkpoint.gameId, originalRoomId: checkpoint.roomId, ownerId: this.recoveryOwnerId };
        if (!records.some(existing => JSON.stringify(existing) === JSON.stringify(record))) records.push(record);
        this.quarantinedReplacements.set(checkpoint.gameId, records);
        await this.markManualReview(checkpoint, item.kind === 'claim_uncertain'
          ? 'Resultado de claim incierto; requiere revisión manual'
          : 'Resultado de mapping o cierre incierto; requiere revisión manual');
      },
    }));
  }

  private retryDelay(attempt: number): number {
    return Math.min(1_000 * 2 ** attempt, 30_000);
  }

  private renewRecoveredRoomMappingLease(
    mapping: RecoveredRoomMappingInput,
    checkpoint: PendingRecoveryCheckpoint,
    delayMs = 10_000,
  ): void {
    this.scheduleTask(async () => {
      if (this.dependencies.checkGameRecovery && this.replacementRoomIds.get(mapping.gameId) !== mapping.recoveredRoomId) return;
      await coordinateLeaseAttempt(this.leaseRenewalRetries.get(mapping.gameId) ?? 0, bindLeaseRenewal(mapping, {
        renew: async input => {
          const result = await this.dependencies.renewRecoveredRoomMappingLease(input);
          if (result.inactive) this.leaseRenewalRetries.delete(mapping.gameId);
          return result;
        },
        schedule: (nextDelay, nextAttempts) => {
          if (nextAttempts === 0) this.leaseRenewalRetries.delete(mapping.gameId);
          else this.leaseRenewalRetries.set(mapping.gameId, nextAttempts);
          this.renewRecoveredRoomMappingLease(mapping, checkpoint, nextDelay);
        },
        register: (gameId, roomId) => {
          this.leaseRenewalRetries.delete(mapping.gameId);
          this.deferredReviewCleanup.add(gameId, roomId);
        },
        review: ({ reason }) => this.markManualReview(checkpoint, reason),
        // La limpieza queda asociada a la sala exacta y a la confirmación durable.
        dispose: async () => {},
      }));
    }, delayMs);
  }

  private async scheduleOrExpireRecovery(
    checkpoint: PendingRecoveryCheckpoint,
    incidentDeadlineAt?: Date,
  ): Promise<(PendingRecoveryCheckpoint & { recoveryDeadlineAt: Date }) | undefined> {
    const recoveryDeadlineAt = incidentDeadlineAt ?? checkpoint.recoveryDeadlineAt;
    const scheduled = await coordinateDeadline(recoveryDeadlineAt, this.dependencies.now().getTime(), {
      schedule: (callback, delay) => { this.scheduleTask(callback, delay); },
      expire: () => this.expireRecovery({ ...checkpoint, recoveryDeadlineAt }),
      review: async () => { await this.markManualReview(checkpoint, "El incidente no tiene un deadline de recuperación persistido"); },
    });
    return scheduled && recoveryDeadlineAt ? { ...checkpoint, recoveryDeadlineAt } : undefined;
  }

  private async expireRecovery(checkpoint: PendingRecoveryCheckpoint): Promise<void> {
    if (this.stopped) return;
    if (this.dependencies.expireVerifiedGame) {
      try {
        const status = await this.dependencies.expireVerifiedGame(checkpoint);
        if (status === 'cancelled_crash' || status === 'manual_review') {
          await this.disposeReplacementRoom(checkpoint.gameId);
        } else if (status === 'review') {
          const room = this.replacementRoomIds.get(checkpoint.gameId);
          if (room) this.deferredReviewCleanup.add(checkpoint.gameId, room);
          await this.markManualReview(checkpoint, 'Cambió la evidencia financiera al vencer la recuperación');
        } else if (status === 'resumed' || status === 'inactive') {
          this.replacementRoomIds.delete(checkpoint.gameId);
        } else if (status === 'recovery_pending') {
          this.scheduleTask(() => this.expireRecovery(checkpoint), 1_000);
        }
      } catch {
        // La respuesta pudo perderse tras el commit. Reconsultar el mismo recibo.
        this.scheduleTask(() => this.expireRecovery(checkpoint), 5_000);
      }
      return;
    }
    const roomId = this.replacementRoomIds.get(checkpoint.gameId);
    if (roomId) this.deferredReviewCleanup.add(checkpoint.gameId, roomId);
    await coordinateGuardedExpiration({
      gate: () => this.financialStateAllowsRecovery(checkpoint),
      // markManualReview ejecuta la limpieza solo tras confirmación durable.
      onBlocked: async () => {},
      onAllowed: async () => {
        this.observer.record({
          level: "warn",
          event: "deadline_expired",
          roomId: checkpoint.roomId,
          gameId: checkpoint.gameId,
          phase: checkpointPhase(checkpoint),
        });
        await coordinateExpiration(bindRecoveryExpiration(checkpoint.gameId, {
          derive: (gameId) => this.dependencies.deriveRecoveryRefunds(gameId),
          persist: (input) => this.dependencies.expireRecoveryIncidentAndRefund(input),
          review: (reason) => this.markManualReview(checkpoint, reason),
          dispose: () => this.disposeReplacementRoom(checkpoint.gameId),
          // El reintento vuelve a pasar por expireRecovery y su gate financiero.
          retry: (delay) => { this.scheduleTask(() => this.expireRecovery(checkpoint), delay); },
        }));
      },
    });
  }

  private async financialStateAllowsRecovery(checkpoint: PendingRecoveryCheckpoint): Promise<boolean> {
    const snapshot = checkpoint.privateState;
    if (process.env.MESA_AUTOMATIC_RECOVERY === 'true'
        && this.dependencies.checkGameRecovery && isPlayableRecoverySnapshot(snapshot)
        && snapshot.currentGameId === checkpoint.gameId
        && stableJson(snapshot.rosterUserIds) === stableJson(checkpoint.rosterUserIds)) {
      try {
        const state = await this.dependencies.checkGameRecovery(checkpoint);
        if (state === 'verified') return true;
        if (state === 'inactive') return false;
        if (state === 'stale') {
          this.scheduleTask(async () => { await this.recoverPendingCheckpoints(true); }, 1_000);
          return false;
        }
      } catch {
        this.scheduleTask(async () => {
          await this.continueOpenedIncident(checkpoint, 'process_restart', checkpoint.recoveryDeadlineAt);
        }, 1_000);
        return false;
      }
    }
    const reason = process.env.MESA_AUTOMATIC_RECOVERY !== 'true' && isPlayableRecoverySnapshot(snapshot)
      ? 'Recuperación automática desactivada en el motor'
      : 'No existe evidencia financiera durable vinculada al checkpoint y fence';
    await this.markManualReview(checkpoint, reason);
    return false;
  }

  private async markManualReview(
    checkpoint: PendingRecoveryCheckpoint,
    reason: string,
  ): Promise<{ success: boolean; status?: string; error?: string }> {
    if (this.stopped) return { success: false, error: "Servicio detenido" };
    const existing = this.manualReviewInFlight.get(checkpoint.gameId);
    if (existing) return existing;
    const operation = Promise.resolve().then(() => this.performManualReview(checkpoint, reason));
    this.manualReviewInFlight.set(checkpoint.gameId, operation);
    try { return await operation; } finally {
      if (this.manualReviewInFlight.get(checkpoint.gameId) === operation) this.manualReviewInFlight.delete(checkpoint.gameId);
    }
  }

  private async performManualReview(
    checkpoint: PendingRecoveryCheckpoint,
    reason: string,
  ): Promise<{ success: boolean; status?: string; error?: string }> {
    this.observer.record({
      level: "error",
      event: "manual_review",
      roomId: checkpoint.roomId,
      gameId: checkpoint.gameId,
      phase: checkpointPhase(checkpoint),
      errCode: "manual_review_required",
    });
    let result: { success: boolean; status?: string; error?: string };
    try {
      result = await this.dependencies.markRecoveryIncidentManualReview({ gameId: checkpoint.gameId, reason });
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    const confirmedTerminal = result.success && (result.status === "manual_review" || result.status === "resumed" || result.status === "cancelled_crash" || result.status === "closed");
    if (result.success && result.status === 'manual_review') {
      await this.retryDeferredCleanup(checkpoint);
    } else if (confirmedTerminal) {
      this.cleanupRetries.get(checkpoint.gameId)?.cancel?.();
      this.cleanupRetries.delete(checkpoint.gameId);
      await this.deferredReviewCleanup.confirm(checkpoint.gameId, result);
    }
    if (confirmedTerminal) {
      this.manualReviewRetries.get(checkpoint.gameId)?.cancel?.();
      this.manualReviewRetries.delete(checkpoint.gameId);
      if (result.status !== "manual_review") {
        this.observer.record({ level: "error", event: "manual_review", roomId: checkpoint.roomId, gameId: checkpoint.gameId, phase: checkpointPhase(checkpoint), errCode: "manual_review_terminal_conflict" });
      }
    } else if (!this.stopped) {
      const retry = this.manualReviewRetries.get(checkpoint.gameId) ?? { attempt: 0 };
      this.manualReviewRetries.set(checkpoint.gameId, retry);
      if (!retry.cancel) {
        const delay = this.retryDelay(retry.attempt++);
        this.observer.record({ level: "error", event: "manual_review", roomId: checkpoint.roomId, gameId: checkpoint.gameId, phase: checkpointPhase(checkpoint), errCode: "manual_review_retry_scheduled" });
        retry.cancel = this.scheduleTask(async () => {
          if (this.manualReviewRetries.get(checkpoint.gameId) !== retry) return;
          retry.cancel = undefined;
          await this.markManualReview(checkpoint, reason);
        }, delay);
      }
    }
    void Promise.resolve().then(() => this.dependencies.emitRecoveryManualReviewAlert({
        gameId: checkpoint.gameId,
        roomId: checkpoint.roomId,
        reason,
      })).catch(() => {
      this.observer.record({ level: "error", event: "manual_review", roomId: checkpoint.roomId, gameId: checkpoint.gameId, phase: checkpointPhase(checkpoint), errCode: "manual_review_alert_failed" });
    });
    return result;
  }

  /** Reintento local: no sobrevive a un reinicio del proceso. */
  private async retryDeferredCleanup(checkpoint: PendingRecoveryCheckpoint): Promise<void> {
    if (this.stopped) return;
    const gameId = checkpoint.gameId;
    const existing = this.cleanupInFlight.get(gameId);
    if (existing) return existing;
    const operation = (async () => {
      try {
        await this.deferredReviewCleanup.confirm(gameId, { success: true, status: 'manual_review' });
        this.cleanupRetries.get(gameId)?.cancel?.();
        this.cleanupRetries.delete(gameId);
      } catch {
        if (this.stopped) return;
        const retry = this.cleanupRetries.get(gameId) ?? { attempt: 0 };
        this.cleanupRetries.set(gameId, retry);
        if (!retry.cancel) {
          const delay = this.retryDelay(retry.attempt++);
          this.observer.record({ level: 'error', event: 'manual_review', gameId, roomId: checkpoint.roomId, phase: checkpointPhase(checkpoint), errCode: 'cleanup_retry_scheduled' });
          retry.cancel = this.scheduleTask(async () => {
            if (this.cleanupRetries.get(gameId) !== retry) return;
            retry.cancel = undefined;
            await this.retryDeferredCleanup(checkpoint);
          }, delay);
        }
      }
    })();
    this.cleanupInFlight.set(gameId, operation);
    try { await operation; } finally {
      if (this.cleanupInFlight.get(gameId) === operation) this.cleanupInFlight.delete(gameId);
    }
  }

  private async disposeReplacementRoom(gameId: string): Promise<void> {
    await discardTrackedReplacement({
      current: () => this.replacementRoomIds.get(gameId),
      forget: () => { this.replacementRoomIds.delete(gameId); },
      dispose: (roomId) => this.dependencies.disposeReplacementRoom(roomId),
    });
  }
}
