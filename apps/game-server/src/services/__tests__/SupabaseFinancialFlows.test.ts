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
import type { MesaRoom } from "../../rooms/MesaRoom";
import { collectBandaDebts, createWaitingRoomState } from "../../rooms/core/WaitingRoom";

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
    const debt = { debt_id: "d1", creditor_id: "p2", amount_cents: 50_000 };
    const receipt = { success: true, operation_id: "op-d", idempotent: false, remaining_cents: 0, collected: [debt] };

    it.each([
      ["operación ajena", { operation_id: "op-ajena" }],
      ["éxito y código de rechazo", { error_code: "ledger_rejected" }],
      ["éxito y mensaje de error", { error: "Saldo no verificable" }],
      ["operación ausente", { operation_id: undefined }],
      ["reintento indeterminado", { idempotent: null }],
      ["saldo pendiente ausente", { remaining_cents: undefined }],
      ["saldo pendiente negativo", { remaining_cents: -1 }],
      ["saldo pendiente fraccionario", { remaining_cents: 0.5 }],
      ["saldo pendiente fuera de precisión", { remaining_cents: Number.MAX_SAFE_INTEGER + 1 }],
      ["cobro parcial inválido", { collected: [debt, { ...debt, debt_id: "d2", amount_cents: -1 }] }],
      ["importe no numérico", { collected: [{ ...debt, amount_cents: "50000" }] }],
      ["importe nulo", { collected: [{ ...debt, amount_cents: 0 }] }],
      ["deuda duplicada", { collected: [debt, debt] }],
      ["fila ausente", { collected: [null] }],
      ["deuda sin código", { collected: [{ ...debt, debt_id: null }] }],
      ["acreedor vacío", { collected: [{ ...debt, creditor_id: "" }] }],
      ["importe fraccionario", { collected: [{ ...debt, amount_cents: 1.5 }] }],
      ["deuda sin identificar", { collected: [{ ...debt, debt_id: "" }] }],
      ["acreedor ausente", { collected: [{ ...debt, creditor_id: undefined }] }],
      ["pagador y acreedor idénticos", { collected: [{ ...debt, creditor_id: "p3" }] }],
    ] as const)("no entrega cobros a la sala con un recibo incoherente (%s)", async (_, changes) => {
      mockRpc.mockResolvedValueOnce({ data: { ...receipt, ...changes }, error: null });
      const result = await SupabaseService.collectPiqueBandaDebts("p3", "op-d");
      expect(result.status).toBe("uncertain");
      expect(result).not.toHaveProperty("collected");
    });

    it("conserva las fichas ante un acuse parcial y aplica una sola vez el reintento confirmado", async () => {
      const payer = { id: "a", supabaseUserId: "p3", chips: 80_000 };
      const creditor = { id: "b", supabaseUserId: "p2", chips: 10_000 };
      const room = {
        state: { players: new Map([["a", payer], ["b", creditor]]) },
        waitingRoom: createWaitingRoomState(),
        broadcast: vi.fn(),
        waitingRoomTimeouts: () => ({ debtRetry: 1 }),
        clock: { setTimeout: (run: () => void) => run() },
      } as unknown as MesaRoom;
      const invalid = { ...receipt, collected: [debt, { ...debt, debt_id: "d2", amount_cents: -1 }] };
      mockRpc.mockResolvedValue({ data: invalid, error: null });
      await expect(collectBandaDebts(room, "a", "op-d")).resolves.toBe(false);
      expect([payer.chips, creditor.chips]).toEqual([80_000, 10_000]);
      expect(room.broadcast).not.toHaveBeenCalled();
      expect(room.waitingRoom.debtBlocked.has("a")).toBe(true);
      expect(room.waitingRoom.debtOperations.get("a")).toBe("op-d");

      mockRpc.mockResolvedValue({ data: { ...receipt, idempotent: true }, error: null });
      await expect(collectBandaDebts(room, "a")).resolves.toBe(true);
      await expect(collectBandaDebts(room, "a", "op-d")).resolves.toBe(true);
      expect(mockRpc).toHaveBeenCalledTimes(5);
      expect(mockRpc.mock.calls.every(([, args]) => args.p_operation_id === "op-d")).toBe(true);
      expect([payer.chips, creditor.chips]).toEqual([30_000, 60_000]);
      expect(room.waitingRoom.debtBlocked.has("a")).toBe(false);
      expect(room.broadcast).toHaveBeenCalledExactlyOnceWith("banda-pendiente-cobrada", { payerId: "a", amountCents: 50_000 });
    });

    it("no declara al jugador libre de deuda sin acceso al ledger", async () => {
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
      vi.resetModules();
      try {
        const { SupabaseService: offline } = await import("../SupabaseService");
        await expect(offline.collectPiqueBandaDebts("p3", "op-d")).resolves.toMatchObject({
          status: "rejected", errorCode: "service_role_unconfigured",
        });
        expect(mockRpc).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    });

    it("confirma una cuenta sin deudas cuando la base devuelve el recibo vacío", async () => {
      mockRpc.mockResolvedValueOnce({ data: { ...receipt, collected: [] }, error: null });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toEqual({
        status: "confirmed", idempotent: false, remainingCents: 0, collected: [],
      });
    });

    it("reconoce un reintento con deuda aún pendiente", async () => {
      mockRpc.mockResolvedValueOnce({ data: { ...receipt, idempotent: true, remaining_cents: 10_000 }, error: null });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toEqual({
        status: "confirmed", idempotent: true, remainingCents: 10_000,
        collected: [{ debtId: "d1", creditorUserId: "p2", amountCents: 50_000 }],
      });
    });

    it("traduce los cobros confirmados", async () => {
      mockRpc.mockResolvedValueOnce({ data: receipt, error: null });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toEqual({
        status: "confirmed", idempotent: false, remainingCents: 0, collected: [{ debtId: "d1", creditorUserId: "p2", amountCents: 50_000 }],
      });
      expect(mockRpc).toHaveBeenCalledWith("collect_pique_banda_debts", { p_payer_id: "p3", p_operation_id: "op-d" });
    });
    it("distingue una respuesta vacía de un rechazo sin mensaje", async () => {
      mockRpc.mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: { success: false, error_code: "rejected" }, error: null });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toMatchObject({ status: "uncertain" });
      await expect(SupabaseService.collectPiqueBandaDebts("p3", "op-d")).resolves.toEqual({
        status: "rejected", errorCode: "rejected", error: "",
      });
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

  describe("evidencia financiera y recuperación tras caída", () => {
    const recovery = { gameId: "g", recoveredRoomId: "r2", ownerId: "o", fence: 3 };
    const checkpoint = {
      gameId: "g", roomId: "r", checkpointVersion: 8, stateHash: "hash8", privateState: {}, rosterUserIds: ["a", "b"],
    };
    const evidence = { ...checkpoint, ownerId: "o", fence: 3, baseVersion: 7, baseStateHash: "hash7" };
    const refunds = [{ userId: "a", amountCents: 100, operationId: "op-a" }];
    const review = { gameId: "g", reason: "financial_evidence_insufficient" };

    it("mantiene la revisión manual cuando PostgreSQL bloquea los reembolsos sin evidencia", async () => {
      mockRpc.mockResolvedValueOnce({ data: null, error: new Error("evidencia financiera insuficiente") })
        .mockResolvedValueOnce({ data: { success: true, status: "manual_review", updated: true }, error: null });
      await expect(SupabaseService.deriveRecoveryRefunds("g")).resolves.toEqual({
        success: false, error: "Error: evidencia financiera insuficiente",
      });
      await expect(SupabaseService.markRecoveryIncidentManualReview(review)).resolves.toEqual({
        success: true, status: "manual_review", updated: true,
      });
      expect(mockRpc.mock.calls).toEqual([
        ["derive_game_recovery_refunds", { p_game_id: "g" }],
        ["mark_game_recovery_incident_manual_review", { p_game_id: "g", p_reason: review.reason }],
      ]);
    });

    it.each([
      { data: null }, { data: {} }, { data: [{ user_id: "", amount_cents: 50 }] },
      ...[0, -1, 0.5, 2 ** 53, "30"].map(amount_cents => ({
        data: [{ user_id: "a", amount_cents: 100 }, { user_id: "b", amount_cents }],
      })),
    ])("descarta el lote íntegro de reembolsos si alguna fila es inválida (%j)", async ({ data }) => {
      mockRpc.mockResolvedValueOnce({ data, error: null });
      await expect(SupabaseService.deriveRecoveryRefunds("g")).resolves.toEqual({
        success: false, error: "Refunds persistidos inválidos",
      });
      expect(mockRpc).toHaveBeenCalledExactlyOnceWith("derive_game_recovery_refunds", { p_game_id: "g" });
    });

    it.each([
      { status: "recovery_pending", expired: false },
      { status: "manual_review", completed_refunds: 0 },
      { status: "manual_review", already_resolved: true },
    ])("conserva la decisión SQL ante una orden antigua de reembolso (%j)", async data => {
      mockRpc.mockResolvedValueOnce({ data: { success: true, ...data }, error: null });
      await expect(SupabaseService.expireRecoveryIncidentAndRefund({ gameId: "g", refunds })).resolves.toEqual({
        success: true, status: data.status,
      });
      expect(mockRpc).toHaveBeenCalledExactlyOnceWith("expire_game_recovery_incident", {
        p_game_id: "g", p_refunds: [{ user_id: "a", amount_cents: 100, operation_id: "op-a" }],
      });
    });

    it.each([
      { data: { error: "incidente inválido" }, error: null, reason: "incidente inválido" },
      { data: null, error: new Error("timeout"), reason: "Error: timeout" },
    ])("no confirma escrituras tras rechazo o error de transporte ($reason)", async ({ data, error, reason }) => {
      mockRpc.mockResolvedValue({ data, error });
      const refused = { success: false, error: reason };
      await expect(SupabaseService.createRecoveryIncident({
        gameId: "g", roomId: "r", detectedAt: new Date(0), causeCode: "process_restart",
      })).resolves.toEqual(refused);
      await expect(SupabaseService.expireRecoveryIncidentAndRefund({ gameId: "g", refunds })).resolves.toEqual(refused);
      await expect(SupabaseService.markRecoveryIncidentManualReview(review)).resolves.toEqual(refused);
      await expect(SupabaseService.saveRecoveryCheckpoint(checkpoint)).resolves.toEqual(refused);
      await expect(SupabaseService.renewRecoveredRoomMappingLease({
        ...recovery, originalRoomId: "r",
      })).resolves.toEqual({ renewed: false, error: reason });
      expect(mockRpc.mock.calls.map(([name]) => name)).toEqual([
        "open_game_recovery_incident", "expire_game_recovery_incident", "mark_game_recovery_incident_manual_review",
        "save_game_recovery_checkpoint", "renew_game_recovery_room_mapping_lease",
      ]);
    });

    it.each([{ checkpointVersion: 0 }, { rosterUserIds: [] }])("no persiste una captura incompleta (%j)", async patch => {
      await expect(SupabaseService.saveRecoveryCheckpoint({ ...checkpoint, ...patch })).resolves.toEqual({
        success: false, error: "Checkpoint de recuperación inválido",
      });
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it("un rechazo SQL detiene la escritura y un fallo de transporte admite un único reintento", async () => {
      mockRpc.mockResolvedValueOnce({ data: null, error: { code: "55000" } })
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockRejectedValueOnce(new Error("offline"));
      await expect(SupabaseService.recordRecoveryRosterCheckpoint(evidence)).resolves.toBe(false);
      expect(mockRpc).toHaveBeenCalledTimes(1);
      await expect(SupabaseService.recordRecoveryNextTurn(evidence)).resolves.toBe(false);
      expect(mockRpc).toHaveBeenCalledTimes(3);
      expect(mockRpc.mock.calls[1][0]).toBe("record_recovery_next_turn");
      expect(mockRpc.mock.calls[2]).toEqual(mockRpc.mock.calls[1]);
    });

    it("distingue rechazo de resolución incierta y no confirma la reanudación sin recibo", async () => {
      mockRpc.mockResolvedValueOnce({ data: { error: "fence vencido" }, error: null })
        .mockResolvedValueOnce({ data: null, error: new Error("timeout") })
        .mockRejectedValueOnce(new Error("offline"));
      await expect(SupabaseService.resolveRecoveryIncident(recovery)).resolves.toEqual({
        success: false, updated: false, error: "fence vencido",
      });
      await expect(SupabaseService.resolveRecoveryIncident(recovery)).resolves.toEqual({
        success: false, updated: false, uncertain: true,
      });
      await expect(SupabaseService.confirmRecoveryResumed(recovery, 8, "hash8")).resolves.toBe(false);
      expect(mockRpc).toHaveBeenCalledTimes(3);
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
