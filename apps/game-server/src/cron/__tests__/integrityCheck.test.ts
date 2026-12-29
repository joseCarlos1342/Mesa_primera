import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startIntegrityCron } from '../integrityCheck';

const { schedule, add, emit, signalCritical, processJob, events } = vi.hoisted(() => ({
  schedule: vi.fn(),
  add: vi.fn(),
  emit: vi.fn(), signalCritical: vi.fn(),
  processJob: vi.fn<(job: {name: string}) => Promise<unknown>>(),
  events: [] as Array<(err: Error) => void>,
}));

vi.mock('node-cron', () => ({ default: { schedule } }));
vi.mock('../../services/AlertService', () => ({ AlertService: { emitAsync: emit, signalCritical } }));
vi.mock('bullmq', () => {
  class Resource {
    on(event: string, listener: (err: Error) => void) {
      if (event === 'error') events.push(listener);
    }
  }
  return {
    Queue: class extends Resource { add = add },
    QueueEvents: Resource,
    Worker: class extends Resource {
      constructor(_name: string, fn: (job: {name: string}) => Promise<unknown>) {
        super();
        processJob.mockImplementation(fn);
      }
    },
  };
});

const endpoint = 'http://127.0.0.1:54321';
const request = vi.fn<typeof fetch>();
const worker = () => processJob({ name: 'reconcile' });
const complete = {
  accounts: 1205, checked: 1205, ledger_entries: 2050, checked_entries: 2050,
  invalid_accounts: 0, invalid_entries: 0, invalid_requests: 0, invalid_transfers: 0, invalid_games: 0,
  alerts_created: 0, volume_24h_cents: 0, rake_cents: 0,
  wallet_cents: 1928000000000, ledger_cents: 1928000000000, difference_cents: 0,
};
const empty = { ...complete, accounts: 0, checked: 0, ledger_entries: 0, checked_entries: 0, wallet_cents: 0, ledger_cents: 0 };

function respond(data: unknown) {
  request.mockImplementation(async () => Response.json(data));
}

describe('Conciliación comercial en cron y BullMQ', () => {
  let cron: () => Promise<void>;

  beforeEach(() => {
    vi.stubEnv('SUPABASE_URL', endpoint);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only');
    vi.stubGlobal('fetch', request);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T00:00:00Z'));
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    add.mockResolvedValue({});
    emit.mockResolvedValue(undefined);
    respond(complete);
    startIntegrityCron();
    cron = schedule.mock.calls[0][1];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('hace una única lectura horaria sin depender de Redis y comprueba más de mil cuentas', async () => {
    await cron();
    expect(schedule).toHaveBeenCalledExactlyOnceWith('0 * * * *', expect.any(Function));
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe(endpoint + '/rest/v1/rpc/audit_commercial_ledger');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.method).toBe('POST');
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining('"checked":1205'));
    expect(add).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('el proceso de cola no puede completar una revisión omitiendo una cuenta fallida', async () => {
    request.mockImplementation(async url => {
      if (String(url).includes('/wallets?')) return Response.json([{ user_id: 'privado', balance_cents: 12 }]);
      return Response.json({ message: 'privado' }, { status: 403 });
    });
    await expect(worker()).rejects.toThrow(/incompleta/i);
    expect(request).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical', category: 'integrity_error' }));
    expect(add).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
    expect(JSON.stringify([emit.mock.calls, vi.mocked(console.error).mock.calls])).not.toContain('privado');
  });

  it('acepta un entorno recién creado sin cuentas ni movimientos', async () => {
    respond(empty);
    await expect(worker()).resolves.toEqual(empty);
    expect(emit).not.toHaveBeenCalled();
  });

  it('no presenta como conciliado un trabajo ajeno', async () => {
    await expect(processJob({ name: 'otro' })).rejects.toThrow(/desconocido/);
    expect(request).not.toHaveBeenCalled();
  });

  it('la alerta distingue cobertura incompleta de conteos imposibles', async () => {
    respond({ ...complete, checked: 7, checked_entries: 30 });
    await cron();
    expect(emit.mock.calls[0][0]).toMatchObject({
      message: expect.stringMatching(/7\/1205 cuentas.*30\/2050 movimientos/),
      metadata: { code: 'partial', checked: 7, checked_entries: 30 },
    });
    respond({ ...complete, checked: complete.accounts + 1 });
    await cron();
    expect(emit.mock.calls[1][0].metadata).toEqual({ code: 'malformed' });
    expect(add.mock.calls[0][2].jobId).toEqual(add.mock.calls[1][2].jobId);
  });

  it.each([
    ['sobrante', { ledger_cents: complete.wallet_cents + 1, difference_cents: 1 }],
    ['faltante', { ledger_cents: complete.wallet_cents - 1, difference_cents: -1 }],
    ['cuentas compensadas', { invalid_accounts: 2 }],
    ['cadena rota', { invalid_entries: 1 }],
    ['recarga o retiro sin conciliar', { invalid_requests: 1 }],
    ['transferencia sin pareja', { invalid_transfers: 1 }],
    ['partida con fichas sin conciliar', { invalid_games: 1 }],
  ])('alerta y falla el trabajo por %s sin volver a encolar', async (_name, changes) => {
    const report = { ...complete, ...changes, alerts_created: 1 };
    respond(report);
    await cron();
    expect(signalCritical).toHaveBeenCalledExactlyOnceWith('critical');
    // La base ya registró la alerta y su auditoría, incluso si se perdió el acuse.
    expect(emit).not.toHaveBeenCalled();
    respond({ ...report, alerts_created: 0 });
    await expect(worker()).rejects.toThrow(/descuadre/i);
    expect(signalCritical).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
  });

  it.each([
    null, {}, [], [complete], { ...complete, private: 'privado' }, { ...complete, checked: 1204 },
    { ...complete, checked: 1206 }, { ...complete, checked_entries: 0 },
    { ...complete, invalid_games: -1 }, { ...complete, invalid_accounts: 1.5 },
    { ...complete, invalid_requests: -1 }, { ...complete, invalid_requests: undefined },
    { ...complete, invalid_accounts: 1206 }, { ...complete, invalid_entries: 2051 }, { ...complete, alerts_created: 2 },
    { ...complete, invalid_transfers: '0' }, { ...complete, invalid_entries: null },
    { ...complete, rake_cents: undefined }, { ...complete, ledger_cents: Number.MAX_SAFE_INTEGER + 1 },
    { ...complete, wallet_cents: -1, ledger_cents: -1 }, { ...complete, difference_cents: 1 },
    { ...complete, accounts: 0, checked: 0 }, { ...empty, wallet_cents: 1, ledger_cents: 1 },
    { ...empty, ledger_entries: 1, checked_entries: 1 }, { ...complete, alerts_created: 1 },
    { ...complete, volume_24h_cents: -1 }, { ...complete, alerts_created: -1 },
    { ...empty, ledger_cents: 1, difference_cents: 1 }, { ...empty, rake_cents: 1 },
    { ...empty, volume_24h_cents: 1 },
  ])('no certifica respuestas parciales o incoherentes (caso %#)', async report => {
    respond(report);
    await cron();
    expect(emit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ severity: 'critical', category: 'integrity_error' }));
    expect(add).toHaveBeenCalledExactlyOnceWith('reconcile', {}, expect.objectContaining({
      delay: 60_000, jobId: expect.any(String), removeOnComplete: 10, removeOnFail: 5,
    }));
    await expect(worker()).rejects.toThrow(/incompleta/i);
    expect(add).toHaveBeenCalledOnce();
    expect(console.info).not.toHaveBeenCalled();
    expect(JSON.stringify([emit.mock.calls, vi.mocked(console.error).mock.calls])).not.toContain('privado');
  });

  it('el reintento válido permite terminar solo su propio trabajo y conserva la alerta inicial', async () => {
    request.mockRejectedValueOnce(new Error('privado'));
    await cron();
    expect(add).toHaveBeenCalledOnce();
    await expect(worker()).resolves.toEqual(complete);
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toMatchObject({ category: 'integrity_error' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each(['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL'])('falla sin %s incluso en el worker', async key => {
    vi.stubEnv(key, '');
    await cron();
    await expect(worker()).rejects.toThrow(/incompleta/i);
    expect(request).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('si falta Redis registra la incidencia de cola sin exponer el mensaje de conexión', async () => {
    respond(null);
    add.mockRejectedValueOnce(new Error('privado'));
    await cron();
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0]).toMatchObject({ category: 'integrity_error', severity: 'critical' });
    expect(emit.mock.calls[1][0].dedupe_key).not.toBe(emit.mock.calls[0][0].dedupe_key);
    expect(events).toHaveLength(3);
    events.forEach(notify => notify(new Error('privado')));
    expect(JSON.stringify([emit.mock.calls, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain('privado');
  });

  it('el reintento que se queda esperando Redis tiene un plazo de espera', async () => {
    respond(null);
    add.mockReturnValueOnce(new Promise(() => {}));
    const run = cron();
    await vi.advanceTimersByTimeAsync(5_000);
    await run;
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('una alerta sin respuesta no bloquea la cola ni la siguiente conciliación', async () => {
    respond(null);
    let finish!: () => void;
    emit.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const run = cron();
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(add).toHaveBeenCalledOnce();
      respond(complete);
      await expect(worker()).resolves.toEqual(complete);
    } finally {
      finish();
      await run;
    }
  });

  it('las alertas fallidas no tapan la incidencia ni exponen detalles del proveedor', async () => {
    respond(null);
    emit.mockRejectedValue(new Error('privado'));
    await cron();
    await expect(worker()).rejects.toThrow(/incompleta/i);
    expect(add).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('privado');
  });

  it('si se solapan el trabajo y el cron comparten una sola consulta y una alerta', async () => {
    respond({ ...complete, invalid_accounts: 2, alerts_created: 2 });
    await Promise.all([cron(), expect(worker()).rejects.toThrow(/descuadre/i)]);
    expect(request).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
    expect(signalCritical).toHaveBeenCalledOnce();
  });
});
