import type { IncomingMessage } from 'node:http';
import { requestBudget } from './engine-access';

const limits = {
  join: 30,
  'ticket-created': 6,
  'message-created': 30,
  'ticket-attended': 30,
  'ticket-finalized': 12,
  'attachment-added': 12,
};
export type SupportSignal = Exclude<keyof typeof limits, 'join'>;

// Compartido por todas las conexiones del proceso, incluidas las reconexiones.
// Solo regula avisos. La persistencia y la recuperación del historial son independientes.
export class SupportSignals {
  private readonly byAddress = requestBudget(300);
  private readonly attempts = new Map<string, number[]>();
  private readonly pending = new Set<string>();
  private readonly sent = new Map<string, number>();

  allow(request: IncomingMessage, userId: string, operation: keyof typeof limits): boolean {
    if (!this.byAddress(request)) return false;
    const key = userId + ':' + operation;
    const now = Date.now();
    // El orden de inserción coincide con el último intento admitido.
    for (const [id, times] of this.attempts) {
      if (times[times.length - 1] > now - 60_000) break;
      this.attempts.delete(id);
    }
    if (!this.attempts.has(key) && this.attempts.size >= 4096) return false;
    const recent = (this.attempts.get(key) ?? []).filter(time => time > now - 60_000);
    if (recent.length >= limits[operation]) return false;
    this.attempts.delete(key);
    this.attempts.set(key, [...recent, now]);
    return true;
  }

  async once(request: IncomingMessage, userId: string, signal: SupportSignal, reference: string,
             publish: () => Promise<boolean>): Promise<void> {
    const key = userId + ':' + signal + ':' + reference;
    const now = Date.now();
    for (const [id, expiry] of this.sent) {
      if (expiry > now) break;
      this.sent.delete(id);
    }
    if (this.sent.has(key) || this.pending.has(key) || this.pending.size + this.sent.size >= 8192
        || !this.allow(request, userId, signal)) return;
    this.pending.add(key);
    try {
      if (await publish()) this.sent.set(key, Date.now() + 300_000);
    } catch {
      // Sin confirmación, no difundir ni impedir el reintento.
    } finally {
      this.pending.delete(key);
    }
  }
}
