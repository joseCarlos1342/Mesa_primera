/**
 * Fase 4.8 — APUESTA_4_CARTAS.
 *
 * Al terminar la ronda de apuestas se invoca resolveAndStartDescarte()
 * para resolver el pique diferido antes de avanzar a DESCARTE.
 * Esto garatiza que, si todos pasan (check), el pot se preserve
 * y la transicion a DESCARTE sea correcta incluso con pot > 0.
 */
import type { IGamePhase, PhaseContext } from "./IGamePhase";
import { Player } from "../../schemas/GameState";

import type { MesaRoom } from "../MesaRoom";
type Ctx = MesaRoom;

export const apuesta4CartasPhase: IGamePhase = {
  id: "APUESTA_4_CARTAS",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    r.clearTurnTimer();
    r.state.phase = "APUESTA_4_CARTAS";
    r.apuesta4OriginalManoId = r.state.activeManoId;
    r.pendingPasoJuegoPlayerId = "";
    r.pendingPasoJuegoPhase = "";
    console.log(`[MesaRoom] Iniciando APUESTA_4_CARTAS: ronda de apuestas con 4 cartas`);
    r.pasoPendienteIds.clear();
    r.state.players.forEach((p: Player) => { p.hasActed = false; p.roundBet = 0; p.declinedApuesta4Bet = false; });
    r.state.currentMaxBet = 0;
    r.state.highestBetPlayerId = "";
    r.advanceTurnBetting(r.state.activeManoId, () => r.resolveAndStartDescarte());
  },
};
