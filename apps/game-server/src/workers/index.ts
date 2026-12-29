import { Queue, Worker, QueueEvents } from "bullmq";
import { reconcileLedger } from '../services/ledger-reconciliation';

const redisOptions = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
};

// Cola genérica para procesamientos del ledger (ej. reconciliación asíncrona)
export const ledgerQueue = new Queue("ledgerProcessing", {
  connection: redisOptions,
});

export const ledgerQueueEvents = new QueueEvents("ledgerProcessing", {
  connection: redisOptions,
});

export const ledgerWorker = new Worker(
  'ledgerProcessing',
  async (job) => {
    if (job.name !== 'reconcile') throw new Error('Trabajo del libro mayor desconocido');
    const result = await reconcileLedger();
    // BullMQ interpreta cualquier valor devuelto como éxito, incluso un objeto con error.
    if (result.status === 'verified') return result.snapshot;
    throw new Error(result.status === 'incomplete' ? 'Conciliación financiera incompleta' : 'Descuadre financiero');
  },
  { connection: redisOptions },
);

const redisError = () => console.error(JSON.stringify({ event: 'ledger_redis_error' }));
ledgerQueue.on('error', redisError);
ledgerQueueEvents.on('error', redisError);
ledgerWorker.on('error', redisError);

ledgerWorker.on('failed', () => console.error(JSON.stringify({ event: 'ledger_worker_failed' })));
