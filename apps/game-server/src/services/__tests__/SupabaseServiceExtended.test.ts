import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Hoisted: set env vars + create mock refs BEFORE module evaluation ──
const { mockRpc, mockFrom, mockGetUser, mockReplayFileSave, mockReplayGetMonthDir, mockRedis } = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.SUPABASE_URL = 'http://localhost:54321';

  return {
    mockRpc: vi.fn(),
    mockFrom: vi.fn(),
    mockGetUser: vi.fn(),
    mockReplayFileSave: vi.fn().mockReturnValue(true),
    mockReplayGetMonthDir: vi.fn().mockReturnValue('2026-04'),
      mockRedis: {
        get: vi.fn(),
        getdel: vi.fn(),
        del: vi.fn(),
      },
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
    rpc: mockRpc,
    from: mockFrom.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
      limit: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      insert: vi.fn().mockResolvedValue({ error: null }),
      upsert: vi.fn().mockResolvedValue({ error: null }),
    }),
  })),
}));

vi.mock('../ReplayFileService', () => ({
  ReplayFileService: {
    save: mockReplayFileSave,
    getMonthDirFor: mockReplayGetMonthDir,
  },
}));

vi.mock('../redis', () => ({
  redis: mockRedis,
}));

import { SupabaseService } from '../SupabaseService';

describe('SupabaseService — Extended Coverage', () => {
  it('limita el directorio a apodos públicos y nunca devuelve datos privados o avatares externos', async () => {
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), ilike: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), range: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValueOnce({ data: [
        { id: 'a', username: 'Ana', avatar_url: 'as-oros', phone: 'privado' },
        { id: 'b', username: 'Beto', avatar_url: 'https://example.org/externo' },
        { id: 'yo', username: 'Yo' }, { id: 'x', username: 'nuevo@example.org' },
        { id: 'y', username: '123456789' }, { id: 'z', username: '+1234567' },
      ] }).mockResolvedValueOnce({ error: new Error('offline') }),
    };
    mockFrom.mockReturnValueOnce(query).mockReturnValueOnce(query);
    await expect(SupabaseService.directoryPlayers('yo', { page: 1, query: 'a_b' })).resolves.toEqual([
      { id: 'a', name: 'Ana', avatar: 'as-oros' }, { id: 'b', name: 'Beto', avatar: null },
    ]);
    expect(query.select).toHaveBeenCalledWith('id,username,avatar_url');
    expect(query.eq).toHaveBeenCalledWith('role', 'player');
    expect(query.neq).toHaveBeenCalledWith('id', 'yo');
    expect(query.range).toHaveBeenCalledWith(20, 40);
    expect(query.ilike).toHaveBeenCalledWith('username', '%a\\_b%');
    await expect(SupabaseService.directoryPlayers('yo', { id: 'a' })).rejects.toThrow('directorio');
    expect(query.eq).toHaveBeenCalledWith('id', 'a');
  });

  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  describe('ledger RPC helpers', () => {
    it('awardPot delegates payout and rake to the atomic award_pot RPC', async () => {
      mockRpc.mockResolvedValue({ data: { balance_after: 125000 }, error: null });

      await expect(SupabaseService.awardPot('winner-1', 95000, 5000, 'game-1', 'table-1', {
        roomId: 'room-1',
        tableName: 'Mesa Principal',
        playersPresent: [{ odisplayName: 'Ana' }],
      })).resolves.toEqual({ success: true, balance_after: 125000 });

      expect(mockRpc).toHaveBeenCalledWith('award_pot', expect.objectContaining({
        p_winner_id: 'winner-1',
        p_payout: 95000,
        p_rake: 5000,
        p_game_id: 'game-1',
        p_table_id: 'table-1',
        p_pot_details: expect.objectContaining({
          payout: 95000,
          rake: 5000,
          total: 100000,
          table_id: 'table-1',
          room_id: 'room-1',
          table_name: 'Mesa Principal',
          players_present: [{ odisplayName: 'Ana' }],
          commission_pct: 0.05,
          operation_id: expect.any(String),
        }),
      }));
    });

    it('awardPot returns a structured failure for logical RPC errors', async () => {
      mockRpc.mockResolvedValue({ data: { error: 'duplicate payout' }, error: null });

      await expect(SupabaseService.awardPot('winner-1', 95000, 5000, 'game-1')).resolves.toEqual({
        success: false,
        error: 'Error: duplicate payout',
      });
    });

    it('no imprime la identidad, el saldo ni el texto del error RPC', async () => {
      mockRpc.mockRejectedValueOnce(new Error('secreto-de-prueba'));
      await SupabaseService.awardPot('jugador-privado', 95000, 5000, 'game-1');
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toMatch(/secreto-de-prueba|jugador-privado|95000/);
    });

    it('recordBet writes a debit ledger entry with phase metadata', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
      mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({
        data: { success: true, ledger_id: 'entry-1', balance_before: 100000, balance_after: 75000 },
        error: null,
      }) });

      await expect(SupabaseService.recordBet('user-1', 25000, 'game-1', 'table-ignored', {
        roomId: 'room-1',
        tableName: 'Mesa Principal',
        phase: 'GUERRA',
      })).resolves.toEqual({ success: true, balance_after: 75000 });

      expect(mockRpc).toHaveBeenCalledWith('process_ledger_entry', {
        p_user_id: 'user-1',
        p_amount_cents: 25000,
        p_type: 'bet',
        p_direction: 'debit',
        p_game_id: 'game-1',
        p_table_id: 'table-ignored',
        p_description: 'Apuesta en mesa (GUERRA)',
        p_reference_id: 'bet-game-1-1700000000000',
        p_metadata: { room_id: 'room-1', table_name: 'Mesa Principal', phase: 'GUERRA' },
      });
    });

    it('recordBet marks insufficient-balance RPC rejections', async () => {
      mockRpc.mockResolvedValue({ data: { error: 'saldo insuficiente' }, error: null });

      await expect(SupabaseService.recordBet('user-1', 25000, 'game-1')).resolves.toEqual({
        success: false,
        error: 'saldo insuficiente',
        isBalanceError: true,
      });
    });

    it.each([
      { data: { success: true, idempotent: true, ledger_id: 'entry-1', balance_before: 100000, balance_after: 75000 }, error: null, expected: { success: true, balance_after: 75000 } },
      { data: null, error: null, expected: { success: false, uncertain: true } },
      { data: { success: true }, error: null, expected: { success: false, uncertain: true } },
      { data: { success: true, ledger_id: 'entry-1', balance_before: 100000, balance_after: 74000 }, error: null, expected: { success: false, uncertain: true } },
      { data: null, error: { message: 'timeout' }, expected: { success: false, uncertain: true } },
      { data: { error: 'La referencia ya pertenece a otra operación' }, error: null, expected: { success: false, requiresReview: true } },
    ])('clasifica el acuse del PIQUE antes de tocar fichas: $expected', async ({ data, error, expected }) => {
      mockRpc.mockResolvedValue({ data, error });
      await expect(SupabaseService.recordBet('user-1', 25000, 'game-1', undefined, {
        phase: 'PIQUE', operationId: 'pique:game-1:1:bet',
      })).resolves.toMatchObject(expected);
    });

    it.each(['APUESTA_4_CARTAS', 'JUEGO_VALIDACION', 'GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL'])('no simula confirmación con acuse incompleto de %s', async phase => {
      mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: { success: true }, error: null }) });
      await expect(SupabaseService.recordBet('user-1', 25000, 'game-1', undefined, {
        phase, operationId: 'stable-bet',
      })).resolves.toMatchObject({ success: false, uncertain: true });
    });

    it('no admite que un premio o devolución de cuatro cartas confirme sin recibo', async () => {
      mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: { success: true }, error: null }) });
      await expect(SupabaseService.awardPot('winner-1', 95000, 5000, 'game-1', undefined,
        { operationId: 'pique-apuesta4-game-1-winner-1', requireReceipt: true }))
        .resolves.toMatchObject({ success: false });
      await expect(SupabaseService.refundPlayer('user-1', 50000, 'game-1',
        { operationId: 'validation-excess-game-1-user-1', requireReceipt: true }))
        .resolves.toMatchObject({ success: false });
    });

    it('acota cada RPC estricta de cuatro cartas, sin confirmar un aborto de transporte', async () => {
      const signal = new AbortController().signal;
      const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(signal);
      const abortSignal = vi.fn().mockResolvedValue({ data: null, error: { message: 'Request was aborted' }, status: 0 });
      mockRpc.mockReturnValue({ abortSignal });
      try {
        await expect(SupabaseService.recordBet('u', 500, 'g', undefined, { phase: 'APUESTA_4_CARTAS', operationId: 'bet-g' }))
          .resolves.toMatchObject({ success: false, uncertain: true });
        await expect(SupabaseService.refundPlayer('u', 400, 'g', { operationId: 'uncalled-g', requireReceipt: true }))
          .resolves.toMatchObject({ success: false });
        await expect(SupabaseService.awardPot('u', 1900, 100, 'g', undefined, { operationId: 'early-end-pot-g', requireReceipt: true }))
          .resolves.toMatchObject({ success: false });
        expect(deadline.mock.calls).toEqual([[10_000], [10_000], [10_000]]);
        expect(abortSignal.mock.calls).toEqual([[signal], [signal], [signal]]);
        expect(mockRpc).toHaveBeenCalledTimes(3);
      } finally {
        deadline.mockRestore();
      }
    });

    it('transferPiqueBanda sends all losers through the atomic banda RPC', async () => {
      mockRpc.mockResolvedValue({ data: { total_banda: 20000, payout: 19000, rake: 1000 }, error: null });

      await expect(SupabaseService.transferPiqueBanda('winner-1', [
        { userId: 'loser-1', amountCents: 10000 },
        { userId: 'loser-2', amountCents: 10000 },
      ], 'game-1', { roomId: 'room-1', tableName: 'Mesa Principal' })).resolves.toEqual({
        success: true,
        totalBanda: 20000,
        payout: 19000,
        rake: 1000,
      });

      expect(mockRpc).toHaveBeenCalledWith('transfer_pique_banda', {
        p_transfer_id: 'game-1',
        p_winner_id: 'winner-1',
        p_losers: [
          { user_id: 'loser-1', amount_cents: 10000 },
          { user_id: 'loser-2', amount_cents: 10000 },
        ],
        p_game_id: 'game-1',
        p_metadata: { room_id: 'room-1', table_name: 'Mesa Principal', reason: 'banda' },
      });
    });

    it('no ejecuta movimientos no atomicos cuando falla la liquidacion atomica', async () => {
      mockRpc.mockResolvedValueOnce({ data: { error: 'rpc unavailable' }, error: null });

      await expect(SupabaseService.transferPiqueBanda('winner-1', [
        { userId: 'loser-1', amountCents: 10000 },
        { userId: 'loser-2', amountCents: 0 },
        { userId: 'loser-3', amountCents: 10000 },
      ], 'game-1', { roomId: 'room-1', tableName: 'Mesa Principal' })).resolves.toEqual({
        success: false,
        error: 'Error: rpc unavailable',
      });

      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).not.toHaveBeenCalledWith('process_ledger_entry', expect.anything());
      expect(mockRpc).not.toHaveBeenCalledWith('award_pot', expect.anything());
    });
  });

  // ── updatePlayerStats ─────────────────────────────────────

  describe('updatePlayerStats', () => {
    it('inserts a new stats row when player has no existing stats', async () => {
      // .single() → no existing stat
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: null, error: null }),
        insert: vi.fn().mockResolvedValue({ error: null }),
      });

      await SupabaseService.updatePlayerStats('user-1', true, 50000, 5000, 'primera');

      expect(mockFrom).toHaveBeenCalledWith('player_stats');
      const insertCall = mockFrom.mock.results[0].value.insert;
      expect(insertCall).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'user-1',
          games_played: 1,
          games_won: 1,
          total_won_cents: 50000,
          total_rake_paid_cents: 5000,
          current_streak: 1,
          best_streak: 1,
          primeras_count: 1,
          chivos_count: 0,
          segundas_count: 0,
        }),
      );
    });

    it('updates existing stats incrementally on win', async () => {
      const existingStat = {
        games_played: 10,
        games_won: 5,
        total_won_cents: 300000,
        total_lost_cents: 100000,
        total_rake_paid_cents: 30000,
        current_streak: 2,
        best_streak: 3,
        primeras_count: 1,
        chivos_count: 0,
        segundas_count: 0,
      };

      const mockUpdate = vi.fn().mockReturnThis();
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: existingStat, error: null }),
        update: mockUpdate,
      });
      // The chained .eq after .update
      mockUpdate.mockReturnValue({ eq: mockEq });

      await SupabaseService.updatePlayerStats('user-1', true, 50000, 5000, null);

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          games_played: 11,
          games_won: 6,
          total_won_cents: 350000,
          total_rake_paid_cents: 35000,
          current_streak: 3,
          best_streak: 3, // 3 is still >= new streak (3)
        }),
      );
    });

    it('resets current streak to 0 on loss', async () => {
      const existingStat = {
        games_played: 5,
        games_won: 3,
        total_won_cents: 200000,
        total_lost_cents: 50000,
        total_rake_paid_cents: 15000,
        current_streak: 2,
        best_streak: 4,
        primeras_count: 0,
        chivos_count: 0,
        segundas_count: 0,
      };

      const mockUpdate = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: existingStat, error: null }),
        update: mockUpdate,
      });

      await SupabaseService.updatePlayerStats('user-1', false, 0, 5000, null);

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          current_streak: 0,
          best_streak: 4, // unchanged since 0 < 4
          games_won: 3, // unchanged on loss
        }),
      );
    });

    it('updates best_streak when new streak exceeds previous best', async () => {
      const existingStat = {
        games_played: 5,
        games_won: 4,
        total_won_cents: 200000,
        total_lost_cents: 0,
        total_rake_paid_cents: 15000,
        current_streak: 4,
        best_streak: 4,
        primeras_count: 0,
        chivos_count: 0,
        segundas_count: 0,
      };

      const mockUpdate = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: existingStat, error: null }),
        update: mockUpdate,
      });

      await SupabaseService.updatePlayerStats('user-1', true, 50000, 5000, null);

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          current_streak: 5,
          best_streak: 5,
        }),
      );
    });

    it('increments special play counters correctly', async () => {
      const existingStat = {
        games_played: 1, games_won: 0,
        total_won_cents: 0, total_lost_cents: 0,
        total_rake_paid_cents: 0,
        current_streak: 0, best_streak: 0,
        primeras_count: 2, chivos_count: 1, segundas_count: 3,
      };

      const mockUpdate = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: existingStat, error: null }),
        update: mockUpdate,
      });

      await SupabaseService.updatePlayerStats('user-1', true, 0, 0, 'chivo');

      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          primeras_count: 2, // unchanged
          chivos_count: 2,   // incremented
          segundas_count: 3, // unchanged
        }),
      );
    });

    it('handles DB error gracefully without throwing', async () => {
      mockFrom.mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockRejectedValue(new Error('DB down')),
      });

      // Should not throw
      await SupabaseService.updatePlayerStats('user-1', true, 0, 0, null);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Error updating stats'),
      );
    });
  });

  // ── refundPlayer ──────────────────────────────────────────

  describe('refundPlayer', () => {
    it('returns success immediately for zero amount (no-op)', async () => {
      const result = await SupabaseService.refundPlayer('user-1', 0, 'game-1');
      expect(result).toEqual({ success: true });
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('returns success immediately for negative amount', async () => {
      const result = await SupabaseService.refundPlayer('user-1', -100, 'game-1');
      expect(result).toEqual({ success: true });
    });

    it('calls process_ledger_entry RPC with credit direction', async () => {
      mockRpc.mockResolvedValue({ data: { balance_after: 500000 }, error: null });

      const result = await SupabaseService.refundPlayer('user-1', 50000, 'game-1', {
        roomId: 'room-1',
        reason: 'Room closed',
      });

      expect(mockRpc).toHaveBeenCalledWith('process_ledger_entry', expect.objectContaining({
        p_user_id: 'user-1',
        p_amount_cents: 50000,
        p_type: 'refund',
        p_direction: 'credit',
      }));
      expect(result.success).toBe(true);
      expect(result.balance_after).toBe(500000);
    });

    it('returns failure when RPC returns data.error', async () => {
      mockRpc.mockResolvedValue({ data: { error: 'User frozen' }, error: null });

      const result = await SupabaseService.refundPlayer('user-1', 50000, 'game-1');
      expect(result.success).toBe(false);
      expect(result.error).toContain('User frozen');
    });

    it('returns failure on RPC exception', async () => {
      mockRpc.mockResolvedValue({ data: null, error: { message: 'timeout' } });

      const result = await SupabaseService.refundPlayer('user-1', 50000, 'game-1');
      expect(result.success).toBe(false);
    });
  });

  describe('catálogo de mesas de Beta 1', () => {
    it('busca por nombre exacto, actividad y fila única, sin aceptar errores junto al resultado', async () => {
      const row = { id: 'mesa-a' };
      const query = {
        select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValueOnce({ data: row, error: null })
          .mockResolvedValueOnce({ data: row, error: {} }).mockRejectedValueOnce(new Error('offline')),
      };
      mockFrom.mockReturnValue(query);
      await expect(SupabaseService.getBetaTable('Norte')).resolves.toEqual(row);
      expect(query.eq).toHaveBeenCalledWith('name', 'Norte');
      expect(query.eq).toHaveBeenCalledWith('is_active', true);
      await expect(SupabaseService.getBetaTable('Norte')).resolves.toBeNull();
      await expect(SupabaseService.getBetaTable('Norte')).resolves.toBeNull();
    });

    it('guarda cada partida en su mesa autorizada y nunca crea una por defecto', async () => {
      const upsert = vi.fn().mockResolvedValue({ error: null });
      mockFrom.mockReturnValue({ upsert });
      await expect(SupabaseService.createGameSession('g1', 'mesa-a')).resolves.toBe(true);
      await expect(SupabaseService.createGameSession('g2', 'mesa-b')).resolves.toBe(true);
      await expect(SupabaseService.createGameSession('g3', undefined)).resolves.toBe(false);
      expect(upsert).toHaveBeenNthCalledWith(1, { id: 'g1', table_id: 'mesa-a', status: 'in_progress' });
      expect(upsert).toHaveBeenNthCalledWith(2, { id: 'g2', table_id: 'mesa-b', status: 'in_progress' });
      expect(mockFrom).not.toHaveBeenCalledWith('tables');
    });
  });

  // ── saveReplay ────────────────────────────────────────────

  it.each([
    [{ id: 'mano', status: 'finished' }, null, true],
    [{ id: 'otra', status: 'finished' }, null, false],
    [null, null, false],
    [null, { code: '23514' }, false],
  ])('cierre confirmado solo para la misma mano %j', async (data, error, expected) => {
    const query = { in: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data, error }) };
    mockFrom.mockReturnValueOnce(query);
    await expect(SupabaseService.finishGameSession('mano')).resolves.toBe(expected);
    expect(query.update).toHaveBeenCalledWith({ status: 'finished' });
    expect(query.eq).toHaveBeenCalledWith('id', 'mano');
    expect(query.in).toHaveBeenCalledWith('status', ['in_progress', 'finished']);
  });

  describe('saveReplay', () => {
    it('saves to filesystem and inserts replay row on success', async () => {
      mockReplayFileSave.mockReturnValue(true);
      mockReplayGetMonthDir.mockReturnValue('2026-04');

      // El replay no modifica el cierre contable de la mano.
      const update = vi.fn().mockReturnThis();
      const eq = vi.fn().mockResolvedValue({ error: null });
      const mockInsert = vi.fn().mockResolvedValue({ error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'games') {
          return { update, eq };
        }
        if (table === 'game_replays') {
          return { insert: mockInsert };
        }
        return {};
      });

      await SupabaseService.saveReplay(
        'game-1', 'seed-123', [{ action: 'deal' }], [{ id: 'p1' }],
        undefined, undefined, undefined, 'room-1', 'Test Table',
      );

      expect(mockReplayFileSave).toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          game_id: 'game-1',
          rng_seed: 'seed-123',
        }),
      );
    });

    it('logs CRITICAL when filesystem save fails', async () => {
      mockReplayFileSave.mockReturnValue(false);

      mockFrom.mockImplementation((table: string) => {
        return { update: vi.fn().mockReturnThis(), eq: vi.fn().mockResolvedValue({ error: null }), insert: vi.fn().mockResolvedValue({ error: null }) };
      });

      await SupabaseService.saveReplay('game-2', 'seed-2', [], []);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('CRITICAL'),
      );
    });

    it('handles game_replays insert failure without throwing', async () => {
      mockReplayFileSave.mockReturnValue(true);
      mockReplayGetMonthDir.mockReturnValue('2026-04');

      mockFrom.mockImplementation((table: string) => {
        if (table === 'games') {
          return { update: vi.fn().mockReturnThis(), eq: vi.fn().mockResolvedValue({ error: null }) };
        }
        if (table === 'game_replays') {
          return { insert: vi.fn().mockResolvedValue({ error: { message: 'duplicate replay' } }) };
        }
        return {};
      });

      // Should not throw
      await SupabaseService.saveReplay('game-dup', 'seed', [], []);

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('replay save failed'),
      );
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('duplicate replay');
    });
  });

  // ── createGameSession ─────────────────────────────────────

  describe('createGameSession', () => {
    it('upserts a game row with in_progress status', async () => {
      const mockUpsert = vi.fn().mockResolvedValue({ error: null });

      mockFrom.mockImplementation((table: string) => {
        if (table === 'games') {
          return { upsert: mockUpsert };
        }
        return {};
      });

      await SupabaseService.createGameSession('game-new', 'table-1');

      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'game-new',
          status: 'in_progress',
        }),
      );
    });

    it('handles error without throwing', async () => {
      mockFrom.mockImplementation((table: string) => {
        if (table === 'games') {
          return { upsert: vi.fn().mockResolvedValue({ error: { message: 'constraint violation' } }) };
        }
        return {};
      });

      await SupabaseService.createGameSession('game-err', 'table-1');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Error creating game session'),
      );
    });
  });

  // ── lookupUserByPhone ─────────────────────────────────────

  describe('lookupUserByPhone', () => {
    it('returns user on successful lookup', async () => {
      mockRpc.mockResolvedValue({
        data: { found: true, user_id: 'user-2', username: 'TestPlayer', avatar_url: 'avatar-ok' },
        error: null,
      });

      const result = await SupabaseService.lookupUserByPhone('+573001234567');

      expect(result.success).toBe(true);
      expect(result.userId).toBe('user-2');
      expect(result.name).toBe('TestPlayer');
      expect(result.avatar_url).toBe('avatar-ok');
    });

    it('normalizes a 10-digit Colombian number', async () => {
      mockRpc.mockResolvedValue({
        data: { found: true, user_id: 'user-3', username: 'Player3' },
        error: null,
      });

      await SupabaseService.lookupUserByPhone('3001234567');

      expect(mockRpc).toHaveBeenCalledWith('lookup_user_by_phone', {
        p_phone: '+573001234567',
      });
    });

    it('normalizes a number starting with 57', async () => {
      mockRpc.mockResolvedValue({
        data: { found: true, user_id: 'user-4', username: 'Player4' },
        error: null,
      });

      await SupabaseService.lookupUserByPhone('573001234567');

      expect(mockRpc).toHaveBeenCalledWith('lookup_user_by_phone', {
        p_phone: '+573001234567',
      });
    });

    it('returns error when user is not found', async () => {
      mockRpc.mockResolvedValue({
        data: { found: false, error: 'No encontrado' },
        error: null,
      });

      const result = await SupabaseService.lookupUserByPhone('3009999999');

      expect(result.success).toBe(false);
      expect(result.error).toContain('No encontrado');
    });

    it('returns error when RPC throws', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: { message: 'function not found' },
      });

      const result = await SupabaseService.lookupUserByPhone('3001234567');

      expect(result.success).toBe(false);
    });

    it('returns error when RPC data is null (unexpected)', async () => {
      mockRpc.mockResolvedValue({ data: null, error: null });

      const result = await SupabaseService.lookupUserByPhone('3001234567');

      expect(result.success).toBe(false);
    });
  });

  describe('financial and access helpers', () => {
    it('creates a game session with in_progress status', async () => {
      const gameQuery = {
        upsert: vi.fn().mockResolvedValue({ error: null }),
      };
      mockFrom.mockImplementation((table: string) => {
        if (table === 'games') return gameQuery;
        throw new Error(`Unexpected table: ${table}`);
      });

      await SupabaseService.createGameSession('game-1', 'table-1');

      expect(mockFrom).toHaveBeenCalledWith('games');
      expect(gameQuery.upsert).toHaveBeenCalledWith({ id: 'game-1', table_id: expect.any(String), status: 'in_progress' });
    });

    it('refundPlayer returns success without RPC for non-positive amounts', async () => {
      await expect(SupabaseService.refundPlayer('user-1', 0, 'game-1')).resolves.toEqual({ success: true });
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('refundPlayer writes a credit ledger entry via process_ledger_entry', async () => {
      vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
      mockRpc.mockResolvedValue({ data: { balance_after: 250000 }, error: null });

      await expect(SupabaseService.refundPlayer('user-1', 50000, 'game-1', {
        roomId: 'room-1',
        tableName: 'Mesa Principal',
        reason: 'room_disposed',
      })).resolves.toEqual({ success: true, balance_after: 250000 });
      expect(mockRpc).toHaveBeenCalledWith('process_ledger_entry', expect.objectContaining({
        p_user_id: 'user-1',
        p_amount_cents: 50000,
        p_type: 'refund',
        p_direction: 'credit',
        p_game_id: 'game-1',
         p_reference_id: 'refund-game-1-user-1-room_disposed',
        p_metadata: { room_id: 'room-1', table_name: 'Mesa Principal', reason: 'room_disposed' },
      }));
      (Date.now as any).mockRestore();
    });

    it('refundPlayer surfaces logical RPC rejection without throwing', async () => {
      mockRpc.mockResolvedValue({ data: { error: 'duplicate refund' }, error: null });

      await expect(SupabaseService.refundPlayer('user-1', 1000, 'game-1')).resolves.toEqual({
        success: false,
        error: 'duplicate refund',
      });
    });

    it('transferFromTable llama a transfer_from_table y devuelve el recibo', async () => {
      mockRpc.mockResolvedValue({
        data: {
          success: true, idempotent: false, recipient_name: 'Ana', sender_balance_after: 90000,
          operation_id: 'op-1', recipient_id: 'recipient-1', amount_cents: 100000,
        },
        error: null,
      });
      const input = { operationId: 'op-1', senderId: 'sender-1', roomId: 'room-1', recipientId: 'recipient-1', amountCents: 100000 };

      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual({
        success: true, idempotent: false, recipientName: 'Ana', senderBalanceAfter: 90000,
      });
      expect(mockRpc).toHaveBeenCalledWith('transfer_from_table', {
        p_operation_id: 'op-1', p_sender_id: 'sender-1', p_room_id: 'room-1', p_recipient_id: 'recipient-1', p_amount_cents: 100000,
      });
    });

    it('transferFromTable separa errores de negocio de fallos transitorios', async () => {
      const input = { operationId: 'op-1', senderId: 's', roomId: 'r', recipientId: 'b', amountCents: 100000 };
      const retry = { success: false, error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true };

      mockRpc.mockResolvedValueOnce({ data: { error: 'Saldo insuficiente' }, error: null });
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual({ success: false, error: 'Saldo insuficiente', retryable: false });

      mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual(retry);

      mockRpc.mockResolvedValueOnce({ data: { success: false }, error: null });
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual(retry);

      mockRpc.mockRejectedValueOnce(new Error('red'));
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual(retry);

      mockRpc.mockResolvedValueOnce({ data: { success: true, recipient_name: 7, sender_balance_after: '1' }, error: null });
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual(retry);
    });

    it.each([
      { operation_id: undefined },
      { operation_id: 'op-2' },
      { recipient_id: 'c' },
      { amount_cents: 100001 },
      { sender_balance_after: -1 },
      { sender_balance_after: 0.01 },
      { sender_balance_after: Number.MAX_SAFE_INTEGER + 1 },
      { idempotent: 'true' },
    ])('no confirma un recibo incoherente (%j) y permite recuperar el original', async (change) => {
      const input = { operationId: 'OP-1', senderId: 's', roomId: 'r', recipientId: 'B', amountCents: 100000 };
      const receipt = {
        success: true, idempotent: true, operation_id: 'op-1', recipient_id: 'b',
        amount_cents: 100000, sender_balance_after: 0, recipient_name: null,
      };
      mockRpc.mockResolvedValueOnce({ data: { ...receipt, ...change }, error: null });

      await expect(SupabaseService.transferFromTable(input)).resolves.toMatchObject({
        success: false, retryable: true,
      });
      mockRpc.mockResolvedValueOnce({ data: receipt, error: null });
      await expect(SupabaseService.transferFromTable(input)).resolves.toEqual({
        success: true, idempotent: true, recipientName: undefined, senderBalanceAfter: 0,
      });
      expect(mockRpc.mock.calls.at(-1)).toEqual(mockRpc.mock.calls.at(-2));
    });

    it('validateSupervisionToken consumes a matching token atomically', async () => {
      mockRedis.getdel.mockResolvedValue(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1' }));

      await expect(SupabaseService.validateSupervisionToken('token-1', 'room-1')).resolves.toEqual({
        valid: true,
        adminId: 'admin-1',
      });
      expect(mockRedis.getdel).toHaveBeenCalledWith('supervision:room-1:token-1');
      expect(mockRedis.get).not.toHaveBeenCalled();
      expect(mockRedis.del).not.toHaveBeenCalled();
    });

    it('validateSupervisionToken rejects missing or room-mismatched tokens without consuming them', async () => {
      await expect(SupabaseService.validateSupervisionToken('', 'room-1')).resolves.toEqual({ valid: false });
      mockRedis.getdel.mockResolvedValue(JSON.stringify({ adminId: 'admin-1', roomId: 'other-room' }));

      await expect(SupabaseService.validateSupervisionToken('token-1', 'room-1')).resolves.toEqual({ valid: false });
      expect(mockRedis.getdel).toHaveBeenCalledWith('supervision:room-1:token-1');
    });

    it('checkTableAccess returns blocked sanction details', async () => {
      mockRpc.mockResolvedValue({
        data: {
          blocked: true,
          sanction_type: 'full_suspension',
          reason: 'fraude',
          expires_at: '2026-01-31',
        },
        error: null,
      });

      await expect(SupabaseService.checkTableAccess('user-1')).resolves.toEqual({
        blocked: true,
        sanctionType: 'full_suspension',
        reason: 'fraude',
        expiresAt: '2026-01-31',
      });
    });

    it('checkTableAccess fails closed on RPC errors', async () => {
      mockRpc.mockResolvedValue({ data: null, error: { message: 'db down' } });

      await expect(SupabaseService.checkTableAccess('user-1')).resolves.toEqual({
        blocked: true,
        sanctionType: 'access_check_unavailable',
        reason: 'No se pudo verificar el acceso a la mesa',
      });
    });

    it('checkTableAccess fails closed when the user identity is missing', async () => {
      await expect(SupabaseService.checkTableAccess('')).resolves.toEqual({
        blocked: true,
        sanctionType: 'access_check_unavailable',
        reason: 'No se pudo verificar el acceso a la mesa',
      });
    });

    it('checkTableAccess permite el acceso cuando la RPC no devuelve sanción (null)', async () => {
      mockRpc.mockResolvedValue({ data: null, error: null });

      await expect(SupabaseService.checkTableAccess('user-1')).resolves.toEqual({ blocked: false });
    });

    it('checkTableAccess fails closed on malformed RPC responses', async () => {
      mockRpc.mockResolvedValue({ data: { foo: 'bar' }, error: null });

      await expect(SupabaseService.checkTableAccess('user-1')).resolves.toEqual({
        blocked: true,
        sanctionType: 'access_check_unavailable',
        reason: 'No se pudo verificar el acceso a la mesa',
      });
    });
  });
});

describe('órdenes del panel de mesas', () => {
  it('exige confirmación de PostgreSQL al autorizar y terminar cada orden', async () => {
    mockRpc.mockReset().mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: true, error: {} }).mockRejectedValueOnce(new Error())
    await expect(SupabaseService.claimRoomCommand('id', { action: 'list' })).resolves.toBe(true)
    expect(mockRpc).toHaveBeenCalledWith('admin_claim_room_command', { p_ticket: 'id', p_command: { action: 'list' } })
    await expect(SupabaseService.finishRoomCommand('id', 'applied')).resolves.toBe(false)
    expect(mockRpc).toHaveBeenCalledWith('admin_finish_room_command', { p_ticket: 'id', p_outcome: 'applied' })
    await expect(SupabaseService.finishRoomCommand('id', 'rejected')).resolves.toBe(false)
  })
})

describe('SupabaseService.cancelActiveHand (E-010)', () => {
  const gameId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';
  const input = { gameId, operationId, offenderUserId: userId, reason: 'Expulsión administrativa' };

  beforeEach(() => { mockRpc.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('envía la operación y devuelve las devoluciones confirmadas', async () => {
    mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: operationId,
      refunds: [{ user_id: userId, amount_cents: 70000 }], balances: [{ user_id: userId, balance_cents: 1020000, sequence: 42 }] }, error: null });
    await expect(SupabaseService.cancelActiveHand(input)).resolves.toEqual({
      status: 'cancelled', refunds: [{ userId, amountCents: 70000 }], balances: [{ userId, balanceCents: 1020000, sequence: 42 }],
    });
    expect(mockRpc).toHaveBeenCalledWith('cancel_active_hand', {
      p_game_id: gameId, p_operation_id: operationId, p_offender_id: userId, p_reason: 'Expulsión administrativa',
    });
  });

  it('acepta el recibo idempotente de un reintento', async () => {
    mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: operationId, idempotent: true, refunds: [], balances: [] }, error: null });
    await expect(SupabaseService.cancelActiveHand(input)).resolves.toEqual({ status: 'cancelled', refunds: [], balances: [] });
  });

  it.each([
    ['revisión manual', { status: 'manual_review', reason: 'pot_already_paid' }, 'manual_review'],
    ['rechazo', { status: 'rejected', reason: 'game_not_in_progress' }, 'rejected'],
  ])('distingue %s', async (_caso, data, status) => {
    mockRpc.mockResolvedValue({ data, error: null });
    await expect(SupabaseService.cancelActiveHand(input)).resolves.toEqual({ status, reason: data.reason });
  });

  it.each([
    ['error de red', () => mockRpc.mockRejectedValue(new Error('timeout'))],
    ['error de la RPC', () => mockRpc.mockResolvedValue({ data: null, error: { message: 'boom' } })],
    ['recibo idempotente de otra operación', () => mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: gameId, idempotent: true, refunds: [], balances: [] }, error: null })],
    ['operación distinta', () => mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: gameId, refunds: [], balances: [] }, error: null })],
    ['importe inválido', () => mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: operationId, refunds: [{ user_id: userId, amount_cents: -1 }], balances: [] }, error: null })],
    ['saldo inválido', () => mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: operationId, refunds: [], balances: [{ user_id: userId, balance_cents: 5, sequence: 0 }] }, error: null })],
    ['sin saldos', () => mockRpc.mockResolvedValue({ data: { status: 'cancelled', operation_id: operationId, refunds: [] }, error: null })],
    ['estado desconocido', () => mockRpc.mockResolvedValue({ data: { status: 'ok' }, error: null })],
  ])('trata como incierto: %s', async (_caso, setup) => {
    setup();
    await expect(SupabaseService.cancelActiveHand(input)).resolves.toEqual({ status: 'uncertain' });
  });
});

describe('SupabaseService.getSocketIdentity y AAL2 en soporte', () => {
  const jwt = (payload: Record<string, unknown>) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

  beforeEach(() => {
    mockGetUser.mockReset();
    mockFrom.mockReset();
  });

  it('no acepta claims de un JWT rechazado por Auth aunque declare AAL2 y exp futuro', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid' } });
    await expect(SupabaseService.getSocketIdentity(jwt({ sub: 'admin-1', aal: 'aal2', exp: 4_000_000_000 })))
      .resolves.toBeNull();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('extrae aal y exp solo tras verificar el token y exigir sub coincidente', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    mockFrom.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
    });

    const exp = 2_000_000_000;
    await expect(SupabaseService.getSocketIdentity(jwt({ sub: 'admin-1', aal: 'aal2', exp })))
      .resolves.toEqual({ userId: 'admin-1', role: 'admin', aal: 'aal2', exp });
    for (const invalid of [undefined, null, '2000000000', 123.5]) {
      expect((await SupabaseService.getSocketIdentity(jwt({ sub: 'admin-1', aal: 'aal2', exp: invalid })))?.exp).toBeUndefined();
    }
    await expect(SupabaseService.getSocketIdentity(jwt({ sub: 'admin-1', aal: 'aal1' })))
      .resolves.toEqual({ userId: 'admin-1', role: 'admin', aal: 'aal1' });
    await expect(SupabaseService.getSocketIdentity(jwt({ sub: 'otro', aal: 'aal2', exp })))
      .resolves.toEqual({ userId: 'admin-1', role: 'admin', aal: null });
    await expect(SupabaseService.getSocketIdentity('token-no-jwt'))
      .resolves.toEqual({ userId: 'admin-1', role: 'admin', aal: null });
  });

  it('solo confirma adjuntos guardados del ticket y usuario indicados', async () => {
    const query = {
      select: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValueOnce({ data: { id: 'a1' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'a1' }, error: {} }).mockResolvedValueOnce({ data: null, error: null }),
    };
    mockFrom.mockReturnValue(query);
    await expect(SupabaseService.ownsSupportAttachment('a1', 't1', 'p1')).resolves.toBe(true);
    expect(mockFrom).toHaveBeenCalledWith('support_attachments');
    expect(query.eq.mock.calls).toEqual([['id', 'a1'], ['ticket_id', 't1'], ['uploaded_by', 'p1']]);
    await expect(SupabaseService.ownsSupportAttachment('a1', 't1', 'p1')).resolves.toBe(false);
    await expect(SupabaseService.ownsSupportAttachment('a1', 't1', 'p1')).resolves.toBe(false);
  });

  it('publica solo mensajes del autor verificado y nunca su UUID', async () => {
    const row = { id: 'm1', ticket_id: 't1', user_id: 'p1', from_admin: false, message: 'Texto', created_at: 'hora' };
    const query = {
      select: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: row, error: null }),
    };
    mockFrom.mockReturnValue(query);
    const actor = { role: 'player' as const, userId: 'p1' };
    await expect(SupabaseService.getSupportMessageEvent('m1', 't1', actor)).resolves.toEqual({
      ticketId: 't1', messageId: 'm1', from: 'player', message: 'Texto', timestamp: 'hora',
    });
    for (const patch of [{ user_id: 'p2' }, { from_admin: null }, { from_admin: true }, { message: {} }, { ticket_id: 'otro' }]) {
      query.single.mockResolvedValueOnce({ data: { ...row, ...patch }, error: null });
      await expect(SupabaseService.getSupportMessageEvent('m1', 't1', actor)).resolves.toBeNull();
    }
  });

  it('exige AAL2 para acceso admin en canAccessSupportTicket', async () => {
    await expect(SupabaseService.canAccessSupportTicket('t1', { userId: 'admin-1', role: 'admin', aal: 'aal1' }))
      .resolves.toBe(false);
    await expect(SupabaseService.canAccessSupportTicket('t1', { userId: 'admin-1', role: 'admin', aal: null }))
      .resolves.toBe(false);
    await expect(SupabaseService.canAccessSupportTicket('t1', { userId: 'admin-1', role: 'admin', aal: 'aal2' }))
      .resolves.toBe(true);
  });
});

describe('Campaña de Beta 1', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [true, null, true], [false, null, false], ['true', null, false], [true, {}, false],
  ])('exige confirmación literal de la campaña %j con error %j', async (data, error, active) => {
    vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo');
    const abortSignal = vi.fn().mockResolvedValue({ data, error });
    mockRpc.mockReturnValueOnce({ abortSignal });
    expect(await SupabaseService.isBetaCampaignActive()).toBe(active);
    expect(mockRpc).toHaveBeenLastCalledWith('beta_campaign_active', { p_target: 'beta1-demo' });
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it('deniega el ingreso si la consulta falla y no continúa al ledger', async () => {
    mockRpc.mockImplementationOnce(() => { throw new Error('timeout'); });
    mockFrom.mockClear();
    expect(await SupabaseService.canJoinBeta('player')).toBe(false);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it.each([[null, false], [{ id: 'entry' }, true]])('comprueba la bienvenida del jugador %j', async (data, allowed) => {
    vi.stubEnv('MESA_BETA_TARGET', 'local');
    mockRpc.mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ data: true, error: null }) });
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data, error: null }) };
    mockFrom.mockReturnValueOnce(query);
    expect(await SupabaseService.canJoinBeta('player')).toBe(allowed);
    expect(mockRpc).toHaveBeenLastCalledWith('beta_campaign_active', { p_target: 'local' });
    expect(mockFrom).toHaveBeenLastCalledWith('ledger');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'player');
    expect(query.eq).toHaveBeenCalledWith('type', 'demo_welcome');
    expect(query.eq).toHaveBeenCalledWith('reference_id', 'beta1:welcome:player');
  });
});
