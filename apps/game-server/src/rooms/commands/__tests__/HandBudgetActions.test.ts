import type { Client } from 'colyseus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GameState, Player } from '../../../schemas/GameState'
import { SupabaseService } from '../../../services/SupabaseService'
import { MesaRoom } from '../../MesaRoom'
import { handlePlayerAction } from '../PlayerActionCommand'
import { handleProposePique } from '../PiqueVotingCommand'

vi.mock('../../../services/redis', () => ({ redis: {} }))
vi.mock('../../../services/SupabaseService', () => ({ SupabaseService: { recordBet: vi.fn() } }))

const bet = vi.mocked(SupabaseService.recordBet)
const limit = 10_000_000
const balance = 1_600_000_000
const phases = ['APUESTA_4_CARTAS', 'CANTICOS', 'GUERRA', 'GUERRA_JUEGO', 'GUERRA_LATERAL']

function setup(phase: string, committed = 9_000_000) {
  const room = new MesaRoom()
  room.setState(new GameState())
  Object.defineProperty(room, 'metadata', { value: {} })
  const player = Object.assign(new Player(), {
    id: 'seat', nickname: 'Ana', supabaseUserId: 'account', chips: balance,
    handBetCents: committed, declaredJuego: true,
  })
  const client = { sessionId: player.id, send: vi.fn() } as unknown as Client
  room.clientMap.set(player.id, client)
  room.state.players.set(player.id, player)
  room.seatOrder = [player.id]
  room.currentGameId = 'hand'
  room.state.phase = phase
  room.state.activeManoId = player.id
  room.state.turnPlayerId = player.id
  room.state.lateralDecision = 'decision'
  vi.spyOn(room, 'isDeclarationLateralContender').mockReturnValue(true)
  vi.spyOn(room, 'resolveDeclarationLateralPlayer').mockReturnValue(player)
  vi.spyOn(room, 'advanceTurnPhase2').mockImplementation(() => {})
  vi.spyOn(room, 'advanceTurnBetting').mockResolvedValue(undefined)
  vi.spyOn(room, 'advanceTurnPhaseDescarte').mockImplementation(() => {})
  vi.spyOn(room, 'clearTurnTimer').mockImplementation(() => {})
  vi.spyOn(room, 'startTurnTimer').mockImplementation(() => {})
  vi.spyOn(room, 'persistRecoveryCheckpoint').mockResolvedValue(true)
  vi.spyOn(room, 'broadcast').mockImplementation(() => {})
  const act = (action: string, amount?: number) =>
    handlePlayerAction(room, client, { action, amount, lateralDecision: 'decision' })
  return { room, player, client, act }
}

describe('Tope acumulado de fichas por mano de Beta 1', () => {
  beforeEach(() => bet.mockReset().mockResolvedValue({ success: true }))

  it.each(['PIQUE', ...phases])('rechaza una subida sobre el cupo antes de mover el turno en %s', async phase => {
    const { room, player, client, act } = setup(phase)
    await act('voy', 1_000_001)
    expect(client.send).toHaveBeenCalledWith('error', { message: expect.stringContaining('100.000') })
    expect(bet).not.toHaveBeenCalled()
    expect(room.clearTurnTimer).not.toHaveBeenCalled()
    expect(room.state.turnPlayerId).toBe(player.id)
    expect(room.currentTimeline).toHaveLength(0)
    expect([player.handBetCents, player.chips, player.hasActed]).toEqual([9_000_000, balance, false])
  })

  it.each([
    ['PIQUE', 'voy'], ['APUESTA_4_CARTAS', 'voy'], ['GUERRA', 'igualar'], ['GUERRA_JUEGO', 'resto'],
  ])('no descuenta sin identidad del ledger en %s con %s', async (phase, action) => {
    const { room, player, act } = setup(phase)
    player.supabaseUserId = ''
    if (action === 'igualar') room.state.currentMaxBet = 500_000
    await act(action, 500_000)
    expect(bet).not.toHaveBeenCalled()
    expect(room.clearTurnTimer).not.toHaveBeenCalled()
    expect([player.handBetCents, player.chips, room.state.pot, room.state.piquePot]).toEqual([9_000_000, balance, 0, 0])
  })

  it('una acción vacía no interrumpe el turno ni el siguiente envío', async () => {
    const { room, player, client, act } = setup('PIQUE')
    await handlePlayerAction(room, client, null)
    expect(room.clearTurnTimer).not.toHaveBeenCalled()
    await act('voy', 500_000)
    expect(player.handBetCents).toBe(9_500_000)
  })

  it.each(phases)('una igualación parcial en %s conserva el saldo y la elegibilidad', async phase => {
    const { room, player, act } = setup(phase)
    room.state.currentMaxBet = 2_000_000
    room.state.pot = 14_000_000
    player.roundBet = 200_000
    await act('igualar')
    expect(bet.mock.calls[0][1]).toBe(1_000_000)
    expect(player).toMatchObject({
      handBetCents: limit, isAllIn: true, isFolded: false, chips: balance - 1_000_000,
      totalMainBet: 1_000_000, roundBet: 1_200_000,
    })
    expect(room.state.currentMaxBet).toBe(2_000_000)
    expect(room.state.pot).toBe(15_000_000)
    expect(room.advanceTurnBetting).toHaveBeenCalledOnce()
  })

  it('acumula el pique, la subida, otra fase y un único resto aunque llegue dos veces', async () => {
    const { room, player, act } = setup('PIQUE', 0)
    await act('voy', 500_000)
    expect(player.handBetCents).toBe(500_000)
    room.state.phase = 'APUESTA_4_CARTAS'
    player.hasActed = false
    room.state.currentMaxBet = 0
    await act('voy', 3_500_000)
    expect(player.handBetCents).toBe(4_000_000)
    room.state.phase = 'GUERRA'
    player.hasActed = false
    room.state.currentMaxBet = player.roundBet = 0
    await Promise.all([act('resto'), act('resto')])
    expect(bet.mock.calls.map(call => call[1])).toEqual([500_000, 3_500_000, 6_000_000])
    expect(player).toMatchObject({ handBetCents: limit, chips: balance - limit, isAllIn: true, totalMainBet: 9_500_000 })
    expect(room.state.piquePot).toBe(500_000)
    expect(room.state.pot).toBe(9_500_000)
  })

  it('no gasta cupo por un débito rechazado y aplica solo tras confirmar el segundo intento', async () => {
    const { player, act } = setup('APUESTA_4_CARTAS')
    bet.mockResolvedValueOnce({ success: false, error: 'rechazada' })
    await act('voy', 1_000_000)
    expect(player).toMatchObject({ handBetCents: 9_000_000, chips: balance, hasActed: false })
    await act('voy', 1_000_000)
    expect(player).toMatchObject({ handBetCents: limit, chips: balance - 1_000_000, isAllIn: true })
    expect(bet.mock.calls[0]).toEqual(bet.mock.calls[1])
  })

  it.each([undefined, 2_000_000, 1_000_000])('iguala el pique con el cupo disponible (importe %s)', async amount => {
    const { room, player, act } = setup('PIQUE')
    room.state.activeManoId = 'other'
    room.state.currentMaxBet = 2_000_000
    bet.mockResolvedValueOnce({ success: false, uncertain: true })
    await act('voy', amount)
    expect(bet.mock.calls.map(call => call[1])).toEqual([1_000_000, 1_000_000])
    expect(bet.mock.calls[0]).toEqual(bet.mock.calls[1])
    expect(room.state.piquePot).toBe(1_000_000)
    expect(room.state.currentMaxBet).toBe(2_000_000)
    expect(player).toMatchObject({ handBetCents: limit, isAllIn: true, isFolded: false })
  })

  it.each([2_000_001, 1_500_000, 999_999])('rechaza precios ajenos al pique y al resto incluso con saldo limitado (%i)', async amount => {
    const { room, player, act } = setup('PIQUE')
    room.state.currentMaxBet = 2_000_000
    player.chips = 1_000_000
    await act('voy', amount)
    expect(bet).not.toHaveBeenCalled()
    expect(room.clearTurnTimer).not.toHaveBeenCalled()
  })

  it('un turno antiguo no permite gastar ni retirar un resto ya confirmado en cuatro cartas', async () => {
    const { room, player, act } = setup('APUESTA_4_CARTAS', limit)
    player.isAllIn = true
    room.state.currentMaxBet = 1_000_000
    for (const action of ['resto', 'igualar', 'paso']) await act(action)
    expect(bet).not.toHaveBeenCalled()
    expect(player.isFolded).toBe(false)
    expect(room.clearTurnTimer).not.toHaveBeenCalled()
  })

  it('alcanzar el tope no impide mantener las cartas en el descarte', async () => {
    const { room, player, act } = setup('DESCARTE', limit)
    player.isAllIn = true
    await act('discard')
    expect(room.advanceTurnPhaseDescarte).toHaveBeenCalledOnce()
    expect(player.hasActed).toBe(true)
    expect(player.isFolded).toBe(false)
  })

  it.each([limit + 1, 500_000.1, Number.NaN, Infinity])('no inicia una votación por un pique inválido de %s', amount => {
    const { room, client } = setup('LOBBY')
    handleProposePique(room, client, { amount })
    expect(room.state.minPique).toBe(500_000)
    expect(room.broadcast).not.toHaveBeenCalled()
  })

  it('admite el máximo exacto al proponer el pique de la siguiente mano', () => {
    const { room, client } = setup('LOBBY', limit)
    handleProposePique(room, client, { amount: limit })
    expect(room.state.minPique).toBe(limit)
  })
})
