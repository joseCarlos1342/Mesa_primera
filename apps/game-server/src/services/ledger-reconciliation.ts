import { createClient } from '@supabase/supabase-js';
import { AlertService } from './AlertService';

const anomalies = ['invalid_accounts', 'invalid_entries', 'invalid_credits', 'invalid_transfers', 'invalid_games'] as const;
const counts = ['accounts', 'checked', 'ledger_entries', 'checked_entries', ...anomalies] as const;
const fields = [...counts, 'wallet_cents', 'ledger_cents', 'difference_cents'] as const;
type Snapshot = Record<typeof fields[number], number>;
type Result = { status: 'verified'; snapshot: Snapshot } | { status: 'incomplete' | 'discrepancy' };

function validSnapshot(data: unknown): data is Snapshot {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== fields.length) return false;
  const row = data as Snapshot;
  return fields.every(key => Object.hasOwn(row, key) && Number.isSafeInteger(row[key]))
    && counts.every(key => row[key] >= 0)
    && row.checked <= row.accounts && row.checked_entries <= row.ledger_entries
    && row.invalid_accounts <= row.accounts && row.invalid_entries <= row.ledger_entries
    && row.invalid_credits <= row.ledger_entries
    && row.wallet_cents >= 0
    && row.ledger_cents - row.wallet_cents === row.difference_cents
    && (row.accounts > 0 || (row.ledger_entries === 0 && row.wallet_cents === 0))
    && (row.ledger_entries > 0 || row.ledger_cents === 0);
}

const failures = {
  configuration: 'Falta la configuración de servicio para conciliar las fichas.',
  unavailable: 'No se pudo consultar el libro mayor.',
  malformed: 'El informe de conciliación es inválido.',
  partial: 'Quedaron cuentas o movimientos sin revisar.',
  queue: 'No se pudo confirmar el reintento en la cola.',
  discrepancy: 'Hay diferencias de saldo o movimientos sin respaldo.',
};

export async function alertReconciliation(code: keyof typeof failures, snapshot?: Snapshot) {
  const discrepancy = code === 'discrepancy';
  let message = failures[code];
  if (snapshot) {
    message += ` Se revisaron ${snapshot.checked}/${snapshot.accounts} cuentas y ${snapshot.checked_entries}/${snapshot.ledger_entries} movimientos.`;
    if (discrepancy) message += ` La diferencia entre el libro mayor y las billeteras es de ${snapshot.difference_cents} centavos.`;
  }
  console.error(JSON.stringify({ event: 'ledger_reconciliation_failed', errCode: code }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const delivery = AlertService.emitAsync({
      severity: 'critical',
      category: discrepancy ? 'discrepancy' : 'integrity_error',
      title: discrepancy ? 'Descuadre de fichas en Beta 1' : 'Conciliación de fichas incompleta',
      message,
      metadata: { code, ...snapshot },
      dedupe_key: `beta-reconciliation:${code}:${new Date().toISOString().slice(0, 13)}`,
    });
    // El aviso usa una clave de deduplicación. La cola puede reintentar
    // aunque el proveedor aún no haya contestado a la primera entrega.
    await Promise.race([delivery, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Tiempo de alerta agotado')), 4_000);
    })]);
  } catch {
    // Un fallo de la propia alerta no debe impedir el reintento ni exponer errores del proveedor.
    console.error(JSON.stringify({ event: 'ledger_reconciliation_alert_failed', errCode: code }));
  } finally {
    clearTimeout(timer);
  }
}

async function check(): Promise<Result> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    await alertReconciliation('configuration');
    return { status: 'incomplete' };
  }

  let snapshot: unknown;
  try {
    const client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data, error } = await client.rpc('beta_reconcile_ledger').abortSignal(AbortSignal.timeout(30_000));
    if (error) throw error;
    snapshot = data;
  } catch {
    await alertReconciliation('unavailable');
    return { status: 'incomplete' };
  }

  if (!validSnapshot(snapshot)) {
    await alertReconciliation('malformed');
    return { status: 'incomplete' };
  }
  if (snapshot.checked !== snapshot.accounts || snapshot.checked_entries !== snapshot.ledger_entries) {
    await alertReconciliation('partial', snapshot);
    return { status: 'incomplete' };
  }
  if (snapshot.difference_cents !== 0 || anomalies.some(field => snapshot[field] !== 0)) {
    await alertReconciliation('discrepancy', snapshot);
    return { status: 'discrepancy' };
  }
  return { status: 'verified', snapshot };
}

// Una cola retrasada puede despertar durante la siguiente revisión horaria.
let pending: Promise<Result> | undefined;
export function reconcileLedger(): Promise<Result> {
  return pending ??= check().finally(() => { pending = undefined; });
}
