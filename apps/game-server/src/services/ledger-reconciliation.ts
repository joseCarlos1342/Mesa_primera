import { createClient } from '@supabase/supabase-js';
import { AlertService } from './AlertService';

const anomalies = ['invalid_accounts', 'invalid_entries', 'invalid_requests', 'invalid_transfers', 'invalid_games'] as const;
const counts = ['accounts', 'checked', 'ledger_entries', 'checked_entries', 'rake_cents', 'volume_24h_cents', 'alerts_created', ...anomalies] as const;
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
    && row.alerts_created <= row.invalid_accounts + 1
    && (row.alerts_created === 0 || row.difference_cents !== 0 || anomalies.some(field => row[field] !== 0))
    && row.wallet_cents >= 0
    && row.ledger_cents - row.wallet_cents === row.difference_cents
    && (row.accounts > 0 || (row.ledger_entries === 0 && row.wallet_cents === 0))
    && (row.ledger_entries > 0 || (row.ledger_cents === 0 && row.rake_cents === 0 && row.volume_24h_cents === 0));
}

const failures = {
  configuration: 'Falta la configuración de servicio para conciliar los saldos.',
  unavailable: 'No se pudo consultar el libro mayor.',
  malformed: 'El informe de conciliación es inválido.',
  partial: 'Quedaron cuentas o movimientos sin revisar.',
  queue: 'No se pudo confirmar el reintento en la cola.',
};

export async function alertReconciliation(code: keyof typeof failures, snapshot?: Snapshot) {
  let message = failures[code];
  if (snapshot) {
    message += ` Se revisaron ${snapshot.checked}/${snapshot.accounts} cuentas y ${snapshot.checked_entries}/${snapshot.ledger_entries} movimientos.`;
  }
  console.error(JSON.stringify({ event: 'ledger_reconciliation_failed', errCode: code }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const delivery = AlertService.emitAsync({
      severity: 'critical',
      category: 'integrity_error',
      title: 'Conciliación financiera incompleta',
      message,
      metadata: { code, ...snapshot },
      dedupe_key: `commercial-reconciliation:${code}:${new Date().toISOString().slice(0, 13)}`,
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
    const { data, error } = await client.rpc('audit_commercial_ledger').abortSignal(AbortSignal.timeout(30_000));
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
    // PostgreSQL ya confirmó los avisos con su auditoría. No duplicarlos al
    // reintentar ni enviar balances o identificadores al canal externo.
    if (snapshot.alerts_created > 0) AlertService.signalCritical('critical');
    console.error(JSON.stringify({ event: 'ledger_reconciliation_discrepancy', created: snapshot.alerts_created }));
    return { status: 'discrepancy' };
  }
  return { status: 'verified', snapshot };
}

// Una cola retrasada puede despertar durante la siguiente revisión horaria.
let pending: Promise<Result> | undefined;
export function reconcileLedger(): Promise<Result> {
  return pending ??= check().finally(() => { pending = undefined; });
}
