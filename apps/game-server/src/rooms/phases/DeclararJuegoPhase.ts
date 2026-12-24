/**
 * Fase 4.7 — DECLARAR_JUEGO.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhaseDeclararJuego`.
 */
import type { Client } from "colyseus";
import type { IGamePhase } from "./IGamePhase";
import { Player } from "../../schemas/GameState";
import { evaluateHand } from "../combinations";

import type { MesaRoom } from "../MesaRoom";
type Ctx = MesaRoom;

export function sendDeclarationOption(client: Client, player: Player): void {
  const hand = evaluateHand(player.cards);
  client.send("declarar-juego-option", { hasJuego: hand.type !== 'NINGUNA', handType: hand.type });
}

export const declararJuegoPhase: IGamePhase = {
  id: "DECLARAR_JUEGO",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    const activePlayers = (Array.from(r.state.players.values()) as Player[])
      .filter((p: Player) => !p.isFolded && !p.isWaiting);

    // Un resto desconectado conserva su mano en la muestra. Si solo queda un
    // rival que puede decidir y no hay lateral, no abrir una declaración nueva.
    const deciding = activePlayers.filter(p => p.connected || !p.isAllIn);
    if (deciding.length <= 1 && !r.needsLateralDeclarationRoster()) {
      r.clearTurnTimer();
      r.startPhase6Showdown();
      return;
    }

    // Si hubo apuestas en CANTICOS (alguien subió), ir directo al showdown
    // porque ya se resolvió con dinero
    if (r.state.currentMaxBet > 0) {
      r.clearTurnTimer();
      r.startPhase6Showdown();
      return;
    }

    r.state.phase = "DECLARAR_JUEGO";
    console.log(`[MesaRoom] Iniciando Declaración de Juego`);
    r.state.players.forEach((p: Player) => { p.hasActed = false; p.declaredJuego = null; });

    // Send each player their valid option via private message
    for (const p of activePlayers) {
      const client = r.clientMap.get(p.id);
      if (client && p.connected) sendDeclarationOption(client, p);
    }

    // Iniciar desde La Mano
    r.advanceTurnDeclarar(r.state.activeManoId);
  },
};
