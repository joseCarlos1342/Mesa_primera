import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendOneSignalPush = vi.hoisted(() => vi.fn());
const configured = vi.hoisted(() => vi.fn(() => true));
const alert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const external = vi.hoisted(() => vi.fn());
vi.mock('../AlertService', () => ({ AlertService: { emitAsync: alert, signalCritical: external } }));
vi.mock('../onesignal', () => ({
  sendOneSignalPush,
  isOneSignalConfigured: configured,
  OneSignalDeliveryError: class OneSignalDeliveryError extends Error {
    retryable = true;
  },
}));

describe('supervisión del dispatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('MESA_BETA_ONESIGNAL_APP_ID', 'demo');
    vi.clearAllMocks();
    configured.mockReturnValue(true);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  function monitor(delivery = 'ok', critical = false) {
    const rpc = vi.fn((name: string) => name === 'monitor_notification_delivery'
      ? { abortSignal: () => Promise.resolve({ data: { delivery, critical }, error: null }) }
      : Promise.resolve({ data: [], error: null }));
    return { rpc };
  }

  it('sin push voluntariamente mantiene la señal crítica sin reservar ni alertar por retraso', async () => {
    vi.stubEnv('MESA_BETA_ONESIGNAL_APP_ID', undefined);
    const client = monitor('stalled', true);
    const { startNotificationDispatcher } = await import('../notification-dispatcher');
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(61_000);
    stop();
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual(['monitor_notification_delivery','monitor_notification_delivery']);
    expect(external).toHaveBeenCalledWith('critical');
    expect(alert).not.toHaveBeenCalled();
  });

  it('sin credenciales no reserva filas, alerta una vez y sigue vigilando', async () => {
    configured.mockReturnValue(false);
    const client = monitor();
    const { startNotificationDispatcher } = await import('../notification-dispatcher');
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(61_000);
    stop();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual(['monitor_notification_delivery','monitor_notification_delivery']);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical', category: 'notifications', dedupe_key: expect.stringContaining('configuration') }));
    expect(sendOneSignalPush).not.toHaveBeenCalled();
  });

  it.each(['stalled','failed'])('detecta %s aunque no se reserven avisos', async delivery => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher');
    const client = monitor(delivery, true);
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ dedupe_key: expect.stringContaining(delivery) }));
    expect(external).toHaveBeenCalled();
  });

  it('no alerta con una cola sana y no solapa sondeos bloqueados', async () => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher');
    const client = monitor();
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(100);
    expect(alert).not.toHaveBeenCalled();
    client.rpc.mockImplementationOnce(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(185_000);
    stop();
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ dedupe_key: expect.stringContaining('timeout') }));
    expect(client.rpc.mock.calls.filter(([name]) => name === 'claim_notification_outbox')).toHaveLength(2);
  });

  it('alerta al faltar Supabase sin lanzar una excepción', async () => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher');
    const stop = startNotificationDispatcher(null);
    await vi.advanceTimersByTimeAsync(100);
    stop();
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ dedupe_key: expect.stringContaining('database') }));
  });
});

function updateChain() {
  const chain = {
    eq: vi.fn(),
    select: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'outbox-1' }, error: null }),
  };
  chain.eq.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  const update = vi.fn().mockReturnValue(chain);
  return { update, eq: chain.eq };
}

function clientFor(rows: unknown[]) {
  const outbox = updateChain();
  const broadcasts = updateChain();
  return {
    rpc: vi.fn().mockResolvedValue({ data: rows, error: null }),
    from: vi.fn((table: string) => table === 'notification_outbox' ? outbox : broadcasts),
    outbox,
    broadcasts,
  };
}

describe('notification dispatcher', () => {
  it('marks a notification accepted and records broadcast delivery', async () => {
    sendOneSignalPush.mockResolvedValue('message-1');
    const client = clientFor([{
      id: 'outbox-1', notification_id: 'notification-1', user_id: 'user-1',
      title: 'Aviso', body: 'Mensaje', data: { url: '/wallet' }, attempts: 1,
      claim_token: 'claim-1',
    }]);
    const { dispatchPendingNotifications } = await import('../notification-dispatcher');

    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(1);
    expect(sendOneSignalPush).toHaveBeenCalledWith('user-1', expect.objectContaining({ title: 'Aviso' }), 'outbox-1');
    expect(client.outbox.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'accepted', provider_message_id: 'message-1' }));
    expect(client.broadcasts.update).toHaveBeenCalledWith(expect.objectContaining({ push_sent_at: expect.any(String) }));
  });

  it('returns failed jobs to pending with exponential retry delay', async () => {
    sendOneSignalPush.mockRejectedValue(new Error('provider unavailable'));
    const client = clientFor([{
      id: 'outbox-1', notification_id: 'notification-1', user_id: 'user-1',
      title: 'Aviso', body: 'Mensaje', data: null, attempts: 1,
      claim_token: 'claim-1',
    }]);
    const { dispatchPendingNotifications } = await import('../notification-dispatcher');

    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(0);
    expect(client.outbox.update).toHaveBeenCalledWith(expect.objectContaining({
      status: 'pending',
      last_error: 'provider unavailable',
      available_at: expect.any(String),
    }));
  });
});
