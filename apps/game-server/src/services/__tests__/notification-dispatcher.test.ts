import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OneSignalDeliveryError } from '../onesignal';

const createClient = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({ createClient }));
const sendOneSignalPush = vi.hoisted(() => vi.fn());
const configured = vi.hoisted(() => vi.fn(() => true));
const alert = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const external = vi.hoisted(() => vi.fn());
vi.mock('../AlertService', () => ({ AlertService: { emitAsync: alert, signalCritical: external } }));
vi.mock('../onesignal', () => ({
  sendOneSignalPush,
  isOneSignalConfigured: configured,
  OneSignalDeliveryError: class OneSignalDeliveryError extends Error {
    constructor(message: string, readonly retryable: boolean) { super(message); }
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
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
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
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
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
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
    const client = monitor(delivery, true);
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({ dedupe_key: expect.stringContaining(delivery) }));
    expect(external).toHaveBeenCalled();
  });

  it('no alerta con una cola sana y no solapa sondeos bloqueados', async () => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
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
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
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
  return { update, eq: chain.eq, result: chain.maybeSingle };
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
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');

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
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');

    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(0);
    expect(client.outbox.update).toHaveBeenCalledWith(expect.objectContaining({
      status: 'pending',
      last_error: 'provider unavailable',
      available_at: expect.any(String),
    }));
  });
});

describe('Reservas, reintentos y comprobantes del proveedor', () => {
  const row = {
    id: 'outbox-1', notification_id: 'notification-1', user_id: 'user-1',
    title: 'Aviso', body: 'Mensaje', data: null, attempts: 2, claim_token: 'reserva-1',
  };
  const now = new Date('2026-01-01T12:00:00Z');
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.clearAllMocks();
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'solo-prueba');
    vi.stubEnv('MESA_BETA_ONESIGNAL_APP_ID', 'demo');
    configured.mockReturnValue(true);
    sendOneSignalPush.mockResolvedValue('message-1');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['sin URL', 'sin clave', 'cliente inválido', 'sin proveedor'])('no reserva avisos %s', async mode => {
    const client = clientFor([row]);
    createClient.mockReturnValue(client);
    if (mode === 'sin URL') vi.stubEnv('SUPABASE_URL', undefined);
    if (mode === 'sin clave') vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    if (mode === 'cliente inválido') createClient.mockImplementationOnce(() => { throw new Error('inválido'); });
    if (mode === 'sin proveedor') configured.mockReturnValue(false);
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');
    await expect(dispatchPendingNotifications()).resolves.toBe(0);
    expect(client.rpc).not.toHaveBeenCalled();
    expect(sendOneSignalPush).not.toHaveBeenCalled();
  });

  it('usa un cliente sin sesión persistente y respeta el tamaño del lote aunque llegue vacío', async () => {
    const client = clientFor([]);
    client.rpc.mockResolvedValue({ data: null, error: null });
    createClient.mockReturnValue(client);
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');
    await expect(dispatchPendingNotifications(undefined, 7)).resolves.toBe(0);
    expect(createClient).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:54321', 'solo-prueba',
      { auth: { autoRefreshToken: false, persistSession: false } });
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith('claim_notification_outbox', { p_limit: 7 });
    expect(client.from).not.toHaveBeenCalled();
  });

  it.each([
    { failure: new OneSignalDeliveryError('inválido', false), attempts: 1, message: 'inválido', seconds: 0 },
    { failure: new OneSignalDeliveryError('ocupado', true), attempts: 2, message: 'ocupado', seconds: 20 },
    { failure: 'desconocido', attempts: 4, message: 'Unknown notification delivery error', seconds: 80 },
    { failure: new Error('x'.repeat(1200)), attempts: 5, message: 'x'.repeat(1000), seconds: 0 },
  ])('clasifica el fallo del intento $attempts y actualiza solo la reserva vigente', async ({ failure, attempts, message, seconds }) => {
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');
    const client = clientFor([{ ...row, attempts }]);
    sendOneSignalPush.mockRejectedValueOnce(failure);
    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(0);
    const failed = seconds ? null : now.toISOString();
    expect(client.outbox.eq.mock.calls).toEqual([['id',row.id],['status','processing'],['claim_token',row.claim_token]]);
    expect(client.outbox.update).toHaveBeenCalledExactlyOnceWith({
      status: seconds ? 'pending' : 'failed', available_at: new Date(now.getTime()+seconds*1000).toISOString(),
      failed_at: failed, last_error: message,
    });
    expect(client.broadcasts.update).toHaveBeenLastCalledWith({ push_failed_at: failed, push_error: message });
    expect(client.broadcasts.eq).toHaveBeenLastCalledWith('notification_id',row.notification_id);
  });

  it('no publica el acuse ni registra un error de otra reserva tras perder la titularidad', async () => {
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');
    const client = clientFor([row]);
    client.outbox.result.mockResolvedValue({ data: null, error: null });
    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(0);
    expect(sendOneSignalPush).toHaveBeenCalledExactlyOnceWith(row.user_id,
      { title: row.title, body: row.body, data: null }, row.id);
    expect(client.broadcasts.update).toHaveBeenCalledExactlyOnceWith({ push_queued_at: now.toISOString() });
    expect(client.outbox.eq.mock.calls.filter(([field]) => field === 'claim_token')).toEqual([
      ['claim_token',row.claim_token],['claim_token',row.claim_token],
    ]);
  });

  it('reprograma con la misma referencia si el acuse de la base devuelve un error', async () => {
    const { dispatchPendingNotifications } = await import('../notification-dispatcher.js');
    const client = clientFor([row]);
    client.outbox.result.mockResolvedValueOnce({ data: null, error: new Error('sin acuse') });
    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(0);
    expect(client.outbox.update).toHaveBeenLastCalledWith(expect.objectContaining({ status:'pending', last_error:'sin acuse' }));
    await expect(dispatchPendingNotifications(client as never)).resolves.toBe(1);
    expect(sendOneSignalPush.mock.calls.map(([, , key]) => key)).toEqual([row.id,row.id]);
    expect(client.outbox.update).toHaveBeenLastCalledWith(expect.objectContaining({ status:'accepted', provider_message_id:'message-1' }));
  });

  it.each(['error', 'sin datos', 'formato', 'estado', 'excepción'])('notifica una caída del monitor (%s) sin duplicar alertas', async mode => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
    const monitor = vi.fn(async () => {
      if (mode === 'excepción') throw new Error('fallo de lectura');
      return { data: mode === 'sin datos' ? null : { delivery: 'desconocido', critical: mode === 'formato' ? 1 : false },
        error: mode === 'error' ? new Error('permiso') : null };
    });
    const client = { rpc: vi.fn((name: string) => name === 'monitor_notification_delivery'
      ? { abortSignal: monitor } : Promise.resolve({ data: [], error: null })) };
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(alert).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    stop();
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({dedupe_key:expect.stringContaining('notifications:monitor:')}));
    expect(monitor).toHaveBeenCalledTimes(6);
    expect(sendOneSignalPush).not.toHaveBeenCalled();
  });

  it('tras un error del lote y de la alerta retoma la entrega en el sondeo siguiente', async () => {
    const { startNotificationDispatcher } = await import('../notification-dispatcher.js');
    const log = vi.spyOn(console,'error').mockImplementation(() => {});
    alert.mockRejectedValueOnce(new Error('sin aviso'));
    const client = clientFor([row]);
    client.rpc.mockResolvedValueOnce({data:null,error:new Error('base no disponible')})
      .mockReturnValueOnce({abortSignal: async () => ({data:{critical:false,delivery:'ok'},error:null})});
    const stop = startNotificationDispatcher(client as never);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sendOneSignalPush).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith('[NotificationDispatcher] No se pudo registrar la alerta.');
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({dedupe_key:expect.stringContaining('notifications:database:')}));
    await vi.advanceTimersByTimeAsync(1);
    stop();
    expect(sendOneSignalPush).toHaveBeenCalledTimes(1);
    expect(client.outbox.update).toHaveBeenCalledWith(expect.objectContaining({status:'accepted'}));
  });
});
