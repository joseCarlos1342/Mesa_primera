import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { randomUUID } from 'node:crypto'
import { adminRooms } from '../admin-rooms'

const { query, call } = vi.hoisted(() => ({ query: vi.fn(), call: vi.fn() }))
vi.mock('colyseus', () => ({ matchMaker: { query, remoteRoomCall: call } }))

const { claim, finish } = vi.hoisted(() => ({ claim: vi.fn(), finish: vi.fn() }))
vi.mock('../SupabaseService', () => ({ SupabaseService: { claimRoomCommand: claim, finishRoomCommand: finish } }))
const ticket = randomUUID()
const secret = randomUUID()
async function request(body: object | null, header: string = secret, roomTicket: unknown = ticket) {
  const res = { set: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() }
  await adminRooms({ headers: { 'x-internal-secret': header, 'x-room-ticket': roomTicket }, body } as unknown as Request, res as unknown as Response, vi.fn())
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store')
  return res
}

describe('control interno de salas', () => {
  beforeEach(() => {
    vi.stubEnv('INTERNAL_API_SECRET', secret)
    claim.mockResolvedValue(true)
    finish.mockResolvedValue(true)
    query.mockResolvedValue([{ roomId: 'visible' }, { roomId: 'rescate', private: true }])
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

  it.each([null,'inválido', [ticket]])('descarta una credencial de sala inválida antes de reservarla %#',async invalid=>{
    const response=await request(null,secret,invalid)
    expect(response.status).toHaveBeenCalledExactlyOnceWith(403)
    expect(response.json).toHaveBeenCalledWith({ok:false})
    expect(claim).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('exige autenticación interna antes de consultar el motor', async () => {
    expect((await request({ action: 'list' }, '')).status).toHaveBeenCalledWith(403)
    expect(query).not.toHaveBeenCalled()
  })

  it('no basta el secreto interno sin una autorización específica del administrador', async () => {
    claim.mockResolvedValueOnce(false)
    expect((await request({ action: 'list' })).status).toHaveBeenCalledWith(403)
    expect(claim).toHaveBeenCalledWith(ticket, { action: 'list' })
    expect(query).not.toHaveBeenCalled()
  })

  it('conserva el resultado aplicado aunque falle el registro final o la voz', async () => {
    const command = { action: 'kick', roomId: 'visible', gameId: 'g1', playerId: 'p1' }
    call.mockResolvedValueOnce('voice_pending').mockRejectedValueOnce(new Error())
    finish.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    expect((await request(command)).json).toHaveBeenCalledWith({ ok: true, voicePending: true, auditPending: true })
    expect(finish).toHaveBeenCalledWith(ticket, 'voice_pending')
    expect((await request(command)).status).toHaveBeenCalledWith(503)
    expect(finish).toHaveBeenLastCalledWith(ticket, 'unconfirmed')
  })

  it('distingue cancelación contable, resultado incierto y rechazo sin repetir la orden', async () => {
    const command = { action: 'close', roomId: 'visible', gameId: 'g1' }
    call.mockResolvedValueOnce('hand_cancelled').mockResolvedValueOnce('unconfirmed').mockResolvedValueOnce(false)
    const partial = await request(command)
    expect(partial.status).toHaveBeenCalledWith(409)
    expect(partial.json).toHaveBeenCalledWith({ ok: false, handCancelled: true, auditPending: false })
    expect((await request(command)).status).toHaveBeenCalledWith(503)
    expect((await request(command)).status).toHaveBeenCalledWith(409)
    expect(finish.mock.calls).toEqual([[ticket, 'hand_cancelled'], [ticket, 'unconfirmed'], [ticket, 'rejected']])
    expect(call).toHaveBeenCalledTimes(3)
  })

  it('reintenta el acuse sin repetir la orden de cierre', async () => {
    call.mockResolvedValueOnce(true)
    finish.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const result = await request({ action: 'close', roomId: 'visible', gameId: 'g1' })
    expect(result.json).toHaveBeenCalledWith({ ok: true, voicePending: false, auditPending: false })
    expect(finish.mock.calls).toEqual([[ticket, 'applied'], [ticket, 'applied']])
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('solo lista los resúmenes públicos confirmados', async () => {
    call.mockResolvedValueOnce({ id: 'visible' }).mockResolvedValueOnce(null)
    expect((await request({ action: 'list' })).json).toHaveBeenCalledWith({ ok: true, complete: true, rooms: [{ id: 'visible' }] })
    expect(call).toHaveBeenCalledTimes(1)
    expect((await request({ action: 'list' })).json).toHaveBeenCalledWith({ ok: true, complete: true, rooms: [] })
  })

  it('mantiene las salas disponibles si una desaparece y avisa si fallan todas', async () => {
    query.mockResolvedValueOnce([{ roomId: 'visible' }, { roomId: 'cerrada' }])
    call.mockResolvedValueOnce({ id: 'visible' }).mockRejectedValue(new Error('no disponible'))
    expect((await request({ action: 'list' })).json).toHaveBeenCalledWith({ ok: true, complete: false, rooms: [{ id: 'visible' }] })
    expect((await request({ action: 'list' })).status).toHaveBeenCalledWith(503)
  })

  it('valida la orden y exige confirmación de la sala original', async () => {
    const command = { action: 'kick', roomId: 'visible', gameId: 'g1' }
    expect((await request(command)).status).toHaveBeenCalledWith(400)
    expect((await request({ ...command, action: 'close', roomId: 'rescate' })).status).toHaveBeenCalledWith(409)
    expect(call).not.toHaveBeenCalled()
    call.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    expect((await request({ ...command, action: 'pause' })).status).toHaveBeenCalledWith(409)
    expect((await request({ ...command, playerId: 'p1' })).status).toHaveBeenCalledWith(200)
    expect(call).toHaveBeenLastCalledWith('visible', 'adminControlWithReceipt', ['g1', 'kick', 'p1', ticket])
    query.mockRejectedValueOnce(new Error())
    expect((await request({ action: 'list' })).status).toHaveBeenCalledWith(503)
  })
})
