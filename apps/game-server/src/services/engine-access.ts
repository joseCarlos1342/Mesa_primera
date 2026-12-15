import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { betaWebOrigin } from './beta-integrations';

export function allowedOrigin(origin?: string): boolean {
  // El monitor, las llamadas internas y clientes nativos no envían Origin.
  // Cada ruta mantiene su propia autenticación incluso en ese caso.
  if (origin === undefined) return true;
  const target = process.env.MESA_BETA_TARGET;
  if (target === 'beta1-demo') return origin === betaWebOrigin();
  if (target !== 'local' && (target !== undefined || process.env.NODE_ENV === 'production')) return false;
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  return url.origin === origin && ['http:', 'https:'].includes(url.protocol)
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function clientAddress(req: IncomingMessage): string {
  // Solo en el contenedor de la demo, publicado en loopback detrás de Caddy.
  const header = req.headers['x-forwarded-for'];
  const forwarded = typeof header === 'string' && header.split(',').at(-1)?.trim();
  if (process.env.MESA_BETA_TARGET === 'beta1-demo' && forwarded && isIP(forwarded)) return forwarded;
  return req.socket.remoteAddress ?? 'unknown';
}

export function requestBudget(limit: number) {
  let window = 0;
  const counters = new Map<string, number>();
  return (req: IncomingMessage): boolean => {
    const now = Math.floor(Date.now() / 60_000);
    if (window !== now) {
      counters.clear();
      window = now;
    }
    const address = clientAddress(req);
    const count = counters.get(address) ?? 0;
    if (count >= limit || (!count && counters.size >= 4096)) return false;
    counters.set(address, count + 1);
    return true;
  };
}
