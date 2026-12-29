/** @jest-environment node */
import { sendBroadcast, getBroadcastHistory } from '@/app/actions/admin-broadcast'
import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

const rpc = jest.fn()
const getUser = jest.fn()
const single = jest.fn()
const mfa = jest.fn()
const input = { type: 'security', title: ' Título ', body: ' Mensaje ' } as const
const receipt = { broadcastId: 'id', audienceCount: 1500, createdAt: '2026-12-01T12:00:00Z' }
const original = process.env.INTERNAL_API_SECRET

beforeEach(() => {
  jest.resetAllMocks()
  delete process.env.INTERNAL_API_SECRET
  getUser.mockResolvedValue({ data: { user: { id: 'admin' } } })
  mfa.mockResolvedValue({ data: { currentLevel: 'aal2' } })
  single.mockResolvedValue({ data: { role: 'admin' } })
  ;(createClient as jest.Mock).mockResolvedValue({
    auth: { getUser, mfa: { getAuthenticatorAssuranceLevel: mfa } },
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
    rpc,
  })
})
afterEach(() => {
  jest.restoreAllMocks()
  if (original === undefined) delete process.env.INTERNAL_API_SECRET
  else process.env.INTERNAL_API_SECRET = original
})

it('autoriza el envío y la consulta antes de acceder a las RPC', async () => {
  getUser.mockResolvedValueOnce({ data: { user: null } })
  await expect(sendBroadcast(input)).rejects.toThrow('No autenticado')
  single.mockResolvedValueOnce({ data: { role: 'player' } })
  await expect(sendBroadcast(input)).rejects.toThrow('Acceso denegado')
  mfa.mockResolvedValue({ data: { currentLevel: 'aal1' } })
  await expect(sendBroadcast(input)).rejects.toThrow(/multifactor/)
  await expect(getBroadcastHistory()).rejects.toThrow(/multifactor/)
  expect(rpc).not.toHaveBeenCalled()
})

it('valida el tipo y solo confirma la audiencia persistida, incluso con más de mil jugadores', async () => {
  await expect(sendBroadcast({ ...input, type: 'otro' as never })).rejects.toThrow('Tipo inválido')
  rpc.mockResolvedValue({ data: receipt })
  await expect(sendBroadcast(input)).resolves.toEqual({ success: true, broadcastId: 'id', audienceCount: 1500 })
  expect(rpc).toHaveBeenCalledWith('admin_send_broadcast', { p_type: 'security', p_title: 'Título', p_body: 'Mensaje' })
  expect(revalidatePath).toHaveBeenCalledWith('/admin/broadcast')
})

it('propaga fallos de la transacción y del límite entre envíos sin confirmar entregas', async () => {
  rpc.mockResolvedValueOnce({ error: { message: 'Espera 30 segundos' } }).mockResolvedValue({ data: null })
  await expect(sendBroadcast(input)).rejects.toThrow('Espera 30 segundos')
  await expect(sendBroadcast(input)).rejects.toThrow('No se pudo confirmar')
  expect(revalidatePath).not.toHaveBeenCalled()
})

it('un fallo de tiempo real no duplica las notificaciones persistidas', async () => {
  process.env.INTERNAL_API_SECRET = crypto.randomUUID()
  const emit = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('sin conexión'))
  jest.spyOn(console, 'error').mockImplementation(() => {})
  rpc.mockResolvedValue({ data: receipt })
  await expect(sendBroadcast(input)).resolves.toMatchObject({ success: true })
  expect(emit).toHaveBeenCalledTimes(1)
  expect(rpc).toHaveBeenCalledTimes(1)
})

it('consulta los totales completos y no oculta un fallo de lectura', async () => {
  const rows = [{ id: 'id', audience_count: 1500, read_count: 1200, push_sent_count: 850, push_failed_count: 5 }]
  rpc.mockResolvedValueOnce({ data: rows })
    .mockResolvedValueOnce({ error: new Error('referencias no disponibles') })
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValue({ error: new Error('fallo') })
  await expect(getBroadcastHistory()).resolves.toEqual(rows)
  expect(rpc).toHaveBeenCalledWith('admin_broadcast_history', { p_limit: 50 })
  await expect(getBroadcastHistory(5)).resolves.toEqual([])
  await expect(getBroadcastHistory()).rejects.toThrow('fallo')
})

it('abre el aviso solicitado por referencia aunque no sea el último y rechaza identificadores inválidos', async () => {
  const id = '00000000-0000-4000-8000-000000000021'
  await expect(getBroadcastHistory(1, 'inválido')).resolves.toEqual([])
  expect(rpc).not.toHaveBeenCalled()
  rpc.mockResolvedValueOnce({ data: [{ id, read_count: 9 }] })
    .mockResolvedValueOnce({ data: { [id]: 'DIF-41' } })
  await expect(getBroadcastHistory(1, id)).resolves.toEqual([{ id, read_count: 9, display_reference: 'DIF-41' }])
  expect(rpc).toHaveBeenCalledWith('admin_broadcast_history', { p_limit: 1, p_id: id })
  expect(rpc).toHaveBeenCalledWith('tracking_labels', { p_kind: 'broadcast', p_ids: [id] })
})
