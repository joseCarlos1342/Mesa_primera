import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, mockFrom } = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.SUPABASE_URL = "http://localhost:54321";
  return { mockRpc: vi.fn(), mockFrom: vi.fn() };
});

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({ rpc: mockRpc, from: mockFrom })) }));
vi.mock("../ReplayFileService", () => ({ ReplayFileService: {} }));
vi.mock("../redis", () => ({ redis: {} }));

import { SupabaseService } from "../SupabaseService";

const settleInput = {
  operationId: "op-1", gameId: "game-1", roundNo: 2, winnerUserId: "p2", refundCents: 500_000,
  payers: [{ userId: "p1", owedCents: 200_000, chargedCents: 150_000 }], roomId: "room-1", tableName: "Mesa",
};

describe("SupabaseService: pique, banda pendiente, recargas y recovery", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe("settlePiqueRestart", () => {
    function respond(response: unknown) {
      mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue(response) });
    }

    it("envía la identidad durable y confirma con importes de la base", async () => {
      respond({ data: { success: true, idempotent: true, operation_id: "op-1", refund_cents: 500000, banda_total_cents: 150000, pending_total_cents: 50000 }, error: null });
      await expect(SupabaseService.settlePiqueRestart(settleInput)).resolves.toEqual({
        status: "confirmed", idempotent: true, refundCents: 500_000, bandaTotalCents: 150_000, pendingTotalCents: 50_000,
      });
      expect(mockRpc).toHaveBeenCalledWith("settle_pique_restart", {
        p_operation_id: "op-1", p_game_id: "game-1", p_round_no: 2, p_winner_id: "p2", p_refund_cents: 500_000,
        p_payers: [{ user_id: "p1", owed_cents: 200_000, charged_cents: 150_000 }],
        p_metadata: { room_id: "room-1", table_name: "Mesa" },
      });
    });
    it("rechazo con código es rechazo confirmado", async () => {
      respond({ data: { success: false, error_code: "insufficient_balance", error: "Saldo insuficiente" }, error: null });
      await expect(SupabaseService.settlePiqueRestart(settleInput)).resolves.toEqual({ status: "rejected", errorCode: "insufficient_balance", error: "Saldo insuficiente" });
    });
    it.each([
      ["error de transporte", { data: null, error: { message: "timeout" } }],
      ["respuesta vacía", { data: null, error: null }],
      ["respuesta no reconocida", { data: { success: "quizás" }, error: null }],
      ["acuse sin deuda", { data: { success: true, idempotent: false, operation_id: "op-1", refund_cents: 500000, banda_total_cents: 150000 }, error: null }],
      ["acuse de otra operación", { data: { success: true, idempotent: false, operation_id: "op-2", refund_cents: 500000, banda_total_cents: 150000, pending_total_cents: 50000 }, error: null }],
    ])("%s es resultado incierto", async (_caso, response) => {
      respond(response);
      await expect(SupabaseService.settlePiqueRestart(settleInput)).resolves.toMatchObject({ status: "uncertain" });
    });
    it("una excepción también es incierta", async () => {
      mockRpc.mockReturnValue({ abortSignal: vi.fn().mockRejectedValue(new Error("socket hang up")) });
      await expect(SupabaseService.settlePiqueRestart(settleInput)).resolves.toMatchObject({ status: "uncertain" });
    });

    it("acota el acuse por intento y trata el vencimiento como incierto", async () => {
      const controller = new AbortController();
      const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      const sent = vi.fn((signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
      mockRpc.mockReturnValue({ abortSignal: sent });
      try {
        const waiting = SupabaseService.settlePiqueRestart(settleInput);
        controller.abort(new Error("fin del plazo"));
        await expect(waiting).resolves.toMatchObject({ status: "uncertain" });
        expect(deadline).toHaveBeenCalledWith(10_000);
        expect(sent).toHaveBeenCalledExactlyOnceWith(controller.signal);
      } finally {
        deadline.mockRestore();
      }
    });
  });

  describe("collectPiqueBandaDebts", () => {
    it("traduce los cobros confirmados", async () => {
      mockRpc.mockResolvedValue({ data: { success: true, idempotent: false, remaining_cents: 0, collected: [{ debt_id: "d1", creditor_id: "p2", amount_cents: 50000 }] }, error: null });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toEqual({
        status: "confirmed", idempotent: false, remainingCents: 0, collected: [{ debtId: "d1", creditorUserId: "p2", amountCents: 50_000 }],
      });
      expect(mockRpc).toHaveBeenCalledWith("collect_pique_banda_debts", { p_payer_id: "p3", p_operation_id: "op-d" });
    });
    it("distingue rechazo de incertidumbre", async () => {
      mockRpc.mockResolvedValueOnce({ data: { success: false, error_code: "ledger_rejected", error: "x" }, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockResolvedValueOnce({ data: { success: true }, error: null })
        .mockRejectedValueOnce(new Error("offline"));
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op")).resolves.toMatchObject({ status: "rejected", errorCode: "ledger_rejected" });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op")).resolves.toMatchObject({ status: "uncertain" });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op")).resolves.toMatchObject({ status: "uncertain" });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op")).resolves.toMatchObject({ status: "uncertain" });
    });
  });

  describe("hasPendingDepositRequest", () => {
    function builder(result: unknown) {
      const b: Record<string, unknown> = {};
      b.select = vi.fn(() => b);
      b.eq = vi.fn(() => b);
      b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
      return b;
    }
    it("cuenta solo solicitudes pendientes del jugador", async () => {
      const b = builder({ count: 1, error: null });
      mockFrom.mockReturnValue(b);
      await expect(SupabaseService.hasPendingDepositRequest("u1")).resolves.toBe(true);
      expect(mockFrom).toHaveBeenCalledWith("deposit_requests");
      expect(b.eq).toHaveBeenCalledWith("user_id", "u1");
      expect(b.eq).toHaveBeenCalledWith("status", "pending");
      mockFrom.mockReturnValue(builder({ count: 0, error: null }));
      await expect(SupabaseService.hasPendingDepositRequest("u1")).resolves.toBe(false);
    });
    it("sin respuesta fiable devuelve null, no false", async () => {
      mockFrom.mockReturnValueOnce(builder({ count: null, error: { message: "timeout" } }));
      await expect(SupabaseService.hasPendingDepositRequest("u1")).resolves.toBeNull();
      mockFrom.mockImplementationOnce(() => { throw new Error("offline"); });
      await expect(SupabaseService.hasPendingDepositRequest("u1")).resolves.toBeNull();
    });
  });

  describe("verifyRecoveryFinancials", () => {
    const expected = { potCents: 3_000_000, players: [{ userId: "a", chips: 8_300_000, contributedCents: 1_500_000, handBetCents: 2_000_000 }] };
    it("envía el snapshot y devuelve la evidencia", async () => {
      mockRpc.mockResolvedValue({ data: { verified: true, digest: "d", mismatches: [] }, error: null });
      await expect(SupabaseService.verifyRecoveryFinancials("g", expected)).resolves.toEqual({ verified: true, gameId: "g", digest: "d", mismatches: [], errorCode: undefined });
      expect(mockRpc).toHaveBeenCalledWith("verify_game_recovery_financials", {
        p_game_id: "g", p_expected: { pot_cents: 3_000_000, players: [{ user_id: "a", chips: 8_300_000, contributed_cents: 1_500_000, hand_bet_cents: 2_000_000 }] },
      });
    });
    it("una discrepancia es verificación negativa, no error", async () => {
      mockRpc.mockResolvedValue({ data: { verified: false, mismatches: [{ reason: "chips_mismatch" }], error_code: "x" }, error: null });
      await expect(SupabaseService.verifyRecoveryFinancials("g", expected)).resolves.toMatchObject({ verified: false, errorCode: "x" });
    });
    it("sin respuesta fiable lanza para reintentar", async () => {
      mockRpc.mockResolvedValueOnce({ data: null, error: { message: "timeout" } }).mockResolvedValueOnce({ data: { ok: 1 }, error: null });
      await expect(SupabaseService.verifyRecoveryFinancials("g", expected)).rejects.toThrow("incierta");
      await expect(SupabaseService.verifyRecoveryFinancials("g", expected)).rejects.toThrow("incierta");
    });
  });

  describe("claim y mapping de recovery", () => {
    const mapping = { gameId: "g", originalRoomId: "r", recoveredRoomId: "r2", ownerId: "o", fence: 1 };
    it("claim: confirmado, rechazado e incierto", async () => {
      mockRpc.mockResolvedValueOnce({ data: { claimed: true, fence: 3 }, error: null })
        .mockResolvedValueOnce({ data: { claimed: false }, error: null })
        .mockResolvedValueOnce({ data: { error: "Incidente no encontrado" }, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockResolvedValueOnce({ data: {}, error: null });
      await expect(SupabaseService.claimRecoveryIncident({ gameId: "g", ownerId: "o" })).resolves.toEqual({ claimed: true, fence: 3 });
      await expect(SupabaseService.claimRecoveryIncident({ gameId: "g", ownerId: "o" })).resolves.toEqual({ claimed: false, fence: undefined });
      await expect(SupabaseService.claimRecoveryIncident({ gameId: "g", ownerId: "o" })).resolves.toEqual({ claimed: false, error: "Incidente no encontrado" });
      await expect(SupabaseService.claimRecoveryIncident({ gameId: "g", ownerId: "o" })).rejects.toThrow("incierto");
      await expect(SupabaseService.claimRecoveryIncident({ gameId: "g", ownerId: "o" })).rejects.toThrow("incierto");
    });
    it("mapping: confirmado, rechazado e incierto", async () => {
      mockRpc.mockResolvedValueOnce({ data: { success: true }, error: null })
        .mockResolvedValueOnce({ data: { error: "fence vencido" }, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockResolvedValueOnce({ data: {}, error: null });
      await expect(SupabaseService.saveRecoveredRoomMapping(mapping)).resolves.toEqual({ success: true });
      await expect(SupabaseService.saveRecoveredRoomMapping(mapping)).resolves.toEqual({ success: false, error: "fence vencido" });
      await expect(SupabaseService.saveRecoveredRoomMapping(mapping)).rejects.toThrow("incierto");
      await expect(SupabaseService.saveRecoveredRoomMapping(mapping)).rejects.toThrow("incierto");
    });
  });
});
