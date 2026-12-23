import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { isOneSignalConfigured, sendOneSignalPush } from '../onesignal';

describe('OneSignal provider', () => {
  const appId = 'c5e160be-6676-421a-9424-7a6943a55db7';
  beforeEach(() => {
    vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo');
    vi.stubEnv('APP_URL', 'https://primerariveradalos4ases.com');
    vi.stubEnv('MESA_BETA_WEB_ORIGIN', 'https://primerariveradalos4ases.com');
    vi.stubEnv('MESA_BETA_ONESIGNAL_APP_ID', appId);
    vi.stubEnv('ONESIGNAL_APP_ID', appId);
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', undefined);
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'secret');
  });

  it('rechaza otra aplicación aunque ambos identificadores coincidan', () => {
    const other = '0c6b753e-61ba-47f5-9c9b-fa44272b45af';
    vi.stubEnv('ONESIGNAL_APP_ID', other);
    vi.stubEnv('MESA_BETA_ONESIGNAL_APP_ID', other);
    expect(isOneSignalConfigured()).toBe(false);
  });

  it.each([
    ['MESA_BETA_TARGET', 'local'], ['MESA_BETA_TARGET', undefined],
    ['MESA_BETA_ONESIGNAL_APP_ID', undefined], ['ONESIGNAL_APP_ID', 'otro'],
    ['MESA_BETA_WEB_ORIGIN', undefined], ['APP_URL', 'https://ajeno.example.org'],
  ])('bloquea el envío si cambia %s', async (name, value) => {
    vi.stubEnv(name, value);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no enviar'));
    expect(isOneSignalConfigured()).toBe(false);
    await expect(sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje' })).rejects.toMatchObject({ retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['https://beta.primerariveradalos4ases.com', 'https://www.primerariveradalos4ases.com',
    'https://mesa-primera-web.vercel.app', 'http://beta.example.org', 'https://beta.example.org/login',
    'https://example.org@beta.example.org', 'https://127.0.0.1'])('rechaza origen ajeno a la campaña %#', origin => {
    vi.stubEnv('MESA_BETA_WEB_ORIGIN', origin);
    vi.stubEnv('APP_URL', origin);
    expect(isOneSignalConfigured()).toBe(false);
  });

  it.each(['//ajeno.example', '/\\\\ajeno.example', '/\\najeno.example', 'https://ajeno.example'])
    ('descarta una ruta no interna %#', async url => {
      const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ id: 'ok' }));
      await sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje', data: { url, kind: 'help' } });
      const body = JSON.parse(String(request.mock.calls[0][1]?.body));
      expect(body.url).toBeUndefined();
      expect(body.data).toEqual({ kind: 'help' });
    });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('detecta configuración ausente, vacía o contradictoria antes de reservar', () => {
    vi.stubEnv('ONESIGNAL_APP_ID', appId);
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', 'b');
    vi.stubEnv('ONESIGNAL_REST_API_KEY', 'test');
    expect(isOneSignalConfigured()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_ONESIGNAL_APP_ID', appId);
    expect(isOneSignalConfigured()).toBe(true);
    vi.stubEnv('ONESIGNAL_REST_API_KEY', '  ');
    expect(isOneSignalConfigured()).toBe(false);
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
      method: 'POST', redirect: 'error',
      headers: expect.objectContaining({ Authorization: 'Key secret' }),
      body: expect.stringContaining('"external_id":["beta1:user-1"]'),
    }));

    const requestBody = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      url?: string;
      data?: { url?: string };
    };
    expect(requestBody.url).toBe('https://primerariveradalos4ases.com/wallet');
    expect(requestBody.data?.url).toBe('/wallet');
  });

  it('no lleva mensajes de red privados a la cola de reintentos', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('dato privado'));
    await expect(sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje' }))
      .rejects.toMatchObject({ retryable: true, message: 'OneSignal request failed' });
  });

  it('no guarda el contenido del proveedor al rechazar una notificación', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ errors: ['invalid target'] }),
      { status: 400 },
    ));

    await expect(sendOneSignalPush('user-1', { title: 'Hola', body: 'Mensaje' }))
      .rejects.toMatchObject({ retryable: false, message: 'OneSignal rejected notification: HTTP 400' });
  });
});
