import type { RequestHandler } from "express";
import { matchMaker } from "colyseus";
import type { MesaRoom } from "../rooms/MesaRoom";
import { isInternalRequest } from "./internal-api";

const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

export const adminRooms: RequestHandler = async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!isInternalRequest(req.headers["x-internal-secret"], process.env.INTERNAL_API_SECRET)) {
    res.status(403).json({ ok: false });
    return;
  }
  const { action, roomId, gameId, playerId } = req.body ?? {};
  try {
    const rooms = await matchMaker.query({ name: "mesa" });
    const visible = rooms.filter(room => !room.private);
    if (action === "list") {
      const results = await Promise.all(visible.map(room =>
        matchMaker.remoteRoomCall<MesaRoom>(room.roomId, "adminOverview")));
      res.json({ ok: true, rooms: results.filter(Boolean) });
      return;
    }
    if (!identifier(roomId) || !identifier(gameId) || !["pause", "resume", "close", "kick"].includes(action)
        || (action === "kick" && !identifier(playerId))) {
      res.status(400).json({ ok: false });
      return;
    }
    const ok = visible.some(room => room.roomId === roomId)
      && await matchMaker.remoteRoomCall<MesaRoom>(roomId, "adminControl", [gameId, action, playerId]) === true;
    res.status(ok ? 200 : 409).json({ ok });
  } catch {
    res.status(503).json({ ok: false });
  }
};
