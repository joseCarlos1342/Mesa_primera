import type { Player } from '../../schemas/GameState';
import type { MesaRoom } from '../MesaRoom';
import { AlertService } from '../../services/AlertService';

export function lockInterruptedDeal(room: MesaRoom): void {
  if (room.financialReviewLocked) return;
  room.financialReviewLocked = true;
  room.autoDispose = false;
  room.clearTurnTimer();
  room.state.turnPlayerId = '';
  room.state.lastAction = 'Mesa bloqueada: reparto requiere revisión manual.';
  void AlertService.recoveryManualReview(room.currentGameId, room.roomId).catch(() => {
    console.error('[MesaRoom] No se pudo registrar la alerta del reparto interrumpido.');
  });
}

/** Identidad efímera, asociada a la incorporación, no al userId ni al deviceId. */
export interface DealParticipant { current: Player }
interface ActiveDeal { phase: string; participants: DealParticipant[] }
const activeDeals = new WeakMap<MesaRoom, ActiveDeal>();
const generations = new WeakMap<MesaRoom, object>();

export function startDealGeneration(room: MesaRoom): object {
  const generation = {};
  generations.set(room, generation);
  activeDeals.delete(room);
  return generation;
}

export function isDealGeneration(room: MesaRoom, generation: object): boolean {
  return generations.get(room) === generation;
}

export function updateDealPhase(room: MesaRoom, participants: DealParticipant[], phase: string): void {
  const deal = activeDeals.get(room);
  if (deal?.participants === participants) deal.phase = phase;
}

export function registerDeal(room: MesaRoom, phase: string, players: Player[]): DealParticipant[] {
  const participants = players.map(current => ({ current }));
  activeDeals.set(room, { phase, participants });
  return participants;
}

export function transferDealParticipant(room: MesaRoom, oldPlayer: Player, newPlayer: Player): void {
  const deal = activeDeals.get(room);
  if (!deal || deal.phase !== room.state.phase) return;
  for (const participant of deal.participants) {
    if (participant.current === oldPlayer) participant.current = newPlayer;
  }
}

export function resolveDealParticipant(room: MesaRoom, participant: DealParticipant): Player | undefined {
  const player = participant.current;
  return room.state.players.get(player.id) === player && !player.isWaiting ? player : undefined;
}

export function activeDealContains(room: MesaRoom, player: Player): boolean {
  const deal = activeDeals.get(room);
  return Boolean(deal && deal.phase === room.state.phase && deal.participants.some(participant => participant.current === player));
}

export function hasActiveDeal(room: MesaRoom): boolean {
  const deal = activeDeals.get(room);
  return Boolean(deal && deal.phase === room.state.phase && deal.participants.length);
}

export function finishDeal(room: MesaRoom, participants: DealParticipant[]): void {
  if (activeDeals.get(room)?.participants === participants) activeDeals.delete(room);
}
