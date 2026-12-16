import type { RequestHandler } from "express";
import { matchMaker } from "colyseus";
import type { MesaRoom } from "../rooms/MesaRoom";
import { SupabaseService } from "./SupabaseService";
import { isInternalRequest } from "./internal-api";

const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

async function recordOutcome(ticket: string, outcome: Parameters<typeof SupabaseService.finishRoomCommand>[1]) {
  // El primer registro consume el permiso. Repetir el acuse nunca repite la orden.
  if (await SupabaseService.finishRoomCommand(ticket, outcome)) return true;
  return SupabaseService.finishRoomCommand(ticket, outcome);
}

export const adminRooms: RequestHandler = async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isInternalRequest(req.headers["x-internal-secret"], process.env.INTERNAL_API_SECRET)) {
    res.status(403).json({ ok: false });
    return;
  }
  const { action, roomId, gameId, playerId } = req.body ?? {};
  const ticket = req.headers["x-room-ticket"];
  if (typeof ticket !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(ticket)) {
    res.status(403).json({ ok: false });
    return;
  }
  if (action !== "list" && (!identifier(roomId) || !identifier(gameId) || !["pause", "resume", "close", "kick"].includes(action)
      || (action === "kick" && !identifier(playerId)))) {
    res.status(400).json({ ok: false });
    return;
  }
  let claimed = false;
  try {
    if (!await SupabaseService.claimRoomCommand(ticket, req.body)) {
      res.status(403).json({ ok: false });
      return;
    }
    claimed = action !== "list";
    const rooms = await matchMaker.query({ name: "mesa" });
    const visible = rooms.filter(room => !room.private);
    if (action === "list") {
      // Una sala puede cerrarse después de la consulta al directorio.
      const results = await Promise.allSettled(visible.map(room =>
        matchMaker.remoteRoomCall<MesaRoom>(room.roomId, "adminOverview")));
      if (results.length && results.every(result => result.status === "rejected")) {
        res.status(503).json({ ok: false });
        return;
      }
      const summaries = results.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
      // Un resumen nulo omite deliberadamente una sala cerrada o en recuperación.
      // Un fallo de transporte, en cambio, impide confirmar el total.
      const complete = results.every(result => result.status === "fulfilled");
      res.json({ ok: true, complete, rooms: summaries });
      return;
    }
    const result = visible.some(room => room.roomId === roomId)
      && await matchMaker.remoteRoomCall<MesaRoom>(roomId, "adminControlWithReceipt", [gameId, action, playerId, ticket]);
    if (result === "hand_cancelled" || result === "unconfirmed") {
      const auditPending = !await recordOutcome(ticket, result);
      if (result === "hand_cancelled") res.status(409).json({ ok: false, handCancelled: true, auditPending });
      else res.status(503).json({ ok: false, auditPending });
      return;
    }
    const voicePending = result === "voice_pending";
    const ok = result === true || voicePending;
    const outcome = voicePending ? "voice_pending" : ok ? "applied" : "rejected";
    const auditPending = !await recordOutcome(ticket, outcome);
    res.status(ok ? 200 : 409).json({ ok, voicePending, auditPending });
  } catch {
    if (claimed) await recordOutcome(ticket, "unconfirmed");
    res.status(503).json({ ok: false });
  }
};
