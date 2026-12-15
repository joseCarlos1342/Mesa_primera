import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import { cookies } from 'next/headers'
import { checkDistributedRateLimit, getClientIp, redis } from '@/utils/redis'

const ttl = 600
const unavailable = 'No pudimos verificar la solicitud. Inténtalo más tarde.'
export const expired = 'La verificación ha vencido. Vuelve a solicitar un código.'
const flows = ['register', 'login-set-pin', 'device-verify', 'recovery'] as const
export type ResendOtpFlow = (typeof flows)[number]

export async function limitAttempts(action: string, limit: number, seconds: number, phone?: string): Promise<string | null> {
  try {
    const subject = createHash('sha256').update(phone ?? await getClientIp()).digest('hex')
    const result = await checkDistributedRateLimit('auth:' + action + ':' + subject, limit, seconds)
    if (result.success) return null
    return action === 'sms'
      ? 'Espera 60 segundos antes de solicitar otro código.'
      : 'Demasiados intentos. Por favor espera antes de volver a intentar.'
  } catch {
    return unavailable
  }
}

// Una referencia aleatoria por navegador. El teléfono y el permiso para fijar
// la clave nunca viajan en el formulario ni en parámetros de navegación.
async function prepareReference(name: string, flow: string, value: string) {
  const id = randomUUID()
  const key = name + ':' + flow + ':' + id
  const result = await redis.setex(key, ttl, value).catch(() => null)
  if (result !== 'OK') return null
  return () => writeReference(name, id)
}

async function writeReference(name: string, id: string) {
  const jar = await cookies()
  jar.set(name, id, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    path: '/', maxAge: ttl,
  })
}

export async function beginSms(flow: ResendOtpFlow, phone: string) {
  const error = await limitAttempts('sms', 1, 60, phone)
  if (error) return { error }
  const confirm = await prepareReference('beta_sms', flow, phone)
  return confirm ? { confirm } : { error: unavailable }
}

async function readReference(name: string, flow: string) {
  const jar = await cookies()
  const id = jar.get(name)?.value
  return id && /^[0-9a-f-]{36}$/.test(id) ? { id, key: name + ':' + flow + ':' + id } : null
}

export async function currentSms(flow: string) {
  if (!flows.some(item => item === flow)) return null
  const reference = await readReference('beta_sms', flow)
  if (!reference) return null
  const { id, key } = reference
  const phone = await redis.get(key).catch(() => null)
  if (!phone || !/^\+57\d{10}$/.test(phone)) return null
  return {
    phone,
    async renew() {
      if (!await redis.expire(key, ttl).catch(() => false)) return false
      await writeReference('beta_sms', id)
      return true
    },
    async consume() {
      const value = await redis.consume(key).catch(() => null)
      if (value !== phone) return false
      const jar = await cookies()
      jar.delete('beta_sms')
      return true
    },
  }
}

export async function allowPin(flow: string, userId: string) {
  const confirm = await prepareReference('beta_pin', flow, userId)
  if (!confirm) return false
  await confirm()
  return true
}

export async function consumePin(flow: string, userId: string) {
  if (flow !== 'recovery' && flow !== 'register') return false
  const reference = await readReference('beta_pin', flow)
  if (!reference) return false
  const value = await redis.consume(reference.key).catch(() => null)
  if (value !== userId) return false
  const jar = await cookies()
  jar.delete('beta_pin')
  return true
}
