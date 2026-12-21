import { randomUUID } from 'node:crypto';
import { redis } from './redis';

export const communityId = 'beta1';
const prefix = 'mesa:community:' + communityId + ':';
const history = prefix + 'messages';
const maxAge = 900_000;

export type PublicMember = { key: string; name: string; avatar: string | null };
export type ChatMessage = PublicMember & { id: string; text: string; time: number };
export type Invitation = {
  id: string; host: string; from: string; roomId: string; table: string;
  entry: number; pique: number; expires: number;
};

export function chatText(input: unknown) {
  if (typeof input !== 'string' || input.length > 600) return null;
  const text = input.trim().replace(/\s+/gu, ' ');
  return text && Array.from(text).length <= 300 && !/[\p{Cc}\u202a-\u202e]/u.test(text) ? text : null;
}

export async function recentMessages(now: number): Promise<ChatMessage[]> {
  const rows = await redis.zrangebyscore(history, '(' + (now - maxAge), '+inf');
  return rows.map(row => JSON.parse(row) as ChatMessage);
}

export async function saveMessage(member: PublicMember, text: string, time: number) {
  const message = { ...member, text, time, id: randomUUID() };
  const result = await redis.multi()
    .zadd(history, time, JSON.stringify(message))
    .zremrangebyscore(history, '-inf', time - maxAge)
    .zremrangebyrank(history, 0, -51)
    .pexpire(history, maxAge).exec();
  if (!result || result.some(([err]) => err)) throw new Error('Chat no disponible');
  return message;
}

export async function withinLimit(userId: string, address: string, action: string, limit: number) {
  const key = prefix + action + ':' + Math.floor(Date.now() / 10_000) + ':';
  const results = await redis.multi()
    .incr(key + userId).expire(key + userId, 15)
    .incr(key + address).expire(key + address, 15).exec();
  return !!results && results.every(([err]) => !err)
    && Number(results[0][1]) <= limit && Number(results[2][1]) <= limit * 20;
}

// El identificador caduca al salir. Una baja tardía no borra otra búsqueda.
export async function publishSearch(member: PublicMember) {
  await redis.set(prefix + 'search:' + member.key, member.name, 'EX', 65);
}

export async function withdrawSearch(key: string) {
  await redis.del(prefix + 'search:' + key);
}

export async function offer(member: PublicMember, invitation: Invitation) {
  const accepted = await redis.eval(`
    if not redis.call('GET', KEYS[1]) then return 0 end
    if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'EX', 60) then return 1 end
    return 0
  `, 2, prefix + 'search:' + member.key, prefix + 'invite:' + member.key, JSON.stringify(invitation));
  return accepted === 1;
}

export async function answer(key: string, id: string): Promise<Invitation | null> {
  const row = await redis.eval(`
    local value = redis.call('GET', KEYS[1])
    if not value or cjson.decode(value).id ~= ARGV[1] then return nil end
    redis.call('DEL', KEYS[1])
    return value
  `, 1, prefix + 'invite:' + key, id);
  return typeof row === 'string' ? JSON.parse(row) as Invitation : null;
}
