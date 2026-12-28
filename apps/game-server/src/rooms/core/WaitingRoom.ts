import type { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";
import { lastCreditedDeposit, syncPlayerWalletChecked } from "./WalletSync";
import {
  isRechargeWaitMinutes,
  isRechargeWaitVoteSettled,
  resolveRechargeWaitVote,
  resolveSpectatorVote,
  type RechargeWaitBallot,
} from "./WaitingRoomVotes";

/**
 * WaitingRoom — flujo del jugador que queda sin saldo para el pique mínimo.
 *
 * - Queda en espera (no bloquea el arranque) con tres opciones: recargar,
 *   pedir quedarse como espectador o salir. Si no elige en el plazo, sale.
 * - Espectar sin saldo requiere unanimidad de los activos (WaitingRoomVotes).
 *   Si se rechaza, solo le quedan recargar o salir, con el mismo plazo.
 * - Con una recarga en revisión (verificada en deposit_requests) se queda como
 *   espectador sin votación; los activos votan si esperan 5/10/15 min o no.
 *   Al vencer la espera se vuelve a votar. Si el admin la rechaza, vuelve a sus
 *   opciones (o sigue espectando si ya tenía aprobación).
 * - Al acreditarse saldo suficiente vuelve a jugar sin otra votación.
 */

export type LobbyStatus = "" | "broke_choosing" | "spectator_vote" | "broke_rejected" | "spectator" | "recharge_pending";

export interface WaitingRoomState {
  brokeTimers: Map<string, { clear(): void }>;
  /** Operación de cobro de banda pendiente aún no confirmada, por sesión (se reutiliza al reintentar). */
  debtOperations: Map<string, string>;
  debtInFlight: Map<string | symbol, Promise<boolean>>;
  /** Operaciones de cobro ya aplicadas a las fichas de la mesa. */
  appliedDebtOperations: Set<string>;
  /** Sesiones cuyo cobro quedó rechazado o incierto: no vuelven a jugar sin revisión. */
  debtBlocked: Set<string>;
  spectatorVotes: Map<string, boolean>;
  spectatorTimer?: { clear(): void };
  /** Sesiones con espectación sin saldo aprobada en esta mesa. */
  spectatorApproved: Set<string>;
  waitBallots: RechargeWaitBallot[];
  waitBallotSeq: number;
  waitVoteTimer?: { clear(): void };
  waitTimer?: { clear(): void };
  /** Seguimiento privado de recargas. Solo los jugadores sin saldo participan en la espera pública. */
  rechargeChecks: Map<string, { resolved: boolean }>;
  pollTimer?: { clear(): void };
}

export function createWaitingRoomState(): WaitingRoomState {
  return { brokeTimers: new Map(), debtOperations: new Map(), debtInFlight: new Map(), appliedDebtOperations: new Set(), debtBlocked: new Set(), spectatorVotes: new Map(), spectatorApproved: new Set(), waitBallots: [], waitBallotSeq: 0, rechargeChecks: new Map() };
}

function status(p: Player): LobbyStatus {
  return p.lobbyStatus as LobbyStatus;
}

/** Votantes: jugadores activos y conectados que no están en el flujo sin saldo. */
export function eligibleVoterIds(room: MesaRoom): string[] {
  const ids: string[] = [];
  room.state.players.forEach((p: Player, id: string) => {
    if (p.connected && !p.isWaiting && !p.lobbyStatus) ids.push(id);
  });
  return ids;
}

function rechargeTargets(room: MesaRoom): string[] {
  return room.state.rechargeWaitTargetIds ? room.state.rechargeWaitTargetIds.split(",") : [];
}

function setRechargeTargets(room: MesaRoom, ids: string[]) {
  room.state.rechargeWaitTargetIds = [...new Set(ids)].join(",");
}

// Los callbacks pertenecen al mismo asiento, incluso tras varias reconexiones.
// Un ingreso nuevo después de una salida definitiva obtiene otra referencia.
const waitingSeats = new WeakMap<Player, { sessionId: string; previousDeposit?: number }>();
function waitingSeat(player: Player) {
  let seat = waitingSeats.get(player);
  if (!seat) {
    seat = { sessionId: player.id };
    waitingSeats.set(player, seat);
  }
  return seat;
}

export function transferWaitingSeat(room: MesaRoom, previous: Player, next: Player) {
  const oldId = previous.id, newId = next.id;
  const seat = waitingSeats.get(previous);
  if (seat) {
    seat.sessionId = newId;
    waitingSeats.set(next, seat);
  }
  const waiting = room.waitingRoom;
  function move<T>(map: Map<string, T> | Map<string | symbol, T>) {
    const value = map.get(oldId);
    if (value === undefined) return;
    map.delete(oldId);
    map.set(newId, value);
  }
  move(waiting.brokeTimers);
  move(waiting.debtOperations);
  move(waiting.debtInFlight);
  move(waiting.spectatorVotes);
  move(waiting.rechargeChecks);
  for (const ids of [waiting.debtBlocked, waiting.spectatorApproved]) {
    if (ids.delete(oldId)) ids.add(newId);
  }
  for (const ballot of waiting.waitBallots) {
    if (ballot.voterId === oldId) ballot.voterId = newId;
  }
  if (room.state.spectatorVoteTargetId === oldId) room.state.spectatorVoteTargetId = newId;
  const targets = rechargeTargets(room);
  if (targets.includes(oldId)) setRechargeTargets(room, targets.map(id => id === oldId ? newId : id));
}

function clearBrokeTimer(room: MesaRoom, sessionId: string) {
  room.waitingRoom.brokeTimers.get(sessionId)?.clear();
  room.waitingRoom.brokeTimers.delete(sessionId);
}

// El mismo objeto de reserva sigue al jugador al reconectar. Una sesión
// reutilizada no hereda decisiones, avisos ni débitos del ocupante previo.
function currentOccupant(room: MesaRoom, seat: { sessionId: string }) {
  const player = room.state.players.get(seat.sessionId);
  return player && waitingSeats.get(player) === seat ? player : undefined;
}

function notifySeat(room: MesaRoom, sessionId: string, type: string, data: object) {
  try {
    room.clientMap.get(sessionId)?.send(type, data);
  } catch {
    console.warn('[WaitingRoom] No se pudo notificar al asiento.');
  }
}

function startBrokeTimer(room: MesaRoom, player: Player) {
  const sessionId = player.id;
  clearBrokeTimer(room, sessionId);
  const seat = waitingSeat(player);
  const timer = room.clock.setTimeout(() => {
    const sessionId = seat.sessionId;
    if (room.waitingRoom.brokeTimers.get(sessionId) !== timer) return;
    room.waitingRoom.brokeTimers.delete(sessionId);
    const p = currentOccupant(room, seat);
    if (p && (p.lobbyStatus === "broke_choosing" || p.lobbyStatus === "broke_rejected")) {
      // El cobro pendiente decide si la recarga alcanza. No expulsar al titular
      // ni dejarlo sin plazo en caso de que siga necesitando fichas.
      if (room.waitingRoom.debtInFlight.has(sessionId) && p.chips >= room.state.minPique) {
        startBrokeTimer(room, p);
        return;
      }
      notifySeat(room, sessionId, "broke-timeout", {});
      room.removePlayer(sessionId);
    }
  }, room.waitingRoomTimeouts().brokeChoice);
  room.waitingRoom.brokeTimers.set(sessionId, timer);
}

function setBroke(room: MesaRoom, p: Player, next: "broke_choosing" | "broke_rejected") {
  p.lobbyStatus = next;
  p.isWaiting = true;
  p.isReady = false;
  startBrokeTimer(room, p);
}

/** Marca como "sin saldo" a quien no llega al pique mínimo. Idempotente. */
export function markBrokePlayers(room: MesaRoom) {
  room.state.players.forEach((p: Player) => {
    if (!p.connected || p.chips >= room.state.minPique) return;
    if (!p.lobbyStatus) setBroke(room, p, "broke_choosing");
    else { p.isWaiting = true; p.isReady = false; }
  });
  if (room.state.phase === "LOBBY" && rechargeTargets(room).length > 0
    && !room.state.rechargeWaitVoting && room.state.rechargeWaitUntil === 0) {
    startRechargeWaitVote(room);
  }
}

export async function handleBrokeChoice(room: MesaRoom, client: Client, message: unknown) {
  const p = room.state.players.get(client.sessionId);
  const choice = (message as { choice?: unknown } | null)?.choice;
  if (!p) return;
  if (!p.lobbyStatus) {
    // El aviso de Redis puede perderse también durante una mano. No interrumpir al jugador.
    if (choice === "recharge_submitted" && p.supabaseUserId) watchRecharge(room, p.id);
    return;
  }
  const st = status(p);
  if (choice === "leave" && (st === "broke_choosing" || st === "broke_rejected" || st === "spectator")) {
    room.removePlayer(client.sessionId);
    return;
  }
  if (choice === "spectate" && st === "broke_choosing" && !room.state.spectatorVoteTargetId) {
    startSpectatorVote(room, client.sessionId);
    return;
  }
  if (choice === "recharge_submitted" && (st === "broke_choosing" || st === "broke_rejected" || st === "spectator")) {
    // Solo una solicitud verificada en la base cuenta; "no se pudo consultar" no basta.
    const seat = waitingSeat(p);
    const previousDeposit = lastCreditedDeposit(room, p.supabaseUserId);
    const pending = p.supabaseUserId ? await SupabaseService.hasPendingDepositRequest(p.supabaseUserId) : null;
    // El admin pudo aprobar entre el registro del comprobante y este mensaje.
    if (pending === false && currentOccupant(room, seat)?.lobbyStatus === st) {
      await syncPlayerWalletChecked(room, p.supabaseUserId);
      if (lastCreditedDeposit(room, p.supabaseUserId) !== previousDeposit) return;
    }
    const { sessionId } = seat;
    const current = currentOccupant(room, seat);
    if (!current || current.lobbyStatus !== st) return;
    if (pending !== true) {
      notifySeat(room, sessionId, "recharge-not-found", { verifiable: pending !== null });
      return;
    }
    clearBrokeTimer(room, sessionId);
    seat.previousDeposit = previousDeposit;
    current.lobbyStatus = "recharge_pending";
    setRechargeTargets(room, [...rechargeTargets(room), sessionId]);
    watchRecharge(room, sessionId);
    if (room.state.phase === "LOBBY" && !room.state.rechargeWaitVoting && room.state.rechargeWaitUntil === 0) {
      startRechargeWaitVote(room);
    }
  }
}

// ── Votación para espectar sin saldo ──

function startSpectatorVote(room: MesaRoom, targetId: string) {
  const p = room.state.players.get(targetId)!;
  clearBrokeTimer(room, targetId);
  p.lobbyStatus = "spectator_vote";
  room.waitingRoom.spectatorVotes.clear();
  room.state.spectatorVoteTargetId = targetId;
  room.state.spectatorVotesFor = 0;
  room.state.spectatorVotersTotal = eligibleVoterIds(room).length;
  const ms = room.waitingRoomTimeouts().spectatorVote;
  room.state.spectatorVoteDeadline = Date.now() + ms;
  room.waitingRoom.spectatorTimer = room.clock.setTimeout(() => resolveSpectator(room, true), ms);
  room.broadcast("spectator-vote-start", { targetId, nickname: p.nickname });
  resolveSpectator(room, false);
}

export function handleSpectatorVote(room: MesaRoom, client: Client, message: unknown) {
  const target = room.state.spectatorVoteTargetId;
  const approve = (message as { approve?: unknown } | null)?.approve;
  if (!target || typeof approve !== "boolean") return;
  if (!eligibleVoterIds(room).includes(client.sessionId)) return;
  if (room.waitingRoom.spectatorVotes.has(client.sessionId)) return;
  room.waitingRoom.spectatorVotes.set(client.sessionId, approve);
  room.state.spectatorVotesFor = [...room.waitingRoom.spectatorVotes.values()].filter(Boolean).length;
  resolveSpectator(room, false);
}

function resolveSpectator(room: MesaRoom, deadlinePassed: boolean) {
  const targetId = room.state.spectatorVoteTargetId;
  if (!targetId) return;
  const target = room.state.players.get(targetId);
  if (!target) { endSpectatorVote(room); return; }
  const outcome = resolveSpectatorVote(eligibleVoterIds(room), room.waitingRoom.spectatorVotes, deadlinePassed);
  if (outcome === "pending") return;
  endSpectatorVote(room);
  if (outcome === "approved") {
    room.waitingRoom.spectatorApproved.add(targetId);
    target.lobbyStatus = "spectator";
  } else {
    setBroke(room, target, "broke_rejected");
  }
  room.broadcast("spectator-vote-result", { targetId, approved: outcome === "approved" });
}

function endSpectatorVote(room: MesaRoom) {
  room.waitingRoom.spectatorTimer?.clear();
  room.waitingRoom.spectatorTimer = undefined;
  room.waitingRoom.spectatorVotes.clear();
  room.state.spectatorVoteTargetId = "";
  room.state.spectatorVoteDeadline = 0;
  room.state.spectatorVotesFor = 0;
  room.state.spectatorVotersTotal = 0;
}

// ── Votación de espera por recarga en revisión ──

function startRechargeWaitVote(room: MesaRoom) {
  room.stopCountdown();
  room.waitingRoom.waitBallots = [];
  room.state.rechargeWaitVoting = true;
  room.state.rechargeWaitMinutes = 0;
  room.state.rechargeWaitUntil = 0;
  room.state.rechargeWaitVotesWait = 0;
  room.state.rechargeWaitVotesNoWait = 0;
  room.state.rechargeWaitVotersTotal = eligibleVoterIds(room).length;
  const ms = room.waitingRoomTimeouts().rechargeWaitVote;
  room.state.rechargeWaitVoteDeadline = Date.now() + ms;
  room.waitingRoom.waitVoteTimer?.clear();
  room.waitingRoom.waitVoteTimer = room.clock.setTimeout(() => resolveRechargeWait(room, true), ms);
  room.broadcast("recharge-wait-vote-start", { targetIds: rechargeTargets(room) });
}

export function handleRechargeWaitVote(room: MesaRoom, client: Client, message: unknown) {
  if (!room.state.rechargeWaitVoting) return;
  const { choice, minutes } = (message ?? {}) as { choice?: unknown; minutes?: unknown };
  if (choice !== "wait" && choice !== "no_wait") return;
  if (choice === "wait" && !isRechargeWaitMinutes(minutes)) return;
  if (!eligibleVoterIds(room).includes(client.sessionId)) return;
  if (room.waitingRoom.waitBallots.some((b) => b.voterId === client.sessionId)) return;
  room.waitingRoom.waitBallots.push({
    voterId: client.sessionId, choice, at: ++room.waitingRoom.waitBallotSeq,
    minutes: choice === "wait" ? (minutes as RechargeWaitBallot["minutes"]) : undefined,
  });
  room.state.rechargeWaitVotesWait = room.waitingRoom.waitBallots.filter((b) => b.choice === "wait").length;
  room.state.rechargeWaitVotesNoWait = room.waitingRoom.waitBallots.length - room.state.rechargeWaitVotesWait;
  resolveRechargeWait(room, false);
}

function resolveRechargeWait(room: MesaRoom, deadlinePassed: boolean) {
  if (!room.state.rechargeWaitVoting) return;
  const eligible = eligibleVoterIds(room);
  if (!deadlinePassed && !isRechargeWaitVoteSettled(eligible, room.waitingRoom.waitBallots)) return;
  const result = resolveRechargeWaitVote(eligible, room.waitingRoom.waitBallots);
  room.waitingRoom.waitVoteTimer?.clear();
  room.waitingRoom.waitVoteTimer = undefined;
  room.state.rechargeWaitVoting = false;
  room.state.rechargeWaitVoteDeadline = 0;
  if (result.decision === "wait") {
    const ms = result.minutes * room.waitingRoomTimeouts().minuteMs;
    room.state.rechargeWaitMinutes = result.minutes;
    room.state.rechargeWaitUntil = Date.now() + ms;
    room.waitingRoom.waitTimer = room.clock.setTimeout(() => {
      room.waitingRoom.waitTimer = undefined;
      room.state.rechargeWaitUntil = 0;
      room.state.rechargeWaitMinutes = 0;
      // Vence la espera: si sigue pendiente, se vuelve a votar.
      if (rechargeTargets(room).length > 0 && room.state.phase === "LOBBY") startRechargeWaitVote(room);
      else room.checkStartCountdown();
    }, ms);
  } else {
    room.state.rechargeWaitMinutes = 0;
    room.state.rechargeWaitUntil = 0;
  }
  room.broadcast("recharge-wait-vote-result", result);
  room.checkStartCountdown();
}

function endRechargeWait(room: MesaRoom) {
  room.waitingRoom.waitVoteTimer?.clear();
  room.waitingRoom.waitTimer?.clear();
  room.waitingRoom.waitVoteTimer = undefined;
  room.waitingRoom.waitTimer = undefined;
  room.waitingRoom.waitBallots = [];
  room.state.rechargeWaitVoting = false;
  room.state.rechargeWaitVoteDeadline = 0;
  room.state.rechargeWaitMinutes = 0;
  room.state.rechargeWaitUntil = 0;
  room.state.rechargeWaitVotesWait = 0;
  room.state.rechargeWaitVotesNoWait = 0;
  room.state.rechargeWaitVotersTotal = 0;
}

function removeRechargeTarget(room: MesaRoom, sessionId: string) {
  const remaining = rechargeTargets(room).filter((id) => id !== sessionId);
  setRechargeTargets(room, remaining);
  if (remaining.length === 0) endRechargeWait(room);
}

function stopRechargeCheck(room: MesaRoom, sessionId: string) {
  room.waitingRoom.rechargeChecks.delete(sessionId);
  if (room.waitingRoom.rechargeChecks.size === 0) {
    room.waitingRoom.pollTimer?.clear();
    room.waitingRoom.pollTimer = undefined;
  }
}

/**
 * Cobra la banda pendiente del jugador antes de dejarlo volver a jugar.
 * Devuelve true si quedó confirmado que no debe nada.
 */
export function collectBandaDebts(room: MesaRoom, sessionId: string, operationId?: string): Promise<boolean> {
  const inFlight = room.waitingRoom.debtInFlight.get(sessionId);
  if (inFlight) return inFlight;
  const p = room.state.players.get(sessionId);
  if (!p?.supabaseUserId) return Promise.resolve(false);
  const seat = waitingSeat(p);
  const run = (async () => {
    const op = operationId ?? room.waitingRoom.debtOperations.get(sessionId) ?? crypto.randomUUID();
    room.waitingRoom.debtOperations.set(sessionId, op);
    const attempts = 3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let result;
      try {
        result = await SupabaseService.collectPiqueBandaDebts(p.supabaseUserId, op);
      } catch {
        break; // Sin acuse. Conservar la referencia para la siguiente conciliación.
      }
      if (result.status === "confirmed") {
        const sessionId = seat.sessionId;
        const payer = currentOccupant(room, seat);
        if (!room.waitingRoom.appliedDebtOperations.has(op)) {
          room.waitingRoom.appliedDebtOperations.add(op);
          const credited = new Set<Player>();
          for (const item of result.collected) {
            if (payer) payer.chips = Math.max(0, payer.chips - item.amountCents);
            room.state.players.forEach((other: Player) => {
              if (other.supabaseUserId !== item.creditorUserId) return;
              other.chips += item.amountCents;
              if (other.lobbyStatus && other.chips >= room.state.minPique) credited.add(other);
            });
          }
          // Una banda cobrada también puede devolver al acreedor a la mesa.
          // Revisar tras aplicar el lote entero, sin esperar otra RPC dentro del cobro.
          for (const other of credited) void onPlayerChipsChanged(room, other.id);
          if (!payer) return false;
          // Los avisos son posteriores al lote. Una caída del transporte no
          // puede dejar un recibo confirmado aplicado a medias.
          for (const item of result.collected) {
            try {
              room.broadcast("banda-pendiente-cobrada", { payerId: sessionId, amountCents: item.amountCents });
            } catch {
              console.warn("[WaitingRoom] No se pudo anunciar el cobro de banda.");
            }
          }
        }
        if (room.waitingRoom.debtOperations.get(sessionId) !== op) return false;
        room.waitingRoom.debtOperations.delete(sessionId);
        if (result.remainingCents > 0) {
          // No alcanzó para todo: el resto queda pendiente para revisión.
          room.waitingRoom.debtBlocked.add(sessionId);
          return false;
        }
        room.waitingRoom.debtBlocked.delete(sessionId);
        return true;
      }
      if (result.status === "rejected") break;
      if (attempt < attempts) await new Promise<void>((resolve) => room.clock.setTimeout(resolve, room.waitingRoomTimeouts().debtRetry));
    }
    // Rechazo o resultado incierto: se conserva la operación para reconciliar con la misma clave.
    if (currentOccupant(room, seat)) room.waitingRoom.debtBlocked.add(seat.sessionId);
    console.error(`[WaitingRoom] Cobro de banda pendiente sin confirmar (session=${seat.sessionId}, op=${op})`);
    return false;
  })();
  room.waitingRoom.debtInFlight.set(sessionId, run);
  void run.finally(() => {
    const sessionId = seat.sessionId;
    if (room.waitingRoom.debtInFlight.get(sessionId) === run) room.waitingRoom.debtInFlight.delete(sessionId);
  });
  return run;
}

/** Tras un cambio de fichas (WalletSync): cobra lo pendiente y, con saldo suficiente, sale del flujo sin saldo. */
export async function onPlayerChipsChanged(room: MesaRoom, previousId: string): Promise<void> {
  const before = room.state.players.get(previousId);
  if (!before) return;
  if (!before.lobbyStatus) {
    if (room.state.phase === "LOBBY") room.checkStartCountdown();
    return;
  }
  const seat = waitingSeat(before);
  const clear = await collectBandaDebts(room, previousId);
  const { sessionId } = seat;
  const p = currentOccupant(room, seat);
  if (!clear || !p || !p.lobbyStatus || p.chips < room.state.minPique) return;
  clearBrokeTimer(room, sessionId);
  if (room.state.spectatorVoteTargetId === sessionId) endSpectatorVote(room);
  p.lobbyStatus = "";
  // En LOBBY vuelve a la mesa de inmediato; en partida espera al siguiente LOBBY.
  if (room.state.phase === "LOBBY") p.isWaiting = false;
  removeRechargeTarget(room, sessionId);
  // Una transferencia o un cobro de banda puede devolver fichas antes de la aprobación.
  if (room.waitingRoom.rechargeChecks.get(sessionId)?.resolved) stopRechargeCheck(room, sessionId);
  notifySeat(room, sessionId, "recharge-credited", { chips: p.chips });
  room.checkStartCountdown();
}

function watchRecharge(room: MesaRoom, sessionId: string) {
  // Una consulta anterior no debe cerrar el seguimiento de una solicitud nueva.
  room.waitingRoom.rechargeChecks.set(sessionId, { resolved: false });
  scheduleRechargePoll(room);
}

function scheduleRechargePoll(room: MesaRoom) {
  if (room.waitingRoom.pollTimer) return;
  room.waitingRoom.pollTimer = room.clock.setTimeout(async () => {
    room.waitingRoom.pollTimer = undefined;
    await checkPendingRecharges(room);
    if (room.waitingRoom.rechargeChecks.size > 0) scheduleRechargePoll(room);
  }, room.waitingRoomTimeouts().rechargePoll);
}

/** Revisa en la base si las recargas en revisión siguen pendientes. */
export async function checkPendingRecharges(room: MesaRoom) {
  const checks = room.waitingRoom.rechargeChecks;
  for (const [targetId, check] of [...checks]) {
    if (checks.get(targetId) !== check) continue;
    const p = room.state.players.get(targetId);
    if (!p) {
      removeRechargeTarget(room, targetId);
      stopRechargeCheck(room, targetId);
      continue;
    }
    const seat = waitingSeat(p);
    const pending = await SupabaseService.hasPendingDepositRequest(p.supabaseUserId);
    // Una solicitud aún pendiente puede coexistir con otra ya acreditada.
    // El cursor del ledger evita sumar dos veces una recarga que también avisó Redis.
    const delta = await syncPlayerWalletChecked(room, p.supabaseUserId);
    if (pending !== false || delta === null) continue;
    const { sessionId } = seat;
    const current = currentOccupant(room, seat);
    if (!current || checks.get(sessionId) !== check) continue;
    check.resolved = true;
    if (current.lobbyStatus !== "recharge_pending") {
      stopRechargeCheck(room, sessionId);
      continue;
    }
    if (current.chips >= room.state.minPique) {
      // Un cambio de saldo ya activó la revisión de deuda en WalletSync.
      if (delta === 0) await onPlayerChipsChanged(room, sessionId);
      continue;
    }
    removeRechargeTarget(room, sessionId);
    stopRechargeCheck(room, sessionId);
    if (room.waitingRoom.spectatorApproved.has(sessionId)) current.lobbyStatus = "spectator";
    else setBroke(room, current, "broke_choosing");
    if (lastCreditedDeposit(room, current.supabaseUserId) === seat.previousDeposit) {
      notifySeat(room, sessionId, "recharge-rejected", {});
    }
  }
  room.checkStartCountdown();
}

/** Limpieza al salir un jugador: quita sus votos y deja de esperarlo. */
export function onWaitingRoomPlayerRemoved(room: MesaRoom, sessionId: string) {
  clearBrokeTimer(room, sessionId);
  // Tras una salida definitiva, la promesa anterior conserva su referencia,
  // pero no pertenece a quien pueda reutilizar este identificador de sesión.
  const inFlight = room.waitingRoom.debtInFlight;
  const pending = inFlight.get(sessionId);
  if (pending) {
    // La mesa debe seguir viendo el cobro en curso para impedir transferencias.
    const detached = Symbol();
    inFlight.delete(sessionId);
    inFlight.set(detached, pending);
    const clear = () => inFlight.delete(detached);
    void pending.then(clear, clear);
  }
  room.waitingRoom.debtOperations.delete(sessionId);
  room.waitingRoom.debtBlocked.delete(sessionId);
  room.waitingRoom.spectatorApproved.delete(sessionId);
  room.waitingRoom.spectatorVotes.delete(sessionId);
  if (room.state.spectatorVoteTargetId === sessionId) endSpectatorVote(room);
  else resolveSpectator(room, false);
  if (rechargeTargets(room).includes(sessionId)) removeRechargeTarget(room, sessionId);
  stopRechargeCheck(room, sessionId);
  room.waitingRoom.waitBallots = room.waitingRoom.waitBallots.filter((b) => b.voterId !== sessionId);
  resolveRechargeWait(room, false);
}

export function clearWaitingRoomTimers(room: MesaRoom) {
  room.waitingRoom.rechargeChecks.clear();
  for (const timer of room.waitingRoom.brokeTimers.values()) timer.clear();
  room.waitingRoom.brokeTimers.clear();
  room.waitingRoom.spectatorTimer?.clear();
  room.waitingRoom.waitVoteTimer?.clear();
  room.waitingRoom.waitTimer?.clear();
  room.waitingRoom.pollTimer?.clear();
  room.waitingRoom.spectatorTimer = undefined;
  room.waitingRoom.waitVoteTimer = undefined;
  room.waitingRoom.waitTimer = undefined;
  room.waitingRoom.pollTimer = undefined;
}

/** La partida no arranca mientras se vota o se espera una recarga. */
export function isWaitingForRecharge(room: MesaRoom): boolean {
  return room.state.rechargeWaitVoting || room.state.rechargeWaitUntil > 0;
}
