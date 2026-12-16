'use server'

import { tracked } from '@/lib/tracking'

import { createHash, randomUUID } from 'node:crypto'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { reportKinds, reportLimit, reportUnconfirmed } from '@/lib/beta-report'
import { checkDistributedRateLimit, getClientIp } from '@/utils/redis'
import { getAdminSupabaseEnv } from '@/utils/supabase/env'
import { createClient } from '@/utils/supabase/server'
import { hasAal2 } from './admin-guard'

const note = z.strictObject({
  operationId: z.uuid().toLowerCase(),
  origin: z.enum(['Inicio', 'Lobby', 'Mesa']),
  kind: z.enum(reportKinds),
  audio: z.instanceof(Blob).refine(file => file.type === 'audio/wav' && file.size >= 46 && file.size <= 2880044),
})
const path = z.string().refine(value => {
  const parts = value.split('/')
  return parts.length === 3 && value.endsWith('.wav') &&
    [parts[0], parts[1], parts[2].slice(0, -4)].every(id => z.uuid().safeParse(id).success)
})
const receipt = z.object({ success: z.literal(true), ticket_id: z.uuid(), path })
const failed = { error: reportUnconfirmed }
const unavailable = { error: 'No se pudo abrir esta nota. Comprueba tu acceso o si ya venció.' }
const invalid = { error: 'Audio inválido. Graba una nota de hasta dos minutos.' }

function voiceService() {
  const { url, serviceRoleKey } = getAdminSupabaseEnv()
  return createServiceClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

async function authorize(action: 'read' | 'write') {
  const client = await createClient()
  const { data: { user }, error } = await client.auth.getUser()
  if (error || !user) return null
  const ip = await getClientIp()
  const limits = await Promise.all([
    checkDistributedRateLimit(`voice:${action}:user:${user.id}`, action === 'read' ? 30 : 9, 600),
    checkDistributedRateLimit(`voice:${action}:ip:${ip}`, action === 'read' ? 150 : 60, 600),
  ])
  if (limits.some(limit => !limit.success)) return null
  const { data, error: denied } = await client.from('profiles').select('role,is_banned').eq('id', user.id).single()
  if (denied || data?.is_banned !== false) return null
  if (data.role !== 'player' && !(data.role === 'admin' && action === 'read' && await hasAal2(client))) return null
  return { client, userId: user.id }
}

// La única estructura admitida es PCM mono de 12 kHz, 16 bits, sin bloques adicionales.
// El tamaño real a 24.000 bytes/s determina la duración aunque se falsifique la cabecera.
function validWave(bytes: Buffer) {
  return bytes.length % 2 === 0 && bytes.toString('latin1', 0, 4) === 'RIFF'
    && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('latin1', 8, 16) === 'WAVEfmt '
    && bytes.readUInt32LE(16) === 16 && bytes.readUInt16LE(20) === 1 && bytes.readUInt16LE(22) === 1
    && bytes.readUInt32LE(24) === 12000 && bytes.readUInt32LE(28) === 24000 && bytes.readUInt16LE(32) === 2
    && bytes.readUInt16LE(34) === 16 && bytes.toString('latin1', 36, 40) === 'data'
    && bytes.readUInt32LE(40) === bytes.length - 44
}

export async function submitBetaVoice(input: unknown) {
  try {
    const parsed = note.safeParse(input)
    if (!parsed.success) return invalid
    const auth = await authorize('write')
    if (!auth) return failed
    const { operationId, origin, kind, audio } = parsed.data
    const bytes = Buffer.from(await audio.arrayBuffer())
    if (!validWave(bytes)) return invalid
    const service = voiceService()
    const bucket = service.storage.from('beta-voice')
    // Cada intento tiene una ruta distinta. Nunca hay que sobrescribir el audio previamente confirmado.
    const prefix = `${auth.userId}/${operationId}/`
    const filename = prefix + randomUUID() + '.wav'
    const { error: uploadError } = await bucket.upload(filename, bytes, {
      contentType: 'audio/wav', cacheControl: '0', upsert: false,
    })
    if (uploadError) return failed

    const { data, error } = await service.rpc('create_beta_voice_issue', {
      p_user_id: auth.userId, p_operation_id: operationId, p_message: `[Voz beta · ${origin}] ${kind}`,
      p_path: filename, p_sha256: createHash('sha256').update(bytes).digest('hex'), p_size: bytes.length,
    })
    // Si se perdió la respuesta, la limpieza diferida comprobará si hay un caso antes de borrar.
    if (error) return failed
    // El cron también retira las copias sobrantes si Storage no responde ahora.
    const removeCopy = () => bucket.remove([filename]).catch(() => undefined)
    if (data?.success === false) {
      await removeCopy()
      return data.code === 'beta_limit' ? { error: reportLimit } : failed
    }
    const confirmed = receipt.safeParse(data)
    if (!confirmed.success || !confirmed.data.path.startsWith(prefix)) return failed
    if (confirmed.data.path !== filename) await removeCopy()
    return { data: (await tracked(auth.client, 'issue', [{ ticket_id: confirmed.data.ticket_id }], row => row.ticket_id))[0]! }
  } catch {
    return failed
  }
}

export async function getBetaVoice(ticketId: unknown) {
  try {
    const id = z.uuid().safeParse(ticketId)
    if (!id.success) return unavailable
    const auth = await authorize('read')
    if (!auth) return unavailable
    // Solo la sesión puede resolver la ruta. La clave de servicio se usa después del control SQL.
    const { data, error } = await auth.client.rpc('get_beta_voice_path', { p_ticket_id: id.data })
    const key = path.safeParse(data)
    if (error || !key.success) return unavailable
    const result = await voiceService().storage.from('beta-voice').download(key.data)
    if (result.error || !result.data) return unavailable
    return { data: result.data }
  } catch {
    return unavailable
  }
}
