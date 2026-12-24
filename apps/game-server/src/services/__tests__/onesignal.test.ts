import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { isOneSignalConfigured, sendOneSignalPush } from '../onesignal';

describe('OneSignal provider', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('detecta configuración ausente, vacía o contradictoria antes de reservar', () => {
    vi.stubEnv('ONESIGNAL_APP_ID', 'a');
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', 'b');
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'test');
    expect(isOneSignalConfigured()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', 'a');
    expect(isOneSignalConfigured()).toBe(true);
    vi.stubEnv('ONESIGNAL_REST_API_KEY', '  ');
    expect(isOneSignalConfigured()).toBe(false);
  });

  beforeEach(() => {
    vi.stubEnv('ONESIGNAL_APP_ID', 'app-1');
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', undefined);
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'test');
  });

  it.each([[new Error('sin red'), 'sin red'], ['sin respuesta', 'Network error']] as const)(
    'clasifica una excepción de transporte para reintento %#', async (cause, detail) => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(cause);
      await expect(sendOneSignalPush('persona', { title: 'Turno', body: 'Aviso' }))
        .rejects.toMatchObject({ retryable: true, message: 'OneSignal request failed: ' + detail });
    });

  it('un rechazo de destinatario no se reintenta', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ errors: 'destino inválido' }, { status: 422 }));
    await expect(sendOneSignalPush('persona', { title: 'Turno', body: 'Aviso' }))
      .rejects.toMatchObject({ retryable: false, message: 'OneSignal rejected notification: destino inválido' });
  });

  it.each([null, {}, { id: 42 }, { id: '   ' }, { id: false }])('no confirma una respuesta sin identificador válido %#', async body => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body)));
    const [outcome] = await Promise.allSettled([sendOneSignalPush('persona', { title: 'Turno', body: 'Aviso' })]);
    expect(outcome).toMatchObject({
      status: 'rejected',
      reason: { retryable: true, message: 'OneSignal accepted notification without a message id' },
    });
  });

  it.each([400, 429, 500, 503])('clasifica el error HTTP %i aunque la respuesta no sea JSON', async status => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no disponible', { status }));
    await expect(sendOneSignalPush('persona', { title: 'Turno', body: 'Aviso' }))
      .rejects.toMatchObject({ retryable: status !== 400, message: 'OneSignal rejected notification: HTTP ' + status });
  });

  it('requires server-only credentials', async () => {
    vi.stubEnv('ONESIGNAL_APP_ID', '');
    vi.stubEnv('ONESIGNAL_REST_API_KEY', '');

    await expect(sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje' }))
      .rejects.toThrow('ONESIGNAL_APP_ID and ONESIGNAL_REST_API_KEY are required');
  });

  it('sends an external-id targeted push and returns provider id', async () => {
    vi.stubEnv('ONESIGNAL_APP_ID', 'app-1');
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'secret');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ id: 'message-1' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(sendOneSignalPush('user-1', {
      title: 'Recarga aprobada',
      body: 'Tu saldo está disponible',
      data: { url: '/wallet', kind: 'deposit' },
    }, 'idempotency-1')).resolves.toBe('message-1');

    expect(fetchMock).toHaveBeenCalledWith('https://api.onesignal.com/notifications', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Key secret' }),
      body: expect.stringContaining('"external_id":["user-1"]'),
    }));

    const requestBody = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      url?: string;
      data?: { url?: string };
    };
    expect(requestBody.url).toBe('https://primerariveradalos4ases.com/wallet');
    expect(requestBody.data?.url).toBe('/wallet');
  });

  it('turns provider errors into retryable errors', async () => {
    vi.stubEnv('ONESIGNAL_APP_ID', 'app-1');
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'secret');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ errors: ['invalid target'] }),
      { status: 400 },
    ));

    await expect(sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje' }))
      .rejects.toThrow('OneSignal rejected notification: ["invalid target"]');
  });
});
