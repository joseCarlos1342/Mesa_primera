import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { createClient } from '@supabase/supabase-js';

// ── Hoisted: mock supabase and capture insert calls ──
const { mockInsert, mockFrom } = vi.hoisted(() => {
  return {
    mockInsert: vi.fn().mockReturnValue({ then: (cb: any) => cb({ error: null }) }),
    mockFrom: vi.fn(),
  };
});

// Also provide an async-friendly mock for emitAsync tests
const mockInsertAsync = vi.fn().mockResolvedValue({ error: null });

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    from: mockFrom.mockReturnValue({
      insert: mockInsert,
    }),
  })),
}));

// Ensure the service-role key is set so the AlertService initializes its client
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key');
vi.stubEnv('SUPABASE_URL', 'http://localhost:54321');

// Need to import AFTER mocks are set up
let AlertService: typeof import('../AlertService.js').AlertService;
beforeAll(async () => {
  AlertService = (await import('../AlertService.js')).AlertService;
});

describe('AlertService', () => {
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('señal externa optativa y acotada, sin contenido privado ni redirecciones', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const payload = { severity: 'critical' as const, category: 'private-id', title: 'privado', message: 'privado' };
    try {
      vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo');
      vi.stubEnv('OPS_ALERT_WEBHOOK_URL', 'https://example.invalid/hook');
      vi.stubEnv('MESA_BETA_ALERT_WEBHOOK_SHA256', '');
      AlertService.emit(payload);
      expect(fetchMock).not.toHaveBeenCalled();
      vi.stubEnv('MESA_BETA_ALERT_WEBHOOK_SHA256', createHash('sha256').update('https://example.invalid/hook').digest('hex'));
      vi.stubEnv('OPS_ALERT_WEBHOOK_URL', 'https://example.invalid/otro');
      AlertService.emit(payload);
      expect(fetchMock).not.toHaveBeenCalled();
      vi.stubEnv('OPS_ALERT_WEBHOOK_URL', 'http://example.invalid/private');
      AlertService.emit(payload);
      expect(fetchMock).not.toHaveBeenCalled();
      vi.stubEnv('OPS_ALERT_WEBHOOK_URL', 'https://example.invalid/hook');
      AlertService.emit({ ...payload, severity: 'info' });
      expect(fetchMock).not.toHaveBeenCalled();
      AlertService.emit(payload);
      await AlertService.emitAsync(payload);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('https://example.invalid/hook', expect.objectContaining({
        method: 'POST', redirect: 'error', signal: expect.any(AbortSignal),
      }));
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ service: 'mesa', event: 'critical' });
      fetchMock.mockRejectedValueOnce(new Error('url-privada'));
      await AlertService.emitAsync({ ...payload, category: 'notifications' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('url-privada');
    } finally {
      vi.unstubAllEnvs();
      fetchMock.mockRestore();
    }
  });

  it('el webhook fallido descarta el cuerpo, tolera el error al cerrarlo y protege el contenido', async () => {
    vi.resetModules();
    const endpoint = 'https://example.invalid/hook';
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','test');
    vi.stubEnv('OPS_ALERT_WEBHOOK_URL',endpoint);
    vi.stubEnv('MESA_BETA_TARGET','beta1-demo');
    vi.stubEnv('MESA_BETA_ALERT_WEBHOOK_SHA256',createHash('sha256').update(endpoint).digest('hex'));
    const reply = new Response('privado',{status:503});
    const cancel=vi.spyOn(reply.body!,'cancel').mockRejectedValue(new Error('privado'));
    const fetchMock=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(reply)
      .mockImplementationOnce(()=>{throw new Error('privado');});
    try {
      const {AlertService: local}=await import('../AlertService.js');
      expect(createClient).toHaveBeenCalledWith('http://127.0.0.1:54321','test',expect.any(Object));
      local.emit({severity:'critical',category:'notifications',title:'privado'});
      await vi.waitFor(()=>expect(cancel).toHaveBeenCalledTimes(1));
      expect(consoleErrorSpy).toHaveBeenCalledWith('[AlertService] El canal externo rechazó la señal.');
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({service:'mesa',event:'notifications'});
      local.signalCritical('critical');
      expect(consoleErrorSpy).toHaveBeenCalledWith('[AlertService] Configuración del canal externo inválida.');
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('privado');
    } finally {
      fetchMock.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('no aborta al importar si falla la inicialización del cliente de alertas', async () => {
    vi.resetModules();
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
    vi.mocked(createClient).mockImplementationOnce(() => { throw new Error('secreto-url-invalida'); });
    const imported = await import('../AlertService.js');
    expect(() => imported.AlertService.emit({ severity: 'critical', category: 'recovery', title: 'Sin conexión' })).not.toThrow();
    await expect(imported.AlertService.emitAsync({ severity: 'critical', category: 'recovery', title: 'Sin conexión' })).resolves.toBeUndefined();
    expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('secreto-url-invalida');
    vi.resetModules();
  });

  // ── emit() ──────────────────────────────────────────────

  describe('emit', () => {
    it('registra la gravedad sin publicar el mensaje de la alerta', () => {
      AlertService.emit({
        severity: 'critical',
        category: 'settlement',
        title: 'Test alert',
        message: 'Details here',
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[ServerAlert]'),
      );
      expect(JSON.stringify(consoleWarnSpy.mock.calls)).not.toMatch(/Test alert|Details here/);
    });

    it('uses 🚨 prefix for critical severity', () => {
      AlertService.emit({
        severity: 'critical',
        category: 'test',
        title: 'Critical!',
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('🚨'),
      );
    });

    it('uses ⚠️ prefix for warning severity', () => {
      AlertService.emit({
        severity: 'warning',
        category: 'test',
        title: 'Warning!',
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('⚠️'),
      );
    });

    it('uses ℹ️ prefix for info severity', () => {
      AlertService.emit({
        severity: 'info',
        category: 'test',
        title: 'Info!',
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('ℹ️'),
      );
    });

    it('persists alert to server_alerts table', () => {
      AlertService.emit({
        severity: 'critical',
        category: 'settlement',
        title: 'Persist test',
        message: 'msg',
        metadata: { key: 'val' },
        room_id: 'room-1',
        game_id: 'game-1',
        player_id: 'player-1',
      });

      expect(mockFrom).toHaveBeenCalledWith('server_alerts');
      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'critical',
          category: 'settlement',
          title: 'Persist test',
          message: 'msg',
          metadata: { key: 'val' },
          room_id: 'room-1',
          game_id: 'game-1',
          player_id: 'player-1',
        }),
      );
    });

    it('defaults nullable fields to null', () => {
      AlertService.emit({
        severity: 'info',
        category: 'test',
        title: 'Defaults',
      });

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          message: null,
          metadata: {},
          room_id: null,
          game_id: null,
          player_id: null,
        }),
      );
    });

    it('logs error when insert fails but does not throw', () => {
      mockInsert.mockReturnValueOnce({
        then: (cb: any) => cb({ error: { message: 'insert failed' } }),
      });

      // Should not throw
      AlertService.emit({
        severity: 'critical',
        category: 'test',
        title: 'Fail test',
      });

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[AlertService]'),
      );
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('insert failed');
    });
  });

  // ── Convenience helpers ─────────────────────────────────

  describe('identity', () => {
    it('emits a warning alert for playerless identity', () => {
      AlertService.identity('Player1', 'sess-123', 'room-abc');

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'warning',
          category: 'identity',
          room_id: 'room-abc',
        }),
      );
    });
  });

  describe('settlementFailed', () => {
    it('emits a critical alert with game and player identifiers', () => {
      AlertService.settlementFailed('Nick', 'user-1', 'game-1', 'timeout', 'room-1');

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'critical',
          category: 'settlement',
          game_id: 'game-1',
          player_id: 'user-1',
          room_id: 'room-1',
        }),
      );
    });
  });

  describe('refundFailed', () => {
    it('emits a critical alert with amount and error metadata', () => {
      AlertService.refundFailed('user-1', 50000, 'game-1', 'ledger locked', 'room-1');

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'critical',
          category: 'refund',
          player_id: 'user-1',
          metadata: expect.objectContaining({ amount: 50000, error: 'ledger locked' }),
        }),
      );
    });
  });

  describe('recoveryManualReview', () => {
    it('persiste la alerta con una clave de deduplicación por juego', async () => {
      const upsert = vi.fn().mockResolvedValue({ error: null });
      mockFrom.mockReturnValueOnce({ upsert });

      await AlertService.recoveryManualReview('game-1', 'room-1');

      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'recovery_checkpoint',
          game_id: 'game-1',
          dedupe_key: 'recovery-manual-review:game-1',
        }),
        { onConflict: 'dedupe_key', ignoreDuplicates: true },
      );
    });
  });

  describe('discrepancy', () => {
    it('emits a critical alert with wallet vs ledger balances', () => {
      AlertService.discrepancy('user-1', 100000, 90000);

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'critical',
          category: 'discrepancy',
          player_id: 'user-1',
          metadata: expect.objectContaining({
            walletBalance: 100000,
            ledgerBalance: 90000,
            diff: 10000,
          }),
        }),
      );
    });
  });

  describe('collusion', () => {
    it('emits a warning alert listing suspicious pairs', () => {
      const pairs = [
        { player_1: 'A', player_2: 'B', count: 15 },
        { player_1: 'C', player_2: 'D', count: 12 },
      ];
      AlertService.collusion(pairs);

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: 'warning',
          category: 'collusion',
          metadata: expect.objectContaining({ pairs }),
        }),
      );
    });

    it('includes pair count in title', () => {
      AlertService.collusion([{ player_1: 'A', player_2: 'B', count: 10 }]);

      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining('1 pares'),
        }),
      );
    });
  });

  // ── emitAsync ───────────────────────────────────────────

  describe('emitAsync', () => {
    beforeEach(() => {
      mockInsertAsync.mockResolvedValue({ error: null });
      // Switch mockFrom to return the async insert for emitAsync tests
      mockFrom.mockReturnValue({ insert: mockInsertAsync });
    });

    afterEach(() => {
      // Restore the sync insert mock
      mockFrom.mockReturnValue({ insert: mockInsert });
    });

    it('succeeds on first try without retries', async () => {
      await AlertService.emitAsync({
        severity: 'critical',
        category: 'test',
        title: 'First try OK',
      });

      expect(mockInsertAsync).toHaveBeenCalledTimes(1);
    });

    it('retries critical alerts up to 2 times on failure', async () => {
      mockInsertAsync
        .mockResolvedValueOnce({ error: { message: 'fail 1' } })
        .mockResolvedValueOnce({ error: { message: 'fail 2' } })
        .mockResolvedValueOnce({ error: null });

      await AlertService.emitAsync({
        severity: 'critical',
        category: 'test',
        title: 'Retry test',
      });

      expect(mockInsertAsync).toHaveBeenCalledTimes(3);
    });

    it('does NOT retry non-critical alerts', async () => {
      mockInsertAsync.mockResolvedValueOnce({ error: { message: 'fail' } });

      await AlertService.emitAsync({
        severity: 'warning',
        category: 'test',
        title: 'No retry',
      });

      expect(mockInsertAsync).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to persist alert after retries'),
      );
    });

    it('logs error after all retries exhausted', async () => {
      mockInsertAsync.mockResolvedValue({ error: { message: 'persistent failure' } });

      await AlertService.emitAsync({
        severity: 'critical',
        category: 'test',
        title: 'Exhaust retries',
      });

      expect(mockInsertAsync).toHaveBeenCalledTimes(3);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to persist alert after retries'),
      );
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('persistent failure');
    });

    it('uses ℹ️ prefix for async info severity', async () => {
      await AlertService.emitAsync({
        severity: 'info',
        category: 'test',
        title: 'Async info',
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('ℹ️'),
      );
      expect(mockInsertAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe('initialization without service role key', () => {
    it('logs alerts but does not persist when SUPABASE_SERVICE_ROLE_KEY is absent', async () => {
      const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const originalSupabaseUrl = process.env.SUPABASE_URL;
      vi.resetModules();
      vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
      vi.stubEnv('SUPABASE_URL', 'http://localhost:54321');
      mockFrom.mockClear();
      mockInsert.mockClear();
      mockInsertAsync.mockClear();

      try {
        const { AlertService: AlertServiceWithoutKey } = await import('../AlertService.js');

        AlertServiceWithoutKey.emit({
          severity: 'warning',
          category: 'test',
          title: 'No key sync',
        });
        await AlertServiceWithoutKey.emitAsync({
          severity: 'info',
          category: 'test',
          title: 'No key async',
        });

        expect(consoleWarnSpy).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(consoleWarnSpy.mock.calls)).not.toContain('No key');
        expect(mockFrom).not.toHaveBeenCalled();
        expect(mockInsert).not.toHaveBeenCalled();
        expect(mockInsertAsync).not.toHaveBeenCalled();
      } finally {
        if (originalServiceRoleKey === undefined) {
          delete process.env.SUPABASE_SERVICE_ROLE_KEY;
        } else {
          vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', originalServiceRoleKey);
        }
        if (originalSupabaseUrl === undefined) {
          delete process.env.SUPABASE_URL;
        } else {
          vi.stubEnv('SUPABASE_URL', originalSupabaseUrl);
        }
        vi.resetModules();
      }
    });
  });
});
