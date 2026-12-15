import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { OneSignalDeliveryError, sendOneSignalPush, isOneSignalConfigured } from './onesignal';
import { AlertService } from './AlertService';

type OutboxRow = {
  id: string;
  notification_id: string;
  user_id: string;
  title: string;
  body: string;
  data: Record<string, unknown> | null;
  attempts: number;
  claim_token: string;
};

type DispatcherClient = SupabaseClient;

const MAX_ATTEMPTS = 5;
const POLL_INTERVAL_MS = 5_000;
const MONITOR_INTERVAL_MS = 60_000;
const ALERT_COOLDOWN_MS = 300_000;
const issues = {
  configuration: 'OneSignal sin configuración válida. Reservas suspendidas.',
  database: 'No se pudo consultar la cola de notificaciones.',
  monitor: 'No se pudo comprobar la salud de las notificaciones.',
  timeout: 'El dispatcher lleva más de tres minutos en el mismo lote.',
  stalled: 'Cola atrasada sin aceptaciones en los últimos cinco minutos.',
  failed: 'Tres o más envíos fallidos sin aceptaciones en cinco minutos.',
};

function createDispatcherClient(): DispatcherClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  try {
    return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  } catch {
    return null;
  }
}

function retryDelay(attempts: number): string {
  const seconds = Math.min(60 * 30, 2 ** Math.max(0, attempts - 1) * 10);
  return new Date(Date.now() + seconds * 1000).toISOString();
}

async function updateClaimedOutbox(
  client: DispatcherClient,
  row: OutboxRow,
  values: Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await client
    .from('notification_outbox')
    .update(values)
    .eq('id', row.id)
    .eq('status', 'processing')
    .eq('claim_token', row.claim_token)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function dispatchPendingNotifications(
  client: DispatcherClient | null = createDispatcherClient(),
  limit = 50,
): Promise<number> {
  if (!client || !isOneSignalConfigured()) return 0;

  const { data: rows, error } = await client.rpc('claim_notification_outbox', { p_limit: limit });
  if (error) throw error;

  let processed = 0;
  for (const row of (rows ?? []) as OutboxRow[]) {
    try {
      await client
        .from('broadcast_deliveries')
        .update({ push_queued_at: new Date().toISOString() })
        .eq('notification_id', row.notification_id);

      const providerMessageId = await sendOneSignalPush(row.user_id, {
        title: row.title,
        body: row.body,
        data: row.data,
      }, row.id);

      const claimed = await updateClaimedOutbox(client, row, {
          status: 'accepted',
          provider_message_id: providerMessageId,
          accepted_at: new Date().toISOString(),
          last_error: null,
      });
      if (!claimed) throw new Error('Notification claim was lost before acknowledgement');

      await client
        .from('broadcast_deliveries')
        .update({ push_sent_at: new Date().toISOString(), push_error: null })
        .eq('notification_id', row.notification_id);
      processed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown notification delivery error';
      const terminal = row.attempts >= MAX_ATTEMPTS
        || (error instanceof OneSignalDeliveryError && !error.retryable);
      const claimed = await updateClaimedOutbox(client, row, {
          status: terminal ? 'failed' : 'pending',
          available_at: terminal ? new Date().toISOString() : retryDelay(row.attempts),
          failed_at: terminal ? new Date().toISOString() : null,
          last_error: message.slice(0, 1000),
      });

      if (claimed) {
        await client
          .from('broadcast_deliveries')
          .update({
            push_failed_at: terminal ? new Date().toISOString() : null,
            push_error: message.slice(0, 1000),
          })
          .eq('notification_id', row.notification_id);
      }
    }
  }

  return processed;
}

export function startNotificationDispatcher(client = createDispatcherClient()): () => void {
  const pushEnabled = Boolean(process.env.MESA_BETA_ONESIGNAL_APP_ID);
  const reported = new Map<keyof typeof issues, number>();
  const report = (code: keyof typeof issues) => {
    const now = Date.now();
    if (now - (reported.get(code) ?? -Infinity) < ALERT_COOLDOWN_MS) return;
    reported.set(code, now);
    void AlertService.emitAsync({
      severity: 'critical',
      category: 'notifications',
      title: issues[code],
      dedupe_key: `notifications:${code}:${Math.floor(now / ALERT_COOLDOWN_MS)}`,
    }).catch(() => console.error('[NotificationDispatcher] No se pudo registrar la alerta.'));
  };

  let started: number | undefined;
  const tick = async () => {
    if (!client) return report('database');
    if (!pushEnabled) return;
    if (!isOneSignalConfigured()) return report('configuration');
    if (started !== undefined) {
      if (Date.now() - started >= 180_000) report('timeout');
      return;
    }
    started = Date.now();
    try {
      // OneSignal tiene 10 s de timeout por aviso; no reservar 50 en serie por 5 min.
      await dispatchPendingNotifications(client, 10);
    } catch {
      report('database');
    } finally {
      started = undefined;
    }
  };

  let checking = false;
  const monitor = async () => {
    if (!client || checking) return;
    checking = true;
    try {
      const { data, error } = await client.rpc('monitor_notification_delivery')
        .abortSignal(AbortSignal.timeout(10_000));
      if (error || !data || typeof data.critical !== 'boolean') return report('monitor');
      if (data.critical) AlertService.signalCritical('critical');
      if (!pushEnabled) return;
      if (data.delivery === 'failed' || data.delivery === 'stalled') report(data.delivery);
      else if (data.delivery !== 'ok') report('monitor');
    } catch {
      report('monitor');
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
  const health = setInterval(() => void monitor(), MONITOR_INTERVAL_MS);
  timer.unref();
  health.unref();
  void tick();
  void monitor();
  return () => {
    clearInterval(timer);
    clearInterval(health);
  };
}
