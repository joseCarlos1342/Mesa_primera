import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startBetaVoiceCleanup } from '../beta-voice-cleanup';

const endpoint = 'http://127.0.0.1:54321';
const rpc = endpoint + '/rest/v1/rpc/list_expired_beta_voice';
const bucket = endpoint + '/storage/v1/object/beta-voice';
const hour = 60 * 60 * 1000;
const voice = (i: number) => ({
  path: '11111111-2222-4333-8444-555555555555/abcdefab-aaaa-4bbb-8ccc-0123456789ab/' +
    'acefffff-9988-4466-8000-' + String(i).padStart(12, '0') + '.wav',
});
const note = voice(1);
const request = vi.fn<typeof fetch>();

describe('Limpieza privada de voces de Beta 1', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('SUPABASE_URL', endpoint);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    request.mockReset().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', request);
  });

  afterEach(() => {
    stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('una excepción directa al listar las voces no detiene el ciclo de limpieza', async () => {
    const list = vi.fn().mockRejectedValueOnce(Error(note.path)).mockResolvedValueOnce({data:[],error:null});
    vi.doMock('@supabase/supabase-js',()=>({createClient:()=>({rpc:list})}));
    vi.resetModules();
    try {
      stop = (await import('../beta-voice-cleanup.js')).startBetaVoiceCleanup();
      await vi.advanceTimersByTimeAsync(hour);
      expect(list).toHaveBeenCalledTimes(2);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        event:'beta_voice_cleanup_failed',errCode:'unavailable',
      }));
      expect(request).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('@supabase/supabase-js');
      vi.resetModules();
    }
  });

  it('recupera los pendientes al arrancar, borra solo las rutas de la RPC y repite cada hora', async () => {
    request.mockResolvedValueOnce(Response.json([note, voice(2)]))
      .mockResolvedValueOnce(Response.json([{ name: note.path }, { name: voice(2).path }]));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(hour - 1);

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0].toString()).toBe(rpc);
    const [url, options] = request.mock.calls[1];
    expect(url.toString()).toBe(bucket);
    expect(options?.method).toBe('DELETE');
    expect(JSON.parse(String(options?.body))).toEqual({ prefixes: [note.path, voice(2).path] });
    expect(console.error).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2][0].toString()).toBe(rpc);
    stop();
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it.each([
    { data: null },
    { data: { path: note.path } },
    { data: [note, null] },
    { data: [note, { path: 123 }] },
    { data: [note, { path: '../otro/archivo.wav' }] },
    { data: [note, { path: note.path + '/archivo.wav' }] },
    { data: [note, { path: note.path.replace('.wav', '.mp3') }] },
    { data: [note, { path: note.path.replace('a', 'g') }] },
    { data: [note, { path: note.path.replace('.wav', 'xwav') }] },
    { data: [note, { path: note.path.toUpperCase() }] },
    { data: Array.from({ length: 101 }, (_, i) => voice(i)) },
  ])('descarta el lote entero si la RPC responde datos inválidos (caso %#)', async ({ data }) => {
    request.mockResolvedValueOnce(Response.json(data));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(note.path);
  });

  it.each(['', 'malformed'])('no arranca sin configuración de servicio válida (%s)', async url => {
    vi.stubEnv('SUPABASE_URL', url);
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('no usa una clave anónima si falta la clave de servicio', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();
  });

  it('interrumpe un listado pendiente al apagar, sin arrancar otro ni borrar sus rutas después', async () => {
    let complete!: (response: Response) => void;
    request.mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve; }));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).toHaveBeenCalledTimes(1);
    stop();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    complete(Response.json([note]));
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('vuelve a consultar tras errores de la RPC o Storage sin imprimir el mensaje del proveedor', async () => {
    const failure = () => Response.json({ message: note.path }, { status: 400 });
    request.mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(Response.json([note]))
      .mockResolvedValueOnce(failure());
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(2 * hour);
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([rpc, rpc, bucket, rpc]);
    expect(console.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(note.path);
  });

  it('vuelve a consultar si había cien objetos y sale al vaciar la cola', async () => {
    const full = Array.from({ length: 100 }, (_, i) => voice(i));
    request.mockResolvedValueOnce(Response.json(full))
      .mockResolvedValueOnce(Response.json(full.map(({ path }) => ({ name: path }))));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(0);
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([rpc, bucket, rpc]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([{ data: [] }, { data: { length: 1 } }])('detecta un recibo de eliminación incompleto (caso %#)', async ({ data }) => {
    request.mockResolvedValueOnce(Response.json([note])).mockResolvedValueOnce(Response.json(data));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(note.path);
  });

  it('cancela el borrado en curso al apagar sin registrar un error', async () => {
    let complete!: (response: Response) => void;
    request.mockResolvedValueOnce(Response.json([note]))
      .mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve; }));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    complete(Response.json([]));
    await vi.advanceTimersByTimeAsync(hour);
    expect(request).toHaveBeenCalledTimes(2);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('contiene las excepciones del SDK y reintenta a la hora siguiente', async () => {
    request.mockResolvedValueOnce(Response.json([note])).mockRejectedValueOnce(new Error(note.path));
    stop = startBetaVoiceCleanup();
    await vi.advanceTimersByTimeAsync(hour);
    expect(request.mock.calls.map(([url]) => url.toString())).toEqual([rpc, bucket, rpc]);
    expect(console.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(note.path);
  });
});
