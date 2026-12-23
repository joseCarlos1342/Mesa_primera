import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { evaluateHand as preview } from '../../../../web/src/utils/handEvaluation'
import { evaluateHand, splitAmount, compareHands } from '../combinations'
import { handleRequestResync } from '../commands/RoomLifecycleCommand'
import type { MesaRoom } from '../MesaRoom'
import type { Client } from 'colyseus'
import { availableBet, commitBet, remainingHandBudget } from '../core/hand-budget'
import { remainingHandLimit } from '../../../../web/src/config/table-presets'
import { Player } from '../../schemas/GameState'

const runs = Number(process.env.PROPERTY_RUNS ?? 100)
const seed = Number(process.env.PROPERTY_SEED ?? 20261222)
if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) throw Error('Parámetros de propiedades inválidos')

const options = { seed, numRuns:runs, path:process.env.PROPERTY_PATH ?? '' }
// Mantener la aserción original para que el ensayo dirigido distinga un defecto de un error del runner.
function verify<T>(property: fc.IProperty<T>) {
  const result = fc.check(property,options)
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
    verify(fc.property(steps, actions => {
      const player = Object.assign(new Player(), {chips: 15_000_000})
      let spent = 0
      for (const {amount,refund} of actions) {
        const before = player.chips
        if (amount > 0 && amount + spent <= 10_000_000) {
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
        expect(remainingHandLimit(spent)).toBe(availableBet(player))
      }
    }))
  })

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('cierra el cupo inválido %s', spent => {
    expect(remainingHandLimit(spent)).toBe(0)
    expect(remainingHandBudget(Object.assign(new Player(), {handBetCents:spent}))).toBe(0)
  })

  it('no entrega cartas a un espectador aunque quede una entrada de jugador con esa sesión', () => {
    const client = {sessionId:'s',send:vi.fn()} as unknown as Client
    const room = {
      spectators:new Set(['s']), clientMap:new Map(),
      state:{players:new Map([['s',{cards:'1-O,7-B'}]]),phase:'LOBBY',minPique:1}
    }
    handleRequestResync(room as unknown as MesaRoom,client)
    expect(client.send).not.toHaveBeenCalled()
    expect(room.clientMap.size).toBe(0)
    room.spectators.clear()
    handleRequestResync(room as unknown as MesaRoom,client)
    expect(client.send).toHaveBeenCalledWith('private-cards',['1-O','7-B'])
    expect(room.clientMap.get('s')).toBe(client)
  })
})
