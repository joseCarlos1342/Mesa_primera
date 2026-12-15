import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { validRedisDestination } from '../lib/security/beta-publication'

type Reply = {
  put: 'OK'
  get: string | null
  consume: string | null
  renew: number
  publish: number
  count: number
}

// Servicio de coordinación privado. Access autentica a Vercel ante el túnel.
// La firma del origen vincula cada respuesta a una única petición, incluso al
// reutilizar el mismo cuerpo. Una respuesta perdida nunca provoca un reenvío.
export async function bridge<T extends keyof Reply>(op: T, ...args: (string | number)[]): Promise<Reply[T]> {
  try {
    if (!validRedisDestination(false)) throw Error()
    const origin = process.env.MESA_BETA_REDIS_ORIGIN!
    const key = Buffer.from(process.env.MESA_BETA_REDIS_KEY!, 'hex')
    const sign = (s: string) => createHmac('sha256', key).update(s).digest('hex')
    const body = JSON.stringify([Date.now(), randomUUID(), op, ...args])
    const signature = sign('request:' + origin + ':' + body)
    const response = await fetch(origin + '/v1/coordination', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000),
      headers: {
        'Content-Type': 'application/json',
        'CF-Access-Client-Id': process.env.MESA_BETA_ACCESS_ID!,
        'CF-Access-Client-Secret': process.env.MESA_BETA_ACCESS_SECRET!,
        'X-Mesa-Signature': signature,
      },
      body,
    })
    const mac = response.headers.get('X-Mesa-Signature')
    if (response.status !== 200 || !mac || !/^[a-f0-9]{64}$/.test(mac)) throw Error()
    const raw = await response.text()
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(sign('response:' + signature + ':' + raw)))) throw Error()
    const value: unknown = JSON.parse(raw)
    if (op === 'get' || op === 'consume') {
      if (value !== null && typeof value !== 'string') throw Error()
    } else if (op === 'put') {
      if (value !== 'OK') throw Error()
    } else if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0
      || (op === 'count' && !value) || (op === 'renew' && value > 1)) throw Error()
    return value as Reply[T]
  } catch {
    throw new Error('Conexión privada no disponible')
  }
}
