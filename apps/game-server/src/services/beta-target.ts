import { assertBetaIntegrations, betaWebOrigin } from './beta-integrations'

// Los cron y workers usan SUPABASE_URL directamente. No admitir la URL pública
// como sustituto, para que todos los procesos apunten al mismo proyecto.
const url = process.env.SUPABASE_URL
const publicUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const target = process.env.MESA_BETA_TARGET
const local = url === 'http://127.0.0.1:54321' || url === 'http://localhost:54321'
const allowed = target === 'beta1-demo'
  ? url === 'https://bhwchdzfvhhhuxovrqio.supabase.co'
  : local && (target === 'local' || (target === undefined && process.env.NODE_ENV !== 'production'))

if (!allowed || (publicUrl !== undefined && publicUrl !== url)) {
  throw new Error('Destino Supabase incompatible con Beta 1')
}

// BullMQ lee los campos sueltos e ioredis lee la URL. La demo publicada
// comparte una sola instancia privada entre ambos, sin parámetros ni otra BD.
if (target === 'beta1-demo') {
  const { REDIS_HOST, REDIS_PORT, REDIS_PASSWORD, REDIS_URL } = process.env
  if (REDIS_HOST !== 'mesa-beta1-redis' || REDIS_PORT !== '6380' || !REDIS_PASSWORD ||
      REDIS_URL !== `redis://default:${encodeURIComponent(REDIS_PASSWORD)}@mesa-beta1-redis:6380`) {
    throw new Error('Destino Redis incompatible con Beta 1')
  }
  // Caddy recibe tráfico de la web incluso con push y voz desactivados.
  // Fallar en la prueba sin red, antes de sustituir la imagen en servicio.
  const credentials = [REDIS_PASSWORD, process.env.INTERNAL_API_SECRET, process.env.SUPABASE_SERVICE_ROLE_KEY]
  if (!betaWebOrigin() || credentials.some(value => !value?.trim() || value !== value.trim())
      || new Set(credentials).size !== credentials.length) {
    throw new Error('Configuración del motor incompatible con Beta 1')
  }
  assertBetaIntegrations()
} else {
  const loopback = new Set(['127.0.0.1', 'localhost', '[::1]'])
  const value = process.env.REDIS_URL
  const redis = value && URL.canParse(value) ? new URL(value) : null
  if (!loopback.has(process.env.REDIS_HOST || 'localhost') ||
      (value && (!redis || redis.protocol !== 'redis:' || !loopback.has(redis.hostname) || redis.search || redis.hash))) {
    throw new Error('Destino Redis incompatible con Beta 1')
  }
}
