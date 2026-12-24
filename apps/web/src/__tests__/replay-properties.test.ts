import * as fc from 'fast-check'
import { parseCard } from '@/types/replay'
import { sanitizeReplayFrames } from '@/lib/replay-sanitizer'

it.each(['1x-O', '1.5-C', '2-constructor', '7-toString', '1-O-B', 'x-E', '4-X'])(
  'descarta la carta malformada %s sin aceptar prefijos ni palos heredados', raw => {
    expect(parseCard(raw)).toBeNull()
  },
)

it('conserva las cartas del jugador y oculta las rivales incluso si se reordena el reparto', () => {
  const players = ['ana', 'luis', 'rosa'].map((userId,i) => ({userId, privateCards: [i+1]}))
  for (const viewer of ['ana', 'luis', 'rosa', 'externo']) {
    for (const order of [players, [...players].reverse()]) {
      const source = [{players: order, hint: {cards: [7], kind: 'deal'}}]
      const result = sanitizeReplayFrames(source,viewer)
      expect(result).toEqual([{players: order.map(p => p.userId === viewer ? p : {userId:p.userId}), hint:{kind:'deal'}}])
      expect(sanitizeReplayFrames(result,viewer)).toEqual(result)
      expect(source[0].hint.cards).toEqual([7])
      expect(players.map(p => p.privateCards)).toEqual([[1],[2],[3]])
    }
  }
})

it('acepta los tres formatos históricos y rechaza prefijos dañados reproducibles', () => {
  const runs = Number(process.env.PROPERTY_RUNS ?? 100)
  const seed = Number(process.env.PROPERTY_SEED ?? 20261222)
  if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) throw Error('Parámetros de propiedades inválidos')
  fc.assert(fc.property(
    fc.constantFrom('Oros','Copas','Espadas','Bastos'),
    fc.integer({min:0,max:99}),
    fc.integer({min:128,max:0xd7ff}),
    (suit,value,code) => {
      const invalid = String.fromCharCode(code)
      for (const token of [value+'-'+suit,value+'-'+suit[0],value+suit[0]]) {
        expect(parseCard(token)).toEqual({value,suit})
      }
      for (const token of [value+invalid+'-'+suit,invalid+value+suit[0],value+'-'+suit+invalid]) {
        expect(parseCard(token)).toBeNull()
      }
    },
  ), {seed,numRuns:runs,path:process.env.PROPERTY_PATH ?? ''})
})

it('un valor no textual nunca se convierte implícitamente en carta', () => {
  for (const input of [[], ['7O'], {toString:() => '3-C'}, null, 5, undefined]) {
    expect(parseCard(input as unknown as string)).toBeNull()
  }
})
