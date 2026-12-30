import cron from 'node-cron';
import { ledgerQueue } from '../workers/index';
import { alertReconciliation, reconcileLedger } from '../services/ledger-reconciliation';

export function startIntegrityCron() {
  // La comprobación principal sigue funcionando aunque Redis no esté disponible.
  cron.schedule('0 * * * *', async () => {
    const result = await reconcileLedger();
    if (result.status === 'verified') {
      const { checked, checked_entries } = result.snapshot;
      console.info(JSON.stringify({ event: 'ledger_reconciliation_verified', checked, checked_entries }));
    }
    if (result.status !== 'incomplete') return;

    // Un solo reintento por hora, sin duplicar la consulta ni cerrar la alerta original.
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        ledgerQueue.add('reconcile', {}, {
          jobId: `reconcile-${Math.floor(Date.now() / 3_600_000)}`,
          delay: 60_000, removeOnComplete: 10, removeOnFail: 5,
        }),
        new Promise<never>((_, reject) => { timer = setTimeout(reject, 5_000); }),
      ]);
    } catch {
      await alertReconciliation('queue');
    } finally {
      clearTimeout(timer);
    }
  });
}
