import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const voicePath = new RegExp(`^${uuid}/${uuid}/${uuid}\\.wav$`);
const batchSize = 100;

function isVoiceBatch(rows: unknown): rows is { path: string }[] {
  return Array.isArray(rows) && rows.length <= batchSize
    && rows.every(row => typeof row?.path === 'string' && voicePath.test(row.path));
}

// El SDK puede incluir rutas privadas y datos del proveedor en los errores.
function report(errCode: string) {
  console.error(JSON.stringify({ event: 'beta_voice_cleanup_failed', errCode }));
}

async function cleanExpiredVoices(client: SupabaseClient, signal: AbortSignal) {
  // SQL comprueba la caducidad. La API de Storage elimina tanto el objeto como sus metadatos.
  for (let batch = 0; batch < 10 && !signal.aborted; batch++) {
    const { data, error } = await client.rpc('list_expired_beta_voice');
    if (signal.aborted) return;
    if (error || !isVoiceBatch(data)) return report('invalid_listing');
    if (!data.length) return;

    const paths = data.map(row => row.path);
    const removed = await client.storage.from('beta-voice').remove(paths);
    if (signal.aborted) return;
    if (removed.error || !Array.isArray(removed.data) || removed.data.length !== paths.length) {
      return report('incomplete_removal');
    }
    if (paths.length < batchSize) return;
  }
}

export function startBetaVoiceCleanup(): () => void {
  const shutdown = new AbortController();
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let client: SupabaseClient;
  try {
    if (!url || !key) throw new Error();
    client = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: (input, init) => fetch(input, {
          ...init,
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(30_000)]),
        }),
      },
    });
  } catch {
    report('configuration');
    return () => {};
  }

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await cleanExpiredVoices(client, shutdown.signal);
    } catch {
      report('unavailable');
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), 60 * 60 * 1000);
  timer.unref();
  void tick();
  return () => {
    clearInterval(timer);
    shutdown.abort();
  };
}
