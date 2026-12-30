import { createDeck } from './DeckManager';
import type { PendingPiqueSettlement, RecoverySnapshotV1 } from '../MesaRoom';
import { isRecoverableGamePhase } from '../../services/RecoveryPolicy';

/** Valida el formato del motor sin construir una sala ni restaurar sus efectos. */
export function isRecoverySnapshotV1(snapshot: unknown): snapshot is RecoverySnapshotV1 {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const value = snapshot as Partial<RecoverySnapshotV1>;
  return value.version === 1
    && isRecoverableGamePhase(value.gameState?.phase)
    && Array.isArray(value.players)
    && Array.isArray(value.deck)
    && Array.isArray(value.seatOrder)
    && Array.isArray(value.rosterUserIds)
    && value.rosterUserIds.length > 0
    && new Set(value.rosterUserIds).size === value.rosterUserIds.length
    && typeof value.currentGameId === 'string'
    && hasRecoveryRuntime(value.runtime)
    && value.players.length === value.rosterUserIds.length
    && value.players.every((player) => Boolean(player?.sessionId)
      && Boolean(player.serverState?.supabaseUserId)
      && Array.isArray(player.serverState.pendingDiscardCards))
    && new Set(value.players.map((player) => player.sessionId)).size === value.players.length
    && new Set(value.seatOrder).size === value.players.length
    && value.seatOrder.length === value.players.length
    && value.seatOrder.every((sessionId) => value.players?.some((player) => player.sessionId === sessionId))
    && new Set(value.players.map((player) => player.serverState.supabaseUserId)).size === value.rosterUserIds.length
    && value.rosterUserIds.every((userId) => value.players?.some((player) => player.serverState.supabaseUserId === userId));
}

function hasRecoveryRuntime(runtime: unknown): runtime is RecoverySnapshotV1['runtime'] {
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return false;
  const value = runtime as Partial<RecoverySnapshotV1['runtime']>;
  return typeof value.apuesta4OriginalManoId === 'string'
    && Array.isArray(value.pasoPendienteIds)
    && Array.isArray(value.currentTimeline)
    && Number.isSafeInteger(value.rngCounter)
    && Array.isArray(value.juegoCallers)
    && typeof value.pendingPiqueWinnerId === 'string'
    && Array.isArray(value.pendingPiqueWinnerIds)
    && Array.isArray(value.pendingPiqueContestantIds)
    && (value.pendingPiqueContinuation === 'DESCARTE' || value.pendingPiqueContinuation === 'CLEANUP' || value.pendingPiqueContinuation === 'REOPEN_BETTING')
    && Array.isArray(value.pendingPiqueReopenCallers)
    && value.pendingPiqueReopenCallers.every((caller) => typeof caller?.playerId === 'string' && Number.isSafeInteger(caller.amount))
    && typeof value.pendingLlevoJuegoPlayerId === 'string'
    && isStringBooleanEntries(value.piqueVoters)
    && typeof value.piqueProposerId === 'string'
    && isStringArray(value.piquePassPlayerIds)
    && isStringArray(value.piquePreBetPasserIds)
    && typeof value.piqueReopenActive === 'boolean'
    && isStringArray(value.piqueReopenPendingIds)
    && typeof value.dealerRotatedThisGame === 'boolean'
    && Number.isSafeInteger(value.piqueRestartCount)
    && isStringNumberEntries(value.piqueFoldCount)
    && typeof value.forcedShowdownRevealWinnerId === 'string'
    && typeof value.pendingPasoJuegoPlayerId === 'string'
    && typeof value.pendingPasoJuegoPhase === 'string'
    && typeof value.phaseBeforePiqueReveal === 'string'
    && (value.piqueRoundNo === undefined || (Number.isSafeInteger(value.piqueRoundNo) && value.piqueRoundNo >= 0))
    && (value.piqueContributions === undefined || isStringNumberEntries(value.piqueContributions))
    && (value.piqueStaked === undefined || (isStringNumberEntries(value.piqueStaked)
      && value.piqueStaked.every(([, amount]) => amount >= 0)))
    && (value.pendingPiqueSettlement === undefined || value.pendingPiqueSettlement === null
      || isPendingPiqueSettlement(value.pendingPiqueSettlement));
}

function isPendingPiqueSettlement(value: unknown): value is PendingPiqueSettlement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Partial<PendingPiqueSettlement>;
  const positive = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
  return typeof v.operationId === 'string' && v.operationId.length > 0
    && typeof v.gameId === 'string' && v.gameId.length > 0
    && positive(v.roundNo)
    && typeof v.winnerSessionId === 'string' && typeof v.winnerUserId === 'string' && v.winnerUserId.length > 0
    && positive(v.refundCents)
    && typeof v.aborting === 'boolean'
    && Number.isSafeInteger(v.attempts)
    && Array.isArray(v.payers)
    && v.payers.every((payer) => typeof payer?.sessionId === 'string' && typeof payer.userId === 'string' && payer.userId.length > 0
      && positive(payer.owedCents) && Number.isSafeInteger(payer.chargedCents)
      && payer.chargedCents >= 0 && payer.chargedCents <= payer.owedCents);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isStringBooleanEntries(value: unknown): value is Array<[string, boolean]> {
  return Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'boolean');
}

function isStringNumberEntries(value: unknown): value is Array<[string, number]> {
  return Array.isArray(value) && value.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && Number.isSafeInteger(entry[1]));
}

/** Solo el protocolo actual conserva el inventario y todas las referencias de cobro. */
export function isPlayableRecoverySnapshot(value: unknown): value is RecoverySnapshotV1 {
  if (!isRecoverySnapshotV1(value) || value.recoveryProtocol !== 2 || value.runtime.pendingPiqueSettlement
      || !value.seatOrder.includes(value.gameState.turnPlayerId) || !value.seatOrder.includes(value.gameState.activeManoId)
      || !Array.isArray(value.runtime.piqueContributions) || !Array.isArray(value.runtime.piqueStaked)) return false;
  const amounts = [value.gameState.pot, value.gameState.piquePot, value.gameState.currentMaxBet];
  const cards = [...value.deck];
  if (value.gameState.bottomCard) cards.push(value.gameState.bottomCard);
  for (const player of value.players) {
    if (player.publicState?.id !== player.sessionId || typeof player.serverState.cards !== 'string') return false;
    const hand = player.serverState.cards.split(',').filter(Boolean);
    if (hand.length !== player.publicState.cardCount || hand.length > 4) return false;
    cards.push(...hand);
    amounts.push(player.publicState.chips,player.publicState.roundBet,player.serverState.totalMainBet);
  }
  for (const entries of [value.runtime.piqueContributions, value.runtime.piqueStaked]) {
    if (new Set(entries.map(([id]) => id)).size !== entries.length
        || entries.some(([id,amount]) => !value.seatOrder.includes(id) || amount < 0)) return false;
  }
  const deck = createDeck();
  return amounts.every(amount => Number.isSafeInteger(amount) && amount >= 0)
    && cards.length === deck.length && new Set(cards).size === cards.length && deck.every(card => cards.includes(card));
}
