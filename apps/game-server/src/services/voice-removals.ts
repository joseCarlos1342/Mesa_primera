import { LiveKitModerationService } from "./LiveKitModerationService";
import { redis } from "./redis";

const key = "mesa:estable:voice-removals";
const seatId = /^seat-[0-9a-f-]{36}$/;

// Cada retirada confirmada deja un acuse temporal. La ausencia de la tarea nunca
// basta para afirmar que el proveedor revocó el acceso.
const receiptKey = (room: string, identity: string) => key + ":confirmed:" + JSON.stringify([room, identity]);

async function confirmed(room: string, identity: string): Promise<boolean> {
  try {
    return await redis.get(receiptKey(room, identity)) === "1";
  } catch {
    return false;
  }
}

async function confirmRemoval(room: string, identity: string) {
  // Guardar antes de borrar. Si se pierde el último acuse, el siguiente
  // consumidor solo tendrá que limpiar la tarea.
  await redis.setex(receiptKey(room, identity), 86_400, "1");
  await redis.zrem(key, JSON.stringify([room, identity]));
}

// La cola privada solo guarda una sala y un identificador efímero de asiento.
// Nunca reintentar contra la cuenta, que puede haber vuelto a entrar.
export async function scheduleVoiceRemoval(room: string, identity: string): Promise<boolean> {
  if (!seatId.test(identity)) return false;
  try {
    await redis.zadd(key, "NX", Date.now() + 15_000, JSON.stringify([room, identity]));
    return true;
  } catch {
    console.error("[voz] No se pudo encolar una retirada pendiente.", { room, seat: identity });
    return false;
  }
}

// Recordar los asientos en tránsito desde antes de llamar al proveedor. El
// vínculo con la cuenta es local a la sala y nunca se copia a la cola Redis.
type VoiceRoom = { roomId: string };
const pending = new WeakMap<VoiceRoom, Map<string, string>>();

export async function retireVoiceSeat(room: VoiceRoom, userId: string, identity: string, attempts = 1): Promise<boolean> {
  const seats = pending.get(room) ?? new Map<string, string>();
  const retry = seats.has(identity);
  if (retry && (await confirmed(room.roomId, identity) || !seats.has(identity))) {
    seats.delete(identity);
    return true;
  }
  const isSeat = seatId.test(identity);
  let queued = false;
  if (isSeat) {
    seats.set(identity, userId);
    pending.set(room, seats);
    // Si el motor cae esperando a LiveKit, otro consumidor puede terminar la baja.
    // Si falla Redis, intentar la revocación inmediata de todos modos.
    queued = await scheduleVoiceRemoval(room.roomId, identity);
  }
  for (let i = 0; i < attempts; i++) {
    try {
      if (await LiveKitModerationService.removeParticipant(room.roomId, identity)) {
        seats.delete(identity);
        if (isSeat) {
          try {
            await confirmRemoval(room.roomId, identity);
          } catch { /* LiveKit ya confirmó. La cola puede repetir la retirada del mismo asiento. */ }
        }
        return true;
      }
    } catch { /* Reintentar solo contra la identidad original. */ }
  }
  if (isSeat) {
    // Otra retirada pudo confirmarse mientras esperábamos a LiveKit.
    if (!seats.has(identity) || await confirmed(room.roomId, identity)) {
      seats.delete(identity);
      return true;
    }
    if (!queued) await scheduleVoiceRemoval(room.roomId, identity);
  }
  return false;
}

export async function clearPreviousVoices(room: VoiceRoom, userId: string, current: string): Promise<boolean> {
  const previous = Array.from(pending.get(room) ?? [])
    .filter(([id, owner]) => owner === userId && id !== current);
  const results = await Promise.all(previous.map(([id]) => retireVoiceSeat(room, userId, id)));
  return results.every(Boolean);
}

// Reservar por un minuto sin borrar. Otro motor puede retomar el lote tras una caída.
const reserve = `
  local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 8)
  for _, item in ipairs(due) do redis.call('ZADD', KEYS[1], ARGV[2], item) end
  return due
`;

export async function retryVoiceRemovals(): Promise<void> {
  const now = Date.now();
  const entries = await redis.eval(reserve, 1, key, now, now + 60_000) as string[];
  await Promise.all(entries.map(async entry => {
    const [room, identity] = JSON.parse(entry);
    if (typeof room !== "string" || typeof identity !== "string" || !seatId.test(identity)) return;
    if (await confirmed(room, identity)) {
      await redis.zrem(key, entry);
    } else if (await LiveKitModerationService.removeParticipant(room, identity)) {
      await confirmRemoval(room, identity);
    }
  }));
}

export function startVoiceRemovals(): () => void {
  // El productor y el consumidor comparten el cliente, también con el Redis local predeterminado.
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await retryVoiceRemovals();
    } catch {
      console.error("[voz] No se pudieron consultar las retiradas pendientes.");
    } finally {
      running = false;
    }
  }, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}
