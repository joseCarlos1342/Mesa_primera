import cron from "node-cron";
import { createClient } from "@supabase/supabase-js";
import { ledgerQueue } from "../workers/index";
import { AlertService } from "../services/AlertService";

// Basic Supabase Service Role client to bypass RLS for internal tasks
const supabase = createClient(
  process.env.SUPABASE_URL || "http://localhost:54321",
  process.env.SUPABASE_SERVICE_ROLE_KEY || "dummy"
);

export function startIntegrityCron() {
  console.log("🕰️ Inciando CronJobs internos: Verificación de Integridad de la Bóveda...");

  // Run every hour at minute 0
  cron.schedule("0 * * * *", async () => {
    try {
      console.log("[CRON] Ejecutando: Verificación de Integridad del Ledger");

      // Consultar ambas RPCs y fallar cerrado si alguna devuelve error o valor nulo/no numérico.
      const { data: rawUsersBalance, error: usersError } = await supabase.rpc("get_total_users_balance");
      const { data: rawLedgerNet, error: ledgerError } = await supabase.rpc("get_ledger_net_balance");

      const totalUsersBalance = rawUsersBalance === null || rawUsersBalance === undefined ? NaN : Number(rawUsersBalance);
      const ledgerNetBalance = rawLedgerNet === null || rawLedgerNet === undefined ? NaN : Number(rawLedgerNet);

      if (usersError || ledgerError || !Number.isFinite(totalUsersBalance) || !Number.isFinite(ledgerNetBalance)) {
        const errDetail = usersError?.message || ledgerError?.message || "Respuesta nula o no numérica de RPC de integridad";
        console.error("[CRON ERROR] Fallo al consultar RPCs de integridad:", { usersError, ledgerError });
        await AlertService.emitAsync({
          severity: 'critical',
          category: 'integrity_error',
          title: 'Error consultando integridad del ledger',
          message: errDetail,
          metadata: {
            usersError: usersError?.message ?? null,
            ledgerError: ledgerError?.message ?? null,
          },
        });
        return;
      }

      const diff = ledgerNetBalance - totalUsersBalance;

      // Si el balance total de usuarios es mayor al dinero respaldado, hay problema crítico
      const status = diff < 0 ? "CRÍTICO (Descuadre negativo)" : diff > 0 ? "ALERTA (Sobrante)" : "OPERATIVO (Cuadre perfecto)";

      if (diff !== 0) {
        // Log to database audit system for admins
        await supabase.from("audit_logs").insert({
          admin_id: "00000000-0000-0000-0000-000000000000", // System UUID ideally
          action: "SYSTEM_INTEGRITY_ALERT",
          details: {
            message: `Descuadre financiero detectado: ${status}`,
            discrepancy_cents: diff,
          }
        });

        // Surface to admin dashboard via server_alerts table
        await AlertService.emitAsync({
          severity: 'critical',
          category: 'discrepancy',
          title: `Descuadre financiero: ${status}`,
          message: `Diferencia de ${diff} centavos entre ledger y wallets`,
          metadata: { discrepancy_cents: diff, totalUsersBalance, ledgerNetBalance },
        });

        console.warn(`[CRON ALERT] Discrepancia detectada: ${diff} centavos.`);
      } else {
        console.log("[CRON] Verificación exitosa. Bóveda cuadrada al milímetro.");
      }

    } catch (e) {
      console.error("[CRON ERROR] Fallo al verificar integridad:", e);
    }
  });

  // Run wallet-vs-ledger reconciliation every 2 hours via BullMQ worker
  cron.schedule("0 */2 * * *", async () => {
    try {
      console.log("[CRON] Encolando reconciliación de billeteras...");
      await ledgerQueue.add("reconcile", {}, { removeOnComplete: 10, removeOnFail: 5 });
    } catch (e) {
      console.error("[CRON ERROR] Fallo al encolar reconciliación:", e);
    }
  });
}
