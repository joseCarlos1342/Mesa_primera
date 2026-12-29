import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { evaluateHand as preview } from '../../../../web/src/utils/handEvaluation'
import { evaluateHand, splitAmount, compareHands } from '../combinations'
import { GameState, Player } from '../../schemas/GameState'
import { SupabaseService } from '../../services/SupabaseService'
import { handlePlayerAction, validateDroppedCards } from '../commands/PlayerActionCommand'
import { calculateSidePots } from '../core/PotManager'
import { createDeck } from '../core/DeckManager'
import { handleRequestResync } from '../commands/RoomLifecycleCommand'
import { MesaRoom } from '../MesaRoom'
import type { Client } from 'colyseus'
import { availableBet, commitBet, remainingHandBudget } from '../core/hand-budget'
import { remainingHandLimit } from '../../../../web/src/config/table-presets'

const runs = Number(process.env.PROPERTY_RUNS ?? 100)
const seed = Number(process.env.PROPERTY_SEED ?? 20261222)
if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) throw Error('Parámetros de propiedades inválidos')

const options = { seed, numRuns:runs, path:process.env.PROPERTY_PATH ?? '' }
// Mantener la aserción original para que el ensayo dirigido distinga un defecto de un error del runner.
function verify<T>(property: fc.IProperty<T>) {
  checkResult(fc.check(property, options))
}

function checkResult<T>(result: fc.RunDetails<T>) {
  if (!result.failed) return
  const details = 'seed=' + result.seed + ' path=' + result.counterexamplePath +
    ' ejemplo=' + fc.stringify(result.counterexample)
  if (result.errorInstance instanceof Error) {
    result.errorInstance.message += ' (' + details + ')'
    throw result.errorInstance
  }
  throw Error(details, { cause:result.errorInstance })
}


describe('Reglas de las manos y del reparto', () => {
  it('E-009 conserva cada centésima y reparte los residuos por asiento', () => {
    verify(fc.property(fc.integer({min:1,max:7}),fc.integer({min:0,max:2_000_000_000}), (count,total) => {
      const ids = Array.from({length:count}, (_, i) => 'asiento-' + i)
      const shares = splitAmount(total, ids)
      expect(shares.map(s => s.playerId)).toEqual(ids)
      expect(shares.reduce((sum, s) => sum + s.amount, 0)).toBe(total)
      for (const [i, share] of shares.entries()) {
        expect(Number.isSafeInteger(share.amount)).toBe(true)
        expect(share.amount).toBeGreaterThanOrEqual(0)
        expect(shares[0].amount - share.amount).toBeLessThanOrEqual(1)
        if (i) expect(share.amount).toBeLessThanOrEqual(shares[i-1].amount)
      }
    }))
  })

  it('la web y el motor coinciden con el reglamento al permutar cuatro cartas', () => {
    const hands = fc.uniqueArray(fc.integer({min:0,max:27}),{minLength:4,maxLength:4})
    verify(fc.property(hands, hand => {
      const groups = Array.from({length:4}, () => [] as number[])
      for (const card of hand) groups[card % 4].push(1 + Math.floor(card / 4))
      const suits = groups.filter(g => g.length)
      const points = suits.map(g => g.reduce((s,v) => s + [0,16,12,13,14,15,18,21][v], 0))
      const type = suits.length === 1 ? 'SEGUNDA' : suits.length === 4 ? 'PRIMERA'
        : suits.some(g => [1,6,7].every(rank => g.includes(rank))) ? 'CHIVO' : 'NINGUNA'
      const expected = { type, points: type === 'PRIMERA' ? points.reduce((a,b) => a+b) : Math.max(...points) }
      const cards = hand.map(i => (Math.floor(i / 4)+1) + '-' + 'OCEB'[i%4])
      const first = evaluateHand(cards.join(','))
      expect(first).toEqual(expected)
      expect(preview(cards.join(','))).toEqual(expected)
      expect(compareHands(first, evaluateHand(cards.reverse().join(',')))).toBe(0)
    }))
  })

  it.each([-1, 0.1, NaN, Infinity])('rechaza repartir %s', amount => {
    expect(() => splitAmount(amount,['a','b'])).toThrow(/entero no negativo/)
  })

  it('E-021 las apuestas y devoluciones conservan el compromiso bruto de la mano', () => {
    const steps = fc.array(fc.record({
      amount:fc.oneof(fc.integer({min:-1,max:10_000_001}),fc.constantFrom(0,1,10_000_000,10_000_001)),
      refund:fc.boolean(),
    }),{minLength:1,maxLength:12})
    verify(fc.property(steps, fc.integer({min: 0, max: 15_000_000}), (actions, balance) => {
      const player = Object.assign(new Player(), {chips: balance})
      let spent = 0
      for (const {amount,refund} of actions) {
        const before = player.chips
        if (amount > 0 && amount <= before && amount + spent <= 10_000_000) {
          commitBet(player, amount)
          spent += amount
          expect(player.chips).toBe(before - amount)
          if (refund) player.chips += amount
        } else {
          expect(() => commitBet(player,amount)).toThrow(RangeError)
          expect(player.chips).toBe(before)
        }
        expect(player.handBetCents).toBe(spent)
        expect(remainingHandBudget(player)).toBe(10_000_000 - spent)
        expect(remainingHandLimit(spent)).toBe(10_000_000 - spent)
        expect(availableBet(player)).toBe(Math.min(10_000_000 - spent, player.chips))
      }
    }))
  })

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('cierra el cupo inválido %s', spent => {
    expect(remainingHandLimit(spent)).toBe(0)
    expect(remainingHandBudget(Object.assign(new Player(), {handBetCents:spent}))).toBe(0)
  })

  it('E-021 devolver el exceso con recibo no repone el cupo ni permite un doble abono', async () => {
    const refund = vi.spyOn(SupabaseService, 'refundPlayer').mockResolvedValue({ success: true })
    try {
      const result = await fc.check(fc.asyncProperty(
        fc.integer({ min: 2, max: 10_000_000 }), fc.nat(10_000_000),
        async (amount, index) => {
          const matched = 1 + index % (amount - 1)
          refund.mockClear()
          const room = new MesaRoom()
          try {
            room.setState(new GameState())
            room.currentGameId = 'mano-local'
            room.state.phase = 'APUESTA_4_CARTAS'
            const players = [amount, matched].map((bet, seat) => {
              const id = 'p' + seat
              const p = Object.assign(new Player(), { id, supabaseUserId: id, connected: true, chips: bet })
              commitBet(p, bet)
              p.roundBet = p.totalMainBet = bet
              room.state.players.set(id, p)
              return p
            })
            room.state.pot = amount + matched
            const excess = amount - matched
            expect(await room.refundUncalledBet()).toBe(excess)
            expect(await room.refundUncalledBet()).toBe(0)
            expect(refund).toHaveBeenCalledTimes(1)
            expect(refund).toHaveBeenCalledWith('p0', excess, 'mano-local', expect.objectContaining({
              requireReceipt: true, operationId: 'uncalled-mano-local-p0-APUESTA_4_CARTAS-0',
            }))
            expect(room.state.pot).toBe(2 * matched)
            expect(players[0]).toMatchObject({
              chips: excess, roundBet: matched, totalMainBet: matched,
              handBetCents: amount, isAllIn: amount === 10_000_000,
            })
            expect(availableBet(players[0])).toBe(Math.min(excess, 10_000_000 - amount))
            expect(players[1]).toMatchObject({ chips: 0, handBetCents: matched })
          } finally {
            room.clock.clear()
          }
        },
      ), { ...options, examples: [[10_000_000, 0], [9_999_999, 1]] })
      checkResult(result)
    } finally {
      refund.mockRestore()
    }
  })

  it('conserva los aportes al formar pozos incluso si se retiran contribuyentes', () => {
    const steps = fc.array(fc.record({
      seat: fc.integer({ min: 0, max: 6 }),
      chips: fc.integer({ min: 1, max: 8 }),
      fold: fc.boolean(),
    }), { minLength: 1, maxLength: 20 })
    verify(fc.property(fc.integer({ min: 2, max: 7 }), steps, (count, actions) => {
      const seats = Array.from({ length: count }, (_, i) => ({
        id: String(i), eligible: true, totalMainBet: 0,
      }))
      let invested = 0
      for (const { seat, chips, fold } of actions) {
        const player = seats[seat % count]
        if (!player.eligible) continue
        player.totalMainBet += chips
        invested += chips
        if (fold) player.eligible = false
      }

      // Oráculo por ficha. Agrupar capas que tienen exactamente los mismos
      // aportantes, aunque uno haya perdido el derecho a ganar el pozo.
      const layers = new Map<string, { amount: number; eligiblePlayerIds: string[] }>()
      for (let chip = 1; chip <= Math.max(...seats.map(p => p.totalMainBet)); chip++) {
        const paid = seats.filter(p => p.totalMainBet >= chip)
        const key = paid.map(p => p.id).join(',')
        const layer = layers.get(key) ?? {
          amount: 0, eligiblePlayerIds: paid.filter(p => p.eligible).map(p => p.id),
        }
        layer.amount += paid.length
        layers.set(key, layer)
      }
      const frozen = Object.freeze(seats.map(p => Object.freeze(p)))
      for (const order of [frozen, [...frozen].reverse()]) {
        const pots = calculateSidePots(order)
        expect(pots.reduce((sum, pot) => sum + pot.amount, 0)).toBe(invested)
        expect(pots.map(pot => ({
          amount: pot.amount, eligiblePlayerIds: [...pot.eligiblePlayerIds].sort(),
        }))).toEqual([...layers.values()])
      }
    }))
  })

  it('el descarte solo consume cartas de la mano una vez y sin modificar la entrada', () => {
    const decks = fc.shuffledSubarray(createDeck(), { minLength: 5, maxLength: 5 })
    const ids = fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 6 })
    verify(fc.property(decks, ids, fc.jsonValue(), (deck, indexes, extra) => {
      const cards = deck.slice(0, 4)
      const hand = cards.join(',')
      const selection = indexes.map(i => deck[i])
      for (const candidate of [selection, [...selection, extra], extra]) {
        // Omitir la lista equivale a conservar la mano.
        const remaining = new Set<unknown>(cards)
        const valid = candidate === null || (Array.isArray(candidate) && candidate.every(card => remaining.delete(card)))
        const original = structuredClone(candidate)
        expect(validateDroppedCards(hand, candidate)).toBe(valid)
        expect(candidate).toEqual(original)
      }
    }))
  })

  it.each(['PIQUE', 'GUERRA'])('la cola rechaza importes inválidos sin consumir el turno en %s', async phase => {
    const invalid = fc.oneof(
      fc.integer({ max: 0 }), fc.integer().map(n => n + 0.5),
      fc.constantFrom(NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_VALUE),
      fc.jsonValue().filter(value => typeof value !== 'number'),
    )
    const debit = vi.spyOn(SupabaseService, 'recordBet').mockResolvedValue({
      success: false, isBalanceError: false, error: 'No se debía pedir el débito',
    })
    try {
      const result = await fc.check(fc.asyncProperty(
        fc.array(invalid, { minLength: 1, maxLength: 6 }),
        async amounts => {
          debit.mockClear()
          const room = new MesaRoom()
          try {
            Object.defineProperty(room, 'metadata', { value: { tableName: 'Mesa local' } })
            room.setState(new GameState())
            room.currentGameId = 'mano-local'
            room.seatOrder = ['a', 'b']
            Object.assign(room.state, {
              phase, activeManoId: 'a', turnPlayerId: 'a', minPique: 100,
            })
            const player = Object.assign(new Player(), {
              id: 'a', supabaseUserId: 'ana', connected: true, chips: 1000,
            })
            room.state.players.set('a', player)
            const send = vi.fn()
            const client = { sessionId: 'a', send } as unknown as Client
            room.clientMap.set('a', client)
            room.startTurnTimer()
            const timer = room.turnTimer
            await Promise.all(amounts.map(amount => handlePlayerAction(room, client, { action: 'voy', amount })))
            expect(debit).not.toHaveBeenCalled()
            expect(send).toHaveBeenCalledTimes(amounts.length)
            for (const args of send.mock.calls) {
              expect(args).toEqual(['error', { message: 'El importe de la apuesta no es válido' }])
            }
            expect(room.state.turnPlayerId).toBe('a')
            expect(room.turnTimer).toBe(timer)
            expect(timer?.active).toBe(true)
            expect(player.hasActed).toBe(false)
            expect(player.chips).toBe(1000)
            expect(room.state.piquePot).toBe(0)
            expect(room.currentTimeline).toEqual([])
            expect(room.ledgerWritesInFlight).toBe(0)
            expect(room.openingBetInFlightUserId).toBe('')
          } finally {
            room.clock.clear()
          }
        },
      ), { ...options, examples: [[[Number.MAX_SAFE_INTEGER + 1]]] })
      checkResult(result)
    } finally {
      debit.mockRestore()
    }
  })

  it('no entrega cartas a un espectador aunque quede una entrada de jugador con esa sesión', () => {
    const client = {sessionId:'s',send:vi.fn()} as unknown as Client
    const room = new MesaRoom()
    Object.defineProperty(room, 'metadata', {value: {}})
    room.setState(new GameState())
    room.state.phase='PIQUE'
    room.state.players.set('s',Object.assign(new Player(),{id:'s',cards:'1-O,7-B',connected:true}))
    room.spectators.set('s',client)
    room.clientMap.set('s',client)
    handleRequestResync(room,client)
    expect(client.send).not.toHaveBeenCalled()
    room.clientMap.delete('s')
    room.spectators.clear()
    handleRequestResync(room,client)
    expect(client.send).not.toHaveBeenCalled()
    expect(room.clientMap.size).toBe(0)
    room.clientMap.set('s',client)
    handleRequestResync(room,client)
    expect(client.send).toHaveBeenCalledWith('private-cards',['1-O','7-B'])
    expect(room.clientMap.get('s')).toBe(client)
    room.clock.clear()
  })
})
