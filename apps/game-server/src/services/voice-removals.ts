import { LiveKitModerationService } from "./LiveKitModerationService";
import { redis } from "./redis";

const key = "mesa:estable:voice-removals";
const seatId = /^seat-[0-9a-f-]{36}$/;

// La cola privada solo guarda una sala y un identificador efímero de asiento.
// Nunca reintentar contra la cuenta, que puede haber vuelto a entrar.
export async function scheduleVoiceRemoval(room: string, identity: string): Promise<void> {
  if (!seatId.test(identity)) return;
  try {
    await redis.zadd(key, "NX", Date.now() + 15_000, JSON.stringify([room, identity]));
  } catch {
    console.error("[voz] No se pudo encolar una retirada pendiente.");
  }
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
    if (await LiveKitModerationService.removeParticipant(room, identity)) {
      await redis.zrem(key, entry);
    }
  }));
}

export function startVoiceRemovals(): () => void {
  if (!process.env.REDIS_URL) return () => {};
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
