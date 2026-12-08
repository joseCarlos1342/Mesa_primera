/**
 * Fase 4.2 — REVELAR_CARTA.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhaseRevealBottomCard`.
 */
import type { IGamePhase } from "./IGamePhase";
import { isDealGeneration, startDealGeneration } from '../core/DealParticipants';

import type { MesaRoom } from "../MesaRoom";
type Ctx = MesaRoom;

export const revealBottomCardPhase: IGamePhase = {
  id: "REVELAR_CARTA",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    if (r.state.phase === 'REVELAR_CARTA' || r.financialReviewLocked || r.recoveryLocked) return;
    const generation = startDealGeneration(r);
    r.clearTurnTimer();
    if (r.deck.length > 0) {
      r.state.bottomCard = r.deck.shift()!;
      console.log(`[MesaRoom] Carta revelada del fondo: ${r.state.bottomCard}`);
    }
    r.state.phase = "REVELAR_CARTA";

    let advanced = false;
    r.clock.setTimeout(() => {
      if (advanced || !isDealGeneration(r, generation) || r.state.phase !== 'REVELAR_CARTA'
          || r.financialReviewLocked || r.recoveryLocked) return;
      advanced = true;
      r.startPhase5Guerra();
    }, 3000);
  },
};
