import cron from 'node-cron';
import { createClient } from '@supabase/supabase-js';
import { AlertService } from '../services/AlertService';

const supabase = createClient(
  process.env.SUPABASE_URL || 'http://localhost:54321',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

export function startAntiCollusionCron() {
  cron.schedule('0 */2 * * *', async () => {
    try {
      // PostgreSQL confirma las alertas y su auditoría en una sola transacción.
      // El monitor de notificaciones distribuye los avisos críticos al panel.
      const { data, error } = await supabase.rpc('scan_game_integrity').abortSignal(AbortSignal.timeout(30_000));
      if (error || !Number.isSafeInteger(data?.created) || data.created < 0
          || !Number.isSafeInteger(data.critical) || data.critical < 0 || data.critical > data.created) {
        throw new Error('Resultado de integridad sin confirmar');
      }
    } catch {
      console.error('[Integridad] No se confirmó el análisis de partidas cerradas.');
      await AlertService.integrityScanFailed().catch(() => {
        console.error('[Integridad] No se confirmó la alerta del análisis.');
      });
    }
  });
}
