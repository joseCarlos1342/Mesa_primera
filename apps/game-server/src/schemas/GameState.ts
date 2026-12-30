import { Schema, type, MapSchema, ArraySchema, view } from "@colyseus/schema";
import { Client } from "colyseus";

export class Player extends Schema {
  @type("string") id: string = "";
  @type("string") nickname: string = "";
  @type("string") avatarUrl: string = "";
  @type("boolean") connected: boolean = true;
  @type("boolean") isFolded: boolean = false;
  @type("boolean") hasActed: boolean = false;
  @type("boolean") isReady: boolean = false;
  @type("boolean") isWaiting: boolean = false;
  @type("boolean") isAllIn: boolean = false;
  /** Jugador que pasó con juego en APUESTA_4_CARTAS — reclamará el pique en DESCARTE. */
  @type("boolean") passedWithJuego: boolean = false;
  @type("number") chips: number = 0;
  /** Apuesta del jugador en la ronda de apuestas actual (se resetea por fase). */
  @type("uint32") roundBet: number = 0;
  /** Posición de turno relativa a La Mano: 1 = La Mano, 2 = siguiente, etc. 0 = aún no asignado. */
  @type("uint8") turnOrder: number = 0;

  /** Cantidad de cartas en la mano (para que el frontend dibuje dorsos). Sincronizado a todos. */
  @type("uint8") cardCount: number = 0;
  /** Cartas visibles para todos (durante SORTEO_MANO y SHOWDOWN). */
  @type("string") revealedCards: string = "";
  /**
   * Estado del jugador sin saldo en la sala de espera:
   * "" normal | broke_choosing | spectator_vote | broke_rejected | spectator | recharge_pending.
   */
  @type("string") lobbyStatus: string = "";

  // ── Server-only properties (NEVER synced to clients) ──
  /** Mano real del jugador. Solo el servidor lo conoce; se envía por mensaje privado al dueño. */
  cards: string = "";
  deviceId?: string;
  pendingDiscardCards: string[] = [];
  /** Supabase auth UUID — used for all database operations (ledger, stats). */
  supabaseUserId: string = "";
  /** Contribución total a pot principal (ANTE + apuestas). Server-only, para cálculo de side pots en showdown. */
  totalMainBet: number = 0;
  /**
   * Declaration state for DECLARAR_JUEGO phase. Server-only.
   * null = hasn't declared yet, true = "tengo juego", false = "no tengo juego"
   */
  declaredJuego: boolean | null = null;
  /** Player declined extra bet in GUERRA_JUEGO but stays in showdown. Server-only. */
  declinedGuerraJuegoBet: boolean = false;
  /** Chivo que pasó sin cantar: conserva lo cubierto, sin más turnos de cuatro cartas. */
  declinedApuesta4Bet: boolean = false;
}

export class LateralAward extends Schema {
  @type("string") winnerId: string = "";
  @type("uint8") potIndex: number = 0;
  @type("uint32") potAmount: number = 0;
  @type("uint32") payout: number = 0;
  @type("uint32") rake: number = 0;
}

export class GameState extends Schema {
  @type("boolean") adminPaused = false;
  @type("string") phase: string = "LOBBY"; // LOBBY, STARTING, BARAJANDO, SORTEO_MANO, PIQUE_DEAL, PIQUE, PIQUE_REVEAL, COMPLETAR, APUESTA_4_CARTAS, JUEGO_VALIDACION, DESCARTE, COMPLETAR_DESCARTE, REVELAR_CARTA, CANTICOS, DECLARAR_JUEGO, GUERRA, GUERRA_JUEGO, SHOWDOWN, SHOWDOWN_WAIT
  @type({ map: Player }) players = new MapSchema<Player>();
  @type("string") dealerId: string = "";
  /** La Mano activa para el orden de turnos (puede transferirse si dealerId se retira mid-game) */
  @type("string") activeManoId: string = "";
  @type("uint32") pot: number = 0;
  @type("uint32") piquePot: number = 0;
  @type("string") turnPlayerId: string = "";
  @type("uint8") minPlayers: number = 3;
  @type("uint8") maxPlayers: number = 7;
  @type("number") countdown: number = -1; // -1 significa inactivo
  @type("string") lastSeed: string = ""; // Seed del RNG para auditoría
  @type("string") lastAction: string = ""; // Para mostrar mensajes como "Dario va $5.000 para Pique" en UI
  @type("uint8") showdownTimer: number = 0; // Temporizador para Mostrar/No Mostrar cartas
  @type("uint32") currentMaxBet: number = 0; // Apuesta más alta en la fase actual
  @type("string") highestBetPlayerId: string = ""; // Quién puso la apuesta más alta
  @type("boolean") isFirstGame: boolean = true; // Define si es la primera partida de la sesión para el Sorteo
  /** Última carta del mazo revelada boca arriba al finalizar el reparto; visible el resto de la partida */
  @type("string") bottomCard: string = "";
  // ── Sala de espera: votaciones por jugadores sin saldo ──
  /** Sesión que pidió quedarse como espectador ("" si no hay votación). */
  @type("string") spectatorVoteTargetId: string = "";
  @type("number") spectatorVoteDeadline: number = 0;
  @type("uint8") spectatorVotesFor: number = 0;
  @type("uint8") spectatorVotersTotal: number = 0;
  /** Votación activa sobre esperar a quien tiene una recarga en revisión. */
  @type("boolean") rechargeWaitVoting: boolean = false;
  @type("number") rechargeWaitVoteDeadline: number = 0;
  /** Sesiones con recarga en revisión, separadas por coma. */
  @type("string") rechargeWaitTargetIds: string = "";
  @type("uint8") rechargeWaitVotesWait: number = 0;
  @type("uint8") rechargeWaitVotesNoWait: number = 0;
  @type("uint8") rechargeWaitVotersTotal: number = 0;
  /** Minutos acordados y fin de la espera (epoch ms; 0 = sin espera activa). */
  @type("uint8") rechargeWaitMinutes: number = 0;
  @type("number") rechargeWaitUntil: number = 0;
  // ── Pique Mínimo y Votación ──
  @type("uint32") minPique: number = 500_000; // $5,000 por defecto (en centavos)
  @type("uint32") proposedPique: number = 0; // 0 = sin propuesta activa
  @type("string") proposedPiqueBy: string = ""; // sessionId del proponente
  @type("uint8") piqueVotesFor: number = 0;
  @type("uint8") piqueVotesAgainst: number = 0;
  @type("uint8") piqueVotersTotal: number = 0;
  /** Porción del pot ya adjudicada, pero aún no acreditada mientras se disputa el lateral. */
  @type("uint32") reservedMainPot: number = 0;
  /** Identifica el turno actual del lateral aun si se repite el mismo asiento. */
  @type("string") lateralDecision: string = "";
  /** Sólo premios confirmados; nunca contiene referencias del ledger. */
  @type([LateralAward]) lateralAwards = new ArraySchema<LateralAward>();
  /** Referencia de confirmación. Vacía cuando el actor no puede ir con todo. */
  @type("string") saldosDecision: string = "";
  /** El cliente espera el mismo desbloqueo que exige el motor para aceptar acciones. */
  @type("boolean") recoveryLocked = false;
}
