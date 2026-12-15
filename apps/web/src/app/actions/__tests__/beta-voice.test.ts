/** @jest-environment node */
import { createHash } from 'node:crypto'
import { createClient as createService } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/server'
import { checkDistributedRateLimit } from '@/utils/redis'
import { getBetaVoice, submitBetaVoice } from '../beta-voice'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/supabase/env', () => ({ getAdminSupabaseEnv: () => ({ url: 'http://localhost:54321', serviceRoleKey: 'test' }) }))
jest.mock('@/utils/redis', () => ({ checkDistributedRateLimit: jest.fn(), getClientIp: () => '127.0.0.1' }))

const user = '10000000-0000-4000-8000-000000000001'
const operation = '20000000-0000-4000-8000-000000000002'
const ticket = '30000000-0000-4000-8000-000000000003'
const previous = `${user}/${operation}/${ticket}.wav`
const getUser = jest.fn()
const single = jest.fn()
const rpc = jest.fn()
const pathRpc = jest.fn()
const mfa = jest.fn()
const upload = jest.fn()
const remove = jest.fn()
const download = jest.fn()
const from = jest.fn(() => ({ upload, remove, download }))
const rate = jest.mocked(checkDistributedRateLimit)

function wav(bytes = 24000, offset?: number) {
  const data = Buffer.alloc(44 + bytes)
  data.write('RIFF')
  data.writeUInt32LE(36 + bytes, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(12000, 24)
  data.writeUInt32LE(24000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(bytes, 40)
  if (offset !== undefined) data[offset] ^= 1
  return new Blob([data], { type: 'audio/wav' })
}
const input = { operationId: operation, origin: 'Inicio', kind: 'Algo falló', audio: wav() }
const profile = (role: string, is_banned = false) => ({ data: { role, is_banned } })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(createClient).mockResolvedValue({
    auth: { getUser, mfa: { getAuthenticatorAssuranceLevel: mfa } }, rpc: pathRpc,
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
  } as unknown as Awaited<ReturnType<typeof createClient>>)
  jest.mocked(createService).mockReturnValue({ storage: { from }, rpc } as unknown as ReturnType<typeof createService>)
  getUser.mockResolvedValue({ data: { user: { id: user } } })
  single.mockResolvedValue(profile('player'))
  rate.mockResolvedValue({ success: true, remaining: 1, reset: 1, limit: 2 })
  upload.mockResolvedValue({ error: null })
  remove.mockResolvedValue({ error: null })
  rpc.mockImplementation((_, args) => ({ data: { success: true, ticket_id: ticket, path: args.p_path } }))
  pathRpc.mockResolvedValue({ data: previous })
  download.mockResolvedValue({ data: input.audio })
})

describe('Nota de voz beta', () => {
  it('acepta hasta 120 segundos, calcula la huella y devuelve solo la referencia confirmada', async () => {
    const audio = wav(2880000)
    expect(await submitBetaVoice({ ...input, audio })).toEqual({ data: { ticket_id: ticket } })
    const path = upload.mock.calls[0][0]
    expect(path).toMatch(new RegExp('^' + user + '/' + operation + '/[a-f0-9-]{36}\\.wav$'))
    expect(from).toHaveBeenCalledWith('beta-voice')
    expect(upload).toHaveBeenCalledWith(path, expect.anything(), { upsert: false, contentType: 'audio/wav', cacheControl: '0' })
    expect(rpc).toHaveBeenCalledWith('create_beta_voice_issue', {
      p_user_id: user, p_operation_id: operation, p_path: path, p_size: audio.size,
      p_sha256: createHash('sha256').update(Buffer.from(await audio.arrayBuffer())).digest('hex'),
      p_message: '[Voz beta · Inicio] Algo falló',
    })
    expect(rate).toHaveBeenCalledTimes(2)
    expect(remove).not.toHaveBeenCalled()
  })

  it.each([
    { audio: wav(2880002) }, { audio: wav(0) }, { audio: wav(33) }, { audio: new Blob(['x']) },
    { origin: 'room-1' }, { operationId: 'fake' }, { kind: 'otra' }, { cards: 'nunca' },
    ...[0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40].map(index => ({ audio: wav(100, index) })),
  ])('rechaza datos ajenos o audio con tamaño, formato o duración inválidos (%#)', async override => {
    expect(await submitBetaVoice({ ...input, ...override })).toHaveProperty('error')
    expect(upload).not.toHaveBeenCalled()
  })

  it('cierra el acceso sin sesión, con cuenta bloqueada o sin límites operativos', async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } })
    single.mockResolvedValueOnce(profile('admin')).mockResolvedValueOnce(profile('player', true))
    for (let i = 0; i < 3; i++) expect(await submitBetaVoice(input)).toHaveProperty('error')
    rate.mockRejectedValueOnce(new Error('interno'))
    expect(await submitBetaVoice(input)).toHaveProperty('error')
    rate.mockResolvedValueOnce({ success: false, remaining: 0, reset: 0, limit: 1 })
    expect(await submitBetaVoice(input)).toHaveProperty('error')
    expect(upload).not.toHaveBeenCalled()
  })

  it('el reintento devuelve el caso previo y elimina solo la copia del intento', async () => {
    rpc.mockResolvedValueOnce({ data: { success: true, ticket_id: ticket, path: previous } })
    expect(await submitBetaVoice(input)).toEqual({ data: { ticket_id: ticket } })
    expect(remove).toHaveBeenCalledWith([upload.mock.calls[0][0]])
    expect(remove).not.toHaveBeenCalledWith([previous])
  })

  it('conserva la confirmación si falla la retirada de la copia sobrante', async () => {
    rpc.mockResolvedValueOnce({ data: { success: true, ticket_id: ticket, path: previous } })
    remove.mockRejectedValueOnce(new Error('storage sin respuesta'))
    expect(await submitBetaVoice(input)).toEqual({ data: { ticket_id: ticket } })
  })

  it('retira el audio rechazado y comunica la cuota compartida', async () => {
    rpc.mockResolvedValueOnce({ data: { success: false, code: 'beta_limit' } })
    expect(await submitBetaVoice(input)).toEqual({ error: 'Límite de reportes alcanzado. Inténtalo en 10 minutos.' })
    rpc.mockResolvedValueOnce({ data: { success: false, code: 'invalid' } })
    expect(await submitBetaVoice(input)).toHaveProperty('error')
    expect(remove).toHaveBeenCalledTimes(2)
  })

  it('no abre un caso sin subir, ni borra un audio si desconoce el resultado del commit', async () => {
    upload.mockResolvedValueOnce({ error: { message: 'interno' } })
    expect(await submitBetaVoice(input)).toHaveProperty('error')
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ error: { message: 'interno' } }).mockResolvedValueOnce({ data: { success: true } })
    for (let i = 0; i < 2; i++) {
      const result = await submitBetaVoice(input)
      expect(result).toHaveProperty('error')
      expect(JSON.stringify(result)).not.toContain('interno')
    }
    expect(remove).not.toHaveBeenCalled()
  })

  it('descarga solo la ruta otorgada a la sesión y no expone URL ni credenciales', async () => {
    expect(await getBetaVoice(ticket)).toEqual({ data: input.audio })
    expect(pathRpc).toHaveBeenCalledWith('get_beta_voice_path', { p_ticket_id: ticket })
    expect(download).toHaveBeenCalledWith(previous)
  })

  it('el administrador requiere MFA antes de comprobar la autorización SQL', async () => {
    single.mockResolvedValue(profile('admin'))
    mfa.mockResolvedValueOnce({ data: { currentLevel: 'aal1' } }).mockResolvedValueOnce({ data: { currentLevel: 'aal2' } })
    expect(await getBetaVoice(ticket)).toHaveProperty('error')
    expect(pathRpc).not.toHaveBeenCalled()
    expect(await getBetaVoice(ticket)).toHaveProperty('data')
  })

  it('falla cerrado con referencias ajenas, caducadas, rutas manipuladas o fallos de red', async () => {
    expect(await getBetaVoice('x')).toHaveProperty('error')
    getUser.mockResolvedValueOnce({ data: { user: null } })
    pathRpc.mockResolvedValueOnce({ error: { code: '42501' } }).mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: '../x' })
    for (let i = 0; i < 4; i++) expect(await getBetaVoice(ticket)).toHaveProperty('error')
    expect(download).not.toHaveBeenCalled()
    download.mockRejectedValueOnce(new Error('interno')).mockResolvedValueOnce({ error: {} })
    expect(await getBetaVoice(ticket)).toHaveProperty('error')
    expect(await getBetaVoice(ticket)).toHaveProperty('error')
  })
})
