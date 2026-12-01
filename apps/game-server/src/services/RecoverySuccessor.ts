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
  privateState: RecoverySnapshotV1;
}

export interface RecoveredDiscardCommand extends Omit<RecoverySuccessorInput, 'checkpointVersion'> {
  baseVersion: number;
  actorId: string;
  operationId: string;
  cards: string[];
  connected: string[];
}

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
      && isUuid(row.operation_id) && isSuccessorSnapshot(state, input.gameId)
      && state.gameState.phase === 'DESCARTE') {
      const receipt = { ...input, checkpointVersion: row.checkpoint_version, fence: row.fence,
        operationId: row.operation_id, baseStateHash: row.base_state_hash, privateState: state };
      if (fields === 9 && row.checkpoint_version === input.checkpointVersion + 1 &&
          state.gameState.turnPlayerId === state.gameState.activeManoId) return receipt;
      if (fields === 10 && row.checkpoint_version === input.checkpointVersion + 2 &&
          isUuid(row.discard_operation_id) && hasCompletedFirstDiscard(state)) {
        return {...receipt, discardOperationId:row.discard_operation_id};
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
