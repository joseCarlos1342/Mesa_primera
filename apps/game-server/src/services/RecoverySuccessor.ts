import { createHash } from 'node:crypto';
import type { RecoverySnapshotV1 } from '../rooms/MesaRoom';
import { isRecoverySnapshotV1 } from '../rooms/core/RecoverySnapshot';
import { stableJson } from './RecoveryPolicy';

export interface RecoverySuccessorInput {
  gameId: string;
  roomId: string;
  ownerId: string;
  sourceFence: number;
  checkpointVersion: number;
}

/** Datos privados del proceso. La reserva no concede permiso para reanudar la mano. */
export interface PreparedRecoverySuccessor extends RecoverySuccessorInput {
  fence: number;
  stateHash: string;
  privateState: RecoverySnapshotV1;
}

/** checkpointVersion es la versión materializada; baseStateHash identifica su origen. */
export interface LoadedSuccessorDiscard extends RecoverySuccessorInput {
  fence: number;
  baseStateHash: string;
  operationId: string;
  discardOperationId?: string;
  /** Último descarte posterior al de la Mano o reparto de reemplazos. */
  stepOperationId?: string;
  privateState: RecoverySnapshotV1;
}

export interface RecoveredDiscardCommand extends Omit<RecoverySuccessorInput, 'checkpointVersion'> {
  baseVersion: number;
  actorId: string;
  operationId: string;
  cards: string[];
  connected: string[];
}

export type RecoveredReplacementsCommand = Omit<RecoveredDiscardCommand, 'actorId' | 'cards'>;

export type SuccessorCheck = Pick<PreparedRecoverySuccessor, 'gameId'|'roomId'|'ownerId'|'fence'|'checkpointVersion'|'stateHash'> &
  { actorId: string; operationId: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isId = (value: unknown) => typeof value === 'string' && value !== '' && value === value.trim();
const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function assertSuccessorInput(input: RecoverySuccessorInput): void {
  if (!isUuid(input.gameId) || !isUuid(input.ownerId) || !isId(input.roomId)
    || [...input.roomId].length > 128 || !isPositiveInteger(input.sourceFence)
    || input.sourceFence >= Number.MAX_SAFE_INTEGER || !isPositiveInteger(input.checkpointVersion)) {
    throw new Error('Identidad o versión de sucesor inválida');
  }
}

// Validación estructural para cuarentena, no conciliación con el ledger.
function hasUsableSeatData(state: RecoverySnapshotV1): boolean {
  const nonnegative = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const { pot, piquePot, currentMaxBet } = state.gameState;
  return [pot, piquePot, currentMaxBet].every(nonnegative) &&
    state.players.every(({sessionId, publicState, serverState}) => {
      if (!isId(sessionId) || publicState?.id !== sessionId || typeof serverState.cards !== 'string') return false;
      const cards = serverState.cards === '' ? [] : serverState.cards.split(',');
      return cards.every(isId) && cards.length === publicState.cardCount &&
        [publicState.chips, publicState.roundBet, serverState.totalMainBet].every(nonnegative);
    });
}

function isSuccessorSnapshot(state: unknown, gameId: string): state is RecoverySnapshotV1 {
  return isRecoverySnapshotV1(state) && state.currentGameId === gameId
    && state.runtime.pendingPiqueSettlement == null && state.rosterUserIds.every(isUuid)
    && hasUsableSeatData(state) && state.seatOrder.includes(state.gameState.turnPlayerId);
}

// COMPLETAR_DESCARTE no es una fase de checkpoint recuperable (RecoveryPolicy):
// solo existe en la captura privada de la mano recuperada. Su estructura se
// valida como la de DESCARTE; hasRecoveredHandProgress comprueba la fase real.
function isRecoveredHandSnapshot(state: unknown, gameId: string): state is RecoverySnapshotV1 {
  if (!state || typeof state !== 'object') return false;
  const gameState = (state as {gameState?: unknown}).gameState;
  if (!gameState || typeof gameState !== 'object') return false;
  const phase = (gameState as {phase?: unknown}).phase;
  if (phase === 'DESCARTE') return isSuccessorSnapshot(state, gameId);
  return phase === 'COMPLETAR_DESCARTE' && isSuccessorSnapshot({...state, gameState:{...gameState, phase:'DESCARTE'}}, gameId);
}

function hasCompletedFirstDiscard(state: RecoverySnapshotV1): boolean {
  const {seatOrder, players, deck, gameState} = state;
  const start = seatOrder.indexOf(gameState.activeManoId);
  const mano = players.find(p => p.sessionId === gameState.activeManoId);
  if (!mano || mano.publicState.hasActed !== true || mano.publicState.isFolded !== false || mano.publicState.isWaiting !== false) return false;
  const pending = mano.serverState.pendingDiscardCards;
  if (pending.length + mano.publicState.cardCount !== 4 || new Set(pending).size !== pending.length ||
      !pending.every((card,i) => isId(card) && deck[deck.length-pending.length+i] === card &&
        !mano.serverState.cards.split(',').includes(card))) return false;
  const next = [...seatOrder.slice(start+1), ...seatOrder.slice(0,start)].find(id => {
    const seat = players.find(p => p.sessionId === id)?.publicState;
    return seat?.isFolded === false && seat.isWaiting === false && seat.hasActed === false;
  });
  return next === gameState.turnPlayerId;
}

// Pasos posteriores al primer descarte: el resto descarta en orden de asiento
// desde la Mano; en COMPLETAR_DESCARTE quedan reemplazos pendientes o repartidos.
function hasRecoveredHandProgress(state: RecoverySnapshotV1): boolean {
  const {seatOrder, players, deck, gameState} = state;
  const start = seatOrder.indexOf(gameState.activeManoId);
  if (start < 0) return false;
  const active = [...seatOrder.slice(start), ...seatOrder.slice(0, start)]
    .map(id => players.find(p => p.sessionId === id))
    .filter((p): p is RecoverySnapshotV1['players'][number] => p !== undefined && p.publicState.isFolded !== true);
  if (active[0]?.sessionId !== gameState.activeManoId || active.some(p => p.publicState.isFolded !== false || p.publicState.isWaiting !== false)) return false;
  const waiting = active.findIndex(p => p.publicState.hasActed !== true);
  const done = waiting < 0 ? active.length : waiting;
  for (const [i, p] of active.entries()) {
    const pending = p.serverState.pendingDiscardCards;
    const hand = p.serverState.cards.split(',').filter(Boolean);
    if ((i >= done && (p.publicState.hasActed !== false || pending.length > 0)) || pending.length + hand.length !== 4 ||
        new Set(pending).size !== pending.length || pending.some(card => !isId(card) || hand.includes(card))) return false;
  }
  const tail = active.slice(0, done).flatMap(p => p.serverState.pendingDiscardCards);
  const tailInDeck = tail.every((card, i) => deck[deck.length - tail.length + i] === card);
  if (gameState.phase === 'DESCARTE') return done >= 2 && done < active.length && tailInDeck && gameState.turnPlayerId === active[done].sessionId;
  return gameState.phase === 'COMPLETAR_DESCARTE' && done === active.length && tailInDeck && gameState.turnPlayerId === active[done - 1].sessionId;
}

export function readDiscardReceipt(input: RecoverySuccessorInput, data: unknown): LoadedSuccessorDiscard | null {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const row = data as Record<string, unknown>;
    const fields = Object.keys(row).length;
    if (row.loaded === false && fields === 1) return null;
    const state = row.private_state;
    if (row.loaded === true
      && row.game_id === input.gameId && row.owner_id === input.ownerId && row.room_id === input.roomId
      && isPositiveInteger(row.fence) && row.fence > input.sourceFence
      && isPositiveInteger(row.checkpoint_version)
      && typeof row.base_state_hash === 'string' && /^[0-9a-f]{64}$/.test(row.base_state_hash)
      && isUuid(row.operation_id) && isRecoveredHandSnapshot(state, input.gameId)) {
      const receipt = { ...input, checkpointVersion: row.checkpoint_version, fence: row.fence,
        operationId: row.operation_id, baseStateHash: row.base_state_hash, privateState: state };
      const descarte = state.gameState.phase === 'DESCARTE';
      if (fields === 9 && descarte && row.checkpoint_version === input.checkpointVersion + 1 &&
          state.gameState.turnPlayerId === state.gameState.activeManoId) return receipt;
      if (fields === 10 && descarte && row.checkpoint_version === input.checkpointVersion + 2 &&
          isUuid(row.discard_operation_id) && hasCompletedFirstDiscard(state)) {
        return {...receipt, discardOperationId:row.discard_operation_id};
      }
      // Paso k >= 2 en la versión origen + 1 + k (máximo 16 pasos en la base).
      if (fields === 11 && row.checkpoint_version > input.checkpointVersion + 2 && row.checkpoint_version <= input.checkpointVersion + 17 &&
          isUuid(row.discard_operation_id) && isUuid(row.step_operation_id) && hasRecoveredHandProgress(state)) {
        return {...receipt, discardOperationId:row.discard_operation_id, stepOperationId:row.step_operation_id};
      }
    }
  }
  throw new Error('Recibo de descarte inválido');
}

export function readSuccessorReceipt(input: RecoverySuccessorInput, data: unknown): PreparedRecoverySuccessor | null {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const row = data as Record<string, unknown>;
    const fields = Object.keys(row).length;
    if (row.claimed === false && fields === 1) return null;
    const state = row.private_state;
    if (row.claimed === true && fields === 8
      && row.game_id === input.gameId && row.owner_id === input.ownerId && row.room_id === input.roomId
      && row.checkpoint_version === input.checkpointVersion && isPositiveInteger(row.fence) && row.fence > input.sourceFence
      && typeof row.state_hash === 'string' && isSuccessorSnapshot(state, input.gameId)
      && createHash('sha256').update(stableJson(state)).digest('hex') === row.state_hash) {
      return { ...input, fence: row.fence, stateHash: row.state_hash, privateState: state };
    }
  }
  throw new Error('Recibo de sucesor inválido');
}
