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

export function discardDepartureRequiresReview(room: MesaRoom, player: Player): boolean {
  const { phase, pot, piquePot, players } = room.state;
  if (phase !== 'DESCARTE' && phase !== 'COMPLETAR_DESCARTE') return false;
  if (!player.isFolded && (player.pendingDiscardCards?.length ?? 0) > 0) return true;
  // Quitar el aporte del roster alteraría los niveles de pozo sin que cambie el bruto.
  if (player.totalMainBet > 0) return true;
  return (pot > 0 || piquePot > 0) && ![...players.values()].some(p =>
    p !== player && !p.isFolded && !p.isWaiting);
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
  return Boolean(deal && deal.phase === room.state.phase && deal.participants.some(participant =>
    participant.current === player && stillDealing(deal, player)));
}

export function hasActiveDeal(room: MesaRoom): boolean {
  const deal = activeDeals.get(room);
  return Boolean(deal && deal.phase === room.state.phase && deal.participants.some(({ current }) => stillDealing(deal, current)));
}

function stillDealing(deal: ActiveDeal, player: Player): boolean {
  // En reposición, el asiento deja de estar protegido al recibir su último reemplazo,
  // aunque el mismo intervalo todavía tenga que repartir al asiento siguiente.
  return deal.phase !== 'COMPLETAR_DESCARTE' || (!player.isFolded && player.pendingDiscardCards.length > 0);
}

export function finishDeal(room: MesaRoom, participants: DealParticipant[]): void {
  if (activeDeals.get(room)?.participants === participants) activeDeals.delete(room);
}

/** El intervalo terminó, pero los asientos siguen protegidos hasta entregar el turno. */
export function scheduleDealTransition(
  room: MesaRoom,
  participants: DealParticipant[],
  delayMs: number,
  advance: () => void,
): void {
  const resume = () => {
    const deal = activeDeals.get(room);
    if (deal?.participants !== participants || deal.phase !== room.state.phase
        || room.financialReviewLocked || room.recoveryLocked) return;
    const dealt = new Set<string>();
    let waiting = false;
    for (const participant of participants) {
      const player = resolveDealParticipant(room, participant);
      if (!player) return lockInterruptedDeal(room);
      const cards = player.cards.split(',').filter(Boolean);
      const count = cards.length;
      for (const card of cards) {
        if (dealt.has(card)) return lockInterruptedDeal(room);
        dealt.add(card);
      }
      if ((deal.phase === 'PIQUE_DEAL' && count !== 2) || (deal.phase === 'COMPLETAR' && count !== 4)) {
        return lockInterruptedDeal(room);
      }
      if (!player.connected) waiting = true;
    }
    if (waiting) {
      room.clock.setTimeout(resume, 1000);
      return;
    }
    finishDeal(room, participants);
    advance();
  };
  room.clock.setTimeout(resume, delayMs);
}
