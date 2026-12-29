import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { schedule, rpc, abortSignal, failed } = vi.hoisted(() => ({
  schedule: vi.fn(), rpc: vi.fn(), abortSignal: vi.fn(), failed: vi.fn(),
}));
vi.mock('node-cron', () => ({ default: { schedule } }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc }) }));
vi.mock('../../services/AlertService', () => ({ AlertService: { integrityScanFailed: failed } }));

import { startAntiCollusionCron } from '../antiCollusion';

describe('Barrido de integridad', () => {
  let run: () => Promise<void>;
  beforeEach(() => {
    vi.resetAllMocks();
    rpc.mockReturnValue({ abortSignal });
    failed.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    startAntiCollusionCron();
    run = schedule.mock.calls[0][1];
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([[0,0],[1,0],[12,2]])('espera una sola transacción para %i alertas y %i críticas', async (created,critical) => {
    expect(schedule).toHaveBeenCalledExactlyOnceWith('0 */2 * * *',expect.any(Function));
    abortSignal.mockResolvedValue({ data:{created,critical},error:null });
    await run();
    expect(rpc).toHaveBeenCalledExactlyOnceWith('scan_game_integrity');
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(failed).not.toHaveBeenCalled();
  });

  it.each([null,[],{created:1.5,critical:1},{created:-1,critical:0},{created:1,critical:-1},
    {created:1,critical:2},{created:1,critical:'1'}])('trata la respuesta %j como incierta', async data => {
    abortSignal.mockResolvedValue({data,error:null});
    await run();
    expect(failed).toHaveBeenCalledOnce();
  });

  it.each(['RPC','transporte','alerta'])('informa del fallo de %s sin registrar el contenido de la petición',async mode=>{
    const error=Error('contenido confidencial');
    if (mode==='RPC') abortSignal.mockResolvedValue({data:{created:0,critical:0},error});
    else abortSignal.mockRejectedValue(error);
    if (mode==='alerta') failed.mockRejectedValue(error);
    await expect(run()).resolves.toBeUndefined();
    expect(failed).toHaveBeenCalledExactlyOnceWith();
    expect(console.error).toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).not.toContain(error.message);
  });
});
