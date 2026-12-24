import { writeFileSync } from 'node:fs'
// Punto de entrada exclusivo del ensayo local. La aplicación no importa este archivo.
import { MesaRoom } from '../../apps/game-server/src/rooms/MesaRoom'
import { createDeck } from '../../apps/game-server/src/rooms/core/DeckManager'

type Deal = { hands: string[], replacements?: string }

// Cada fila se lee desde la Mano. Se juegan los turnos, apuestas, descartes y pagos
// del motor sin adelantar el reloj. Solo fijamos la permutación inicial del mazo.
const deals: Record<string, Deal> = {
  // Con tres jugadores la apuesta se resuelve por dos retiros sin canto.
  '12': { hands: ['2E 3E 4C 5C', '3B 4B 3O 5O', '2C 4E 4O 5E'] },
  // Al salir el tercero, el rival descarta el 3 de bastos y conserva el Chivo de oros.
  '12-dos': { hands: ['2E 3E 4C 5C', '3B 1O 6O 7O'], replacements: '6E 2B' },
  // El tercer jugador puede cantar el Chivo al cruzarse la apuesta.
  '13': { hands: ['2E 3E 4C 5C', '3B 4B 3O 5O', '1O 6O 7O 2C'] },
  // El Chivo de la Mano sobrevive al primer descarte, incluso tras validar a la vez.
  '14': {
    hands: ['2C 1O 6O 7O', '2E 3E 4C 5C', '3B 4B 3O 5O', '5B 6B 7E 1E'],
    replacements: '3C 1C 7C 6E 6C 2B 4O 4E 1B 7B',
  },
  // El tercer jugador con pocas fichas completa Chivo y gana el pozo principal.
  '15': {
    hands: ['2E 3E 4C 5C', '3B 4B 3O 5O', '5B 1O 6O 2C', '7E 1E 4E 6B', '2B 3C 6C 4O'],
    replacements: '5E 2O 7O 6E 7C',
  },
  // Dos pares del mismo valor en distinto palo empatan por delante de la Mano.
  '16': {
    hands: ['2B 2E 3E 4B', '3B 6O 3C 5E', '4E 6C 3O 5B',
      '2O 1E 4C 6B', '1O 2C 7B 4O', '1C 5C 6E 5O'],
    replacements: '1B 7O 7C 7E',
  },
  // Se agotan las 28 cartas. Dos Chivos sobreviven a la reposición.
  '17': {
    hands: ['2E 3E 4C 5C', '1O 6O 7O 2C', '1C 6C 7C 2O', '3B 4B 3O 5O',
      '5B 6B 7E 1E', '2B 3C 6E 4O', '1B 7B 4E 5E'],
  },
}

function permutation({ hands, replacements = '' }: Deal) {
  const parse = (row: string) => row.split(' ').filter(Boolean).map(card => card[0] + '-' + card[1])
  const seats = hands.map(parse)
  const head = [...seats.map(hand => hand[2]), ...seats.map(hand => hand[3]), ...parse(replacements)]
  const tail = seats.flatMap(hand => hand.slice(0, 2)).reverse()
  const available = createDeck()
  const middle = available.filter(card => !head.includes(card) && !tail.includes(card))
  const deck = [...head, ...middle, ...tail]
  if (deck.length !== 28 || new Set(deck).size !== 28 || !deck.every(card => available.includes(card))) {
    throw new Error('El reparto de prueba no contiene las 28 cartas distintas')
  }
  return deck
}

if (process.env.NODE_ENV !== 'development' || process.env.E2E_SCRIPTED_DEALS !== 'local' ||
    process.env.SUPABASE_URL !== 'http://127.0.0.1:54321' ||
    process.env.REDIS_URL !== 'redis://127.0.0.1:6379' || process.env.VERCEL) {
  throw new Error('Los repartos de prueba solo se permiten en el clon local')
}
const decks = new Map(Object.entries(deals).map(([id, deal]) => [id, permutation(deal)]))
const shuffle = MesaRoom.prototype.shuffleDeck
MesaRoom.prototype.shuffleDeck = function () {
  const id = /^QA Lote (1[2-7]) /.exec(this.metadata.tableName)?.[1]
  if (!id) return shuffle.call(this)
  // En el sorteo la última carta de la baraja es un oro. En pique se reparte
  // desde el final por parejas y en COMPLETAR desde el principio por vueltas.
  const deal = id === '12' && this.seatOrder.length === 2 ? '12-dos' : id
  const expected = decks.get(deal)!
  if (this.deck.length !== 28 || !expected.every(card => this.deck.includes(card))) {
    throw new Error('El motor no entregó una baraja completa antes de mezclar')
  }
  if (!this.piqueRoundNo) {
    this.deck.reverse()
    return
  }
  this.deck.sort((a, b) => expected.indexOf(a) - expected.indexOf(b))
  writeFileSync('/tmp/repartos/' + this.currentGameId, deal, { mode: 0o600 })
}

void import('../../apps/game-server/src/index')
