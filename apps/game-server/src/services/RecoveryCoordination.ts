import { createHash } from 'node:crypto';
import type { RecoveryRoomContext } from './RecoveryPolicy';

/** Solo identificadores para alertas. Un lote incompleto nunca autoriza procesar manos. */
export class IncompleteRecoveryBatch extends Error {
  constructor(readonly affected: ReadonlyArray<{ gameId: string; roomId: string }>) {
    super('Recovery: respuesta inválida de checkpoints; fila incompleta');
  }
}

/** Decisiones sin efectos: ninguna de ellas autoriza recovery ni movimientos. */
export async function continueIncident(cause: 'invalid_checkpoint' | 'unsupported_phase' | 'process_restart', ports: {
  gate: () => Promise<boolean>;
  invalid: () => Promise<void>;
  deadline: () => Promise<boolean>;
  replacement: () => Promise<string | undefined>;
}): Promise<string | undefined> {
  if (cause === 'invalid_checkpoint') { await ports.invalid(); return undefined; }
  if (!await ports.gate()) return undefined;
  if (!await ports.deadline() || cause === 'unsupported_phase') return undefined;
  return ports.replacement();
}

/** Registro local: no sobrevive reinicios y no constituye evidencia durable. */
export function createDeferredReviewCleanup(dispose: (gameId: string, roomId: string) => Promise<void>) {
  const pending = new Map<string, Set<string>>();
  return {
    add(gameId: string, roomId: string): void {
      const rooms = pending.get(gameId) ?? new Set<string>();
      rooms.add(roomId);
      pending.set(gameId, rooms);
    },
    async confirm(gameId: string, result: { success: boolean; status?: string }): Promise<void> {
      if (!result.success) return;
      if (result.status !== 'manual_review') {
        if (result.status === 'resumed' || result.status === 'closed' || result.status === 'cancelled_crash') pending.delete(gameId);
        return;
      }
      const rooms = pending.get(gameId);
      if (!rooms) return;
      for (const roomId of rooms) { await dispose(gameId, roomId); rooms.delete(roomId); }
      if (rooms.size === 0 && pending.get(gameId) === rooms) pending.delete(gameId);
    },
    clear(): void { pending.clear(); },
  };
}

export function decideClaim(claimed: boolean, fence: unknown): 'create' | 'retry' {
  return claimed && typeof fence === 'number' && Number.isSafeInteger(fence) && fence > 0 ? 'create' : 'retry';
}

export function decideMapping(success: boolean): 'publish' | 'dispose_and_retry' {
  return success ? 'publish' : 'dispose_and_retry';
}

export type ReplacementQuarantine =
  | { kind: 'claim_uncertain' }
  | { kind: 'mapping_uncertain' | 'cleanup_uncertain'; roomId: string; fence: number };

/** Secuencia con puertos inyectados; no comprueba evidencia ni autoriza operaciones. */
export async function coordinateReplacement(ports: {
  claim: () => Promise<{ claimed: boolean; fence?: number; error?: string }>;
  create: (fence: number) => Promise<string>;
  created: (roomId: string) => void;
  mapping: (roomId: string, fence: number) => Promise<{ success: boolean; error?: string }>;
  dispose: (roomId: string) => Promise<void>;
}): Promise<
  | { kind: 'claim_retry' }
  | { kind: 'creation_retry'; error: string }
  | { kind: 'mapping_retry'; error: string | undefined }
  | ReplacementQuarantine
  | { kind: 'published'; roomId: string; fence: number }
> {
  let claim: { claimed: boolean; fence?: number; error?: string };
  try { claim = await ports.claim(); }
  catch { return { kind: 'claim_uncertain' }; }
  if (claim.error) return { kind: 'claim_uncertain' };
  // claimed=false sin error es un rechazo confirmado (otro dueño vigente): no se crea sala y se reintenta.
  if (!claim.claimed) return { kind: 'claim_retry' };
  const intent = planReplacementTransition({ kind: 'claimed', claimed: claim.claimed, fence: claim.fence });
  // Claim afirmativo sin fence válido: no autoriza crear; un claim nuevo rota el fence.
  if (intent.kind !== 'create') return { kind: 'claim_retry' };
  let roomId: string;
  try { roomId = await ports.create(intent.fence); }
  catch (error) { return { kind: 'creation_retry', error: error instanceof Error ? error.message : String(error) }; }
  ports.created(roomId);
  let mapping: { success: boolean; error?: string };
  try { mapping = await ports.mapping(roomId, intent.fence); }
  catch { return { kind: 'mapping_uncertain', roomId, fence: intent.fence }; }
  if (mapping.success && mapping.error) {
    // Respuesta contradictoria: no se sabe si quedó publicada; se conserva la sala.
    return { kind: 'mapping_uncertain', roomId, fence: intent.fence };
  }
  if (!mapping.success) {
    // Rechazo confirmado por la base (el adaptador lanza ante errores de transporte):
    // la sala no quedó publicada; se descarta y se reintenta con un claim nuevo.
    try { await ports.dispose(roomId); }
    catch { return { kind: 'cleanup_uncertain', roomId, fence: intent.fence }; }
    return { kind: 'mapping_retry', error: mapping.error };
  }
  return { kind: 'published', roomId, fence: intent.fence };
}

/** Ciclo inyectado; el llamador debe comprobar el gate también antes de la primera llamada. */
export async function runReplacementLifecycle(deadlineMs: number, ports: {
  now: () => number;
  getAttempt: () => number;
  setAttempt: (attempt: number) => void;
  resetAttempt: () => void;
  schedule: (callback: () => Promise<void>, delayMs: number) => void;
  gate: () => Promise<boolean>;
  expire: () => Promise<void>;
  retryAlert: (kind: 'claim_uncertain' | 'creation_retry' | 'mapping_retry', error: string) => Promise<void>;
  alertFailed?: () => void;
  quarantine: (input: ReplacementQuarantine) => Promise<void>;
  published: (roomId: string, fence: number) => Promise<void>;
  replacement: Parameters<typeof coordinateReplacement>[0];
}): Promise<string | undefined> {
  if (deadlineMs <= ports.now()) { await ports.expire(); return undefined; }
  const result = await coordinateReplacement(ports.replacement);
  if (result.kind === 'published') {
    ports.resetAttempt();
    await ports.published(result.roomId, result.fence);
    return result.roomId;
  }
  if (result.kind === 'claim_uncertain' || result.kind === 'mapping_uncertain' || result.kind === 'cleanup_uncertain') {
    // Un resultado desconocido no autoriza otra sala ni un cierre sin fence verificable.
    const alertKind = result.kind === 'claim_uncertain' ? 'claim_uncertain' : 'mapping_retry';
    void Promise.resolve().then(() => ports.retryAlert(alertKind, 'Recovery requiere revisión manual')).catch(() => ports.alertFailed?.());
    await ports.quarantine(result);
    return undefined;
  }
  if (result.kind === 'creation_retry' || result.kind === 'mapping_retry') {
    const kind = result.kind;
    const reason = result.error ?? 'No se pudo persistir el mapping fenced de la sala recuperada';
    void Promise.resolve().then(() => ports.retryAlert(kind, reason)).catch(() => ports.alertFailed?.());
  }
  const attempt = ports.getAttempt();
  const decision = decideReplacementRetry(deadlineMs, ports.now(), attempt);
  if (decision.kind === 'expire') { await ports.expire(); return undefined; }
  ports.schedule(async () => {
    if (await ports.gate()) await runReplacementLifecycle(deadlineMs, ports);
  }, decision.delayMs);
  ports.setAttempt(attempt + 1);
  return undefined;
}

/** Adaptación de efectos; la política financiera permanece en el llamador. */
export function bindReplacementLifecycle(context: {
  gameId: string; roomId: string; ownerId: string; recovery: Record<string, unknown>; checkpointVersion: number;
}, ports: {
  now: () => number; getAttempt: () => number; setAttempt: (attempt: number) => void; resetAttempt: () => void;
  schedule: (callback: () => Promise<void>, delay: number) => void;
  gate: () => Promise<boolean>; expire: () => Promise<void>;
  claim: (input: { gameId: string; ownerId: string }) => Promise<{ claimed: boolean; fence?: number }>;
  create: (input: { recovery: Record<string, unknown>; recoveryContext: RecoveryRoomContext }) => Promise<{ roomId: string }>;
  mapping: (input: { gameId: string; originalRoomId: string; recoveredRoomId: string; ownerId: string; fence: number }) => Promise<{ success: boolean; error?: string }>;
  dispose: (roomId: string) => Promise<void>; remember: (roomId: string) => void; forget: (roomId: string) => void;
  event: (event: 'replacement_retry' | 'replacement_created' | 'replacement_published', code?: string) => void;
  alert: (input: { event: 'replacement_retry'; gameId: string; roomId: string; reason: string }) => Promise<void>;
  lease: (input: { gameId: string; originalRoomId: string; recoveredRoomId: string; ownerId: string; fence: number }) => void;
  quarantine: (input: ReplacementQuarantine) => Promise<void>;
}): Parameters<typeof runReplacementLifecycle>[1] {
  const mapping = (roomId: string, fence: number) => ({
    gameId: context.gameId, originalRoomId: context.roomId, recoveredRoomId: roomId, ownerId: context.ownerId, fence,
  });
  return {
    now: ports.now, getAttempt: ports.getAttempt, setAttempt: ports.setAttempt, resetAttempt: ports.resetAttempt,
    schedule: ports.schedule, gate: ports.gate, expire: ports.expire, quarantine: ports.quarantine,
    retryAlert: async (kind, reason) => {
      ports.event('replacement_retry', kind === 'claim_uncertain' ? 'claim_uncertain' : kind === 'creation_retry' ? 'replacement_creation_failed' : 'mapping_fenced_failed');
      await ports.alert({ event: 'replacement_retry', gameId: context.gameId, roomId: context.roomId, reason });
    },
    alertFailed: () => ports.event('replacement_retry', 'infrastructure_alert_failed'),
    published: async (roomId, fence) => {
      ports.lease(mapping(roomId, fence));
      ports.event('replacement_published');
    },
    replacement: {
      claim: () => ports.claim({ gameId: context.gameId, ownerId: context.ownerId }),
      create: async (fence) => (await ports.create({ recovery: context.recovery, recoveryContext: { ownerId: context.ownerId, fence, checkpointVersion: context.checkpointVersion } })).roomId,
      created: (roomId) => { ports.remember(roomId); ports.event('replacement_created'); },
      mapping: (roomId, fence) => ports.mapping(mapping(roomId, fence)),
      dispose: async (roomId) => { await ports.dispose(roomId); ports.forget(roomId); },
    },
  };
}

type ReplacementEvent =
  | { kind: 'claimed'; claimed: boolean; fence: unknown }
  | { kind: 'creation_failed' }
  | { kind: 'created'; fence: number; roomId: string }
  | { kind: 'mapped'; fence: number; roomId: string; success: boolean };
type ReplacementIntent =
  | { kind: 'retry' }
  | { kind: 'create'; fence: number }
  | { kind: 'map'; fence: number; roomId: string }
  | { kind: 'publish'; fence: number; roomId: string }
  | { kind: 'dispose_and_retry'; roomId: string };

/** Intenciones locales únicamente: no ejecuta operaciones ni autoriza recovery. */
export function planReplacementTransition(event: ReplacementEvent): ReplacementIntent {
  switch (event.kind) {
    case 'claimed':
      return decideClaim(event.claimed, event.fence) === 'create' && typeof event.fence === 'number'
        ? { kind: 'create', fence: event.fence } : { kind: 'retry' };
    case 'creation_failed': return { kind: 'retry' };
    case 'created': return { kind: 'map', fence: event.fence, roomId: event.roomId };
    case 'mapped':
      return decideMapping(event.success) === 'publish'
        ? { kind: 'publish', fence: event.fence, roomId: event.roomId }
        : { kind: 'dispose_and_retry', roomId: event.roomId };
  }
}

export function decideReplacementRetry(deadlineMs: number, nowMs: number, attempt: number):
  | { kind: 'expire' } | { kind: 'retry'; delayMs: number } {
  const remainingMs = deadlineMs - nowMs;
  if (remainingMs <= 0) return { kind: 'expire' };
  return { kind: 'retry', delayMs: Math.min(1000 * 2 ** attempt, 30000, remainingMs) };
}

export function decideDeadline(deadline: Date | undefined, nowMs: number):
  | { kind: 'manual_review' } | { kind: 'expire' } | { kind: 'wait'; delayMs: number } {
  if (!(deadline instanceof Date) || Number.isNaN(deadline.getTime())) return { kind: 'manual_review' };
  const delayMs = deadline.getTime() - nowMs;
  return delayMs <= 0 ? { kind: 'expire' } : { kind: 'wait', delayMs };
}

/** No autoriza operaciones: el callback de expiración conserva su propio gate. */
export async function coordinateDeadline(deadline: Date | undefined, nowMs: number, ports: {
  schedule: (callback: () => Promise<void>, delayMs: number) => void;
  expire: () => Promise<void>;
  review: () => Promise<void>;
}): Promise<boolean> {
  const decision = decideDeadline(deadline, nowMs);
  if (decision.kind === 'manual_review') { await ports.review(); return false; }
  if (decision.kind === 'expire') { await ports.expire(); return false; }
  ports.schedule(ports.expire, decision.delayMs);
  return true;
}

export function decideLease(renewed: boolean, attempts: number):
  | { kind: 'renew' } | { kind: 'manual_review' } | { kind: 'retry'; delayMs: number } {
  if (renewed) return { kind: 'renew' };
  if (attempts >= 3) return { kind: 'manual_review' };
  return { kind: 'retry', delayMs: Math.min(1000 * 2 ** attempts, 30000) };
}

/** Un intento de lease con efectos suministrados por el llamador, sin acceso a clientes. */
export async function coordinateLeaseAttempt(attempts: number, ports: {
  renew: () => Promise<{ renewed: boolean; inactive?: boolean; error?: string }>;
  schedule: (delayMs: number, nextAttempts: number) => void;
  review: (reason: string) => Promise<{ success: boolean; status?: string }>;
  dispose: () => Promise<void>;
}): Promise<void> {
  let renewal: { renewed: boolean; inactive?: boolean; error?: string };
  try { renewal = await ports.renew(); }
  catch (error) { renewal = { renewed: false, error: error instanceof Error ? error.message : String(error) }; }
  // El propietario o la fase cambiaron. Es un relevo confirmado, sin reintento.
  if (renewal.inactive) return;
  const decision = decideLease(renewal.renewed, attempts);
  if (decision.kind === 'renew') { ports.schedule(10_000, 0); return; }
  if (decision.kind === 'retry') { ports.schedule(decision.delayMs, attempts + 1); return; }
  const result = await ports.review(`No se pudo renovar el lease de la sala recuperada: ${renewal.error ?? 'lease no renovado'}`);
  if (result.success && result.status === 'manual_review') await ports.dispose();
}

type LeaseMapping = {
  gameId: string; originalRoomId: string; recoveredRoomId: string; ownerId: string; fence: number;
};

export function bindLeaseRenewal(mapping: LeaseMapping, ports: {
  renew: (mapping: LeaseMapping) => Promise<{ renewed: boolean; inactive?: boolean; error?: string }>;
  schedule: (delayMs: number, nextAttempts: number) => void;
  register: (gameId: string, roomId: string) => void;
  review: (input: { gameId: string; reason: string }) => Promise<{ success: boolean; status?: string }>;
  dispose: () => Promise<void>;
}): Parameters<typeof coordinateLeaseAttempt>[1] {
  return {
    renew: () => ports.renew(mapping),
    schedule: ports.schedule,
    review: (reason) => {
      ports.register(mapping.gameId, mapping.recoveredRoomId);
      return ports.review({ gameId: mapping.gameId, reason });
    },
    dispose: ports.dispose,
  };
}

export function decideExpiration(status: string | undefined): 'retry' | 'dispose' | 'none' {
  if (status === 'recovery_pending') return 'retry';
  if (status === 'manual_review' || status === 'cancelled_crash') return 'dispose';
  return 'none';
}

/** Ejecutar solo después del gate financiero del llamador; los puertos no son clientes reales. */
export async function coordinateExpiration(ports: {
  derive: () => Promise<{ success: boolean; refunds?: Array<{ userId: string; amountCents: number }>; error?: string }>;
  expire: (refunds: Array<{ userId: string; amountCents: number }>) => Promise<{ success: boolean; status?: string; error?: string }>;
  review: (reason: string) => Promise<{ success: boolean; status?: string }>;
  dispose: () => Promise<void>;
  retry: (delayMs: number) => void;
}): Promise<void> {
  const review = async (reason: string) => {
    const result = await ports.review(reason);
    if (result.success && result.status === 'manual_review') await ports.dispose();
  };
  let derived: Awaited<ReturnType<typeof ports.derive>>;
  try { derived = await ports.derive(); }
  catch (error) { await review(error instanceof Error ? error.message : String(error)); return; }
  if (!derived.success || !derived.refunds) {
    await review(derived.error ?? 'No se pudieron derivar refunds desde el ledger');
    return;
  }
  let result: Awaited<ReturnType<typeof ports.expire>>;
  try { result = await ports.expire(derived.refunds); }
  catch (error) { await review(error instanceof Error ? error.message : String(error)); return; }
  if (!result.success) { await review(result.error ?? 'La expiración del incidente falló'); return; }
  const decision = decideExpiration(result.status);
  if (decision === 'retry') ports.retry(1000);
  else if (decision === 'dispose') await ports.dispose();
}

export function stableRecoveryRefundOperationId(gameId: string, userId: string): string {
  const bytes = createHash('sha256').update(`recovery-refund:${gameId}:${userId}`).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Solo adapta argumentos; no verifica ni autoriza operaciones financieras. */
export function bindRecoveryExpiration(gameId: string, ports: {
  derive: (gameId: string) => Promise<{ success: boolean; refunds?: Array<{ userId: string; amountCents: number }>; error?: string }>;
  persist: (input: { gameId: string; refunds: Array<{ userId: string; amountCents: number; operationId: string }> }) => Promise<{ success: boolean; status?: string; error?: string }>;
  review: (reason: string) => Promise<{ success: boolean; status?: string }>;
  dispose: () => Promise<void>;
  retry: (delayMs: number) => void;
}): Parameters<typeof coordinateExpiration>[0] {
  return {
    derive: () => ports.derive(gameId),
    expire: refunds => ports.persist({ gameId, refunds: refunds.map(refund => ({
      ...refund, operationId: stableRecoveryRefundOperationId(gameId, refund.userId),
    })) }),
    review: ports.review, dispose: ports.dispose, retry: ports.retry,
  };
}

/** El gate se evalúa en cada llamada, incluidos los reintentos de expiración. */
export async function coordinateGuardedExpiration(ports: {
  gate: () => Promise<boolean>;
  onBlocked: () => Promise<void>;
  onAllowed: () => Promise<void>;
}): Promise<void> {
  if (!await ports.gate()) { await ports.onBlocked(); return; }
  await ports.onAllowed();
}

export async function discardTrackedReplacement(ports: {
  current: () => string | undefined;
  forget: () => void;
  dispose: (roomId: string) => Promise<void>;
}): Promise<void> {
  const roomId = ports.current();
  if (!roomId) return;
  await ports.dispose(roomId);
  if (ports.current() === roomId) ports.forget();
}
