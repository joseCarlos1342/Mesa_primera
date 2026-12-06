"use client"

import { formatCurrency } from '@/utils/format'
import { evaluateHand } from '@/utils/handEvaluation'

export interface ShowdownPlayer {
  id: string
  nickname: string
  revealedCards: string
  isFolded: boolean
  passedWithJuego?: boolean
  turnOrder?: number
  connected?: boolean
  isWaiting?: boolean
}

/** Importes en centavos, suministrados por el resultado confirmado del servidor. */
export interface ShowdownResults {
  kind: 'main' | 'pique' | 'single-reveal'
  winnerIds: string[]
  winnerReasons?: Record<string, string>
  awards: Array<{
    winnerId: string
    potIndex: number
    potAmount: number
    payout: number
    rake: number
  }>
}

interface ShowdownCinematicProps {
  players: ShowdownPlayer[]
  pot: number
  piquePot: number
  dealerId: string
  onDismiss?: () => void
  results?: ShowdownResults
}

function parseCard(cardStr: string) {
  const [value, suit] = cardStr.trim().split('-')
  const suits: Record<string, string> = {
    O: 'oros', C: 'copas', E: 'espadas', B: 'bastos',
    Oros: 'oros', Copas: 'copas', Espadas: 'espadas', Bastos: 'bastos',
  }
  const mappedSuit = suits[suit] || suit?.toLowerCase()
  return { value: String(Number(value)), suit: mappedSuit ? mappedSuit[0].toUpperCase() + mappedSuit.slice(1) : suit, src: `/cards/${value.padStart(2, '0')}-${mappedSuit}.webp?v=4` }
}

const HAND_RANK: Record<string, number> = { SEGUNDA: 4, CHIVO: 3, PRIMERA: 2, NINGUNA: 1 }
const CARD_PATTERN = /^(0?[1-7])-(O|C|E|B|Oros|Copas|Espadas|Bastos)$/

function hasCompletePublicHand(cards: string[]): boolean {
  if (cards.length !== 4 || !cards.every(card => CARD_PATTERN.test(card))) return false
  return new Set(cards.map(card => {
    const parsed = parseCard(card)
    return `${parsed.value}-${parsed.suit}`
  })).size === 4
}

/**
 * Respaldo visual mientras el servidor no envíe el resultado autoritativo.
 * Solo compara manos públicas completas y no decide premios ni pozos.
 */
function resolveFallbackWinners(players: ShowdownPlayer[], dealerId: string): string[] {
  const participants = players.filter(player =>
    !(player.isFolded && !player.passedWithJuego) &&
    player.connected !== false &&
    !player.isWaiting
  )
  if (participants.length === 0) return []

  const evaluated = participants.map(player => {
    const cards = player.revealedCards.split(',').map(card => card.trim()).filter(Boolean)
    if (!hasCompletePublicHand(cards)) return null
    const hand = evaluateHand(cards.join(','))
    return {
      id: player.id,
      rank: HAND_RANK[hand.type] ?? 0,
      points: hand.points + (player.id === dealerId ? 1 : 0),
    }
  })

  if (evaluated.some(entry => entry === null)) return []
  const hands = evaluated as NonNullable<(typeof evaluated)[number]>[]
  const best = hands.reduce((current, candidate) =>
    candidate.rank > current.rank ||
    (candidate.rank === current.rank && candidate.points > current.points)
      ? candidate
      : current
  )

  return hands
    .filter(entry => entry.rank === best.rank && entry.points === best.points)
    .map(entry => entry.id)
}

export function ShowdownCinematic({ players, pot, piquePot, dealerId, onDismiss, results }: ShowdownCinematicProps) {
  const fallbackWinnerIds = results ? [] : resolveFallbackWinners(players, dealerId)
  const winnerIds = new Set(results?.winnerIds ?? fallbackWinnerIds)
  const potIndexes = [...new Set(results?.awards.map(award => award.potIndex) ?? [])].sort((a, b) => a - b)
  const orderedPlayers = [...players].sort((a, b) =>
    Number(winnerIds.has(b.id)) - Number(winnerIds.has(a.id)) ||
    (a.turnOrder ?? 99) - (b.turnOrder ?? 99)
  )
  const hasResults = Boolean(results) || fallbackWinnerIds.length > 0

  return (
    <section aria-label="Resultado de la mano" className="absolute inset-0 z-60 flex min-h-0 flex-col overflow-hidden bg-surface-felt text-text-primary pointer-events-auto">
      <header className="shrink-0 border-b border-border-brass bg-surface-wood px-4 py-3 text-center sm:py-4">
        <h2 className="font-display text-2xl font-bold sm:text-3xl">Mostrando cartas</h2>
        {!hasResults && <p className="text-sm text-text-body-warm">Resultado no disponible</p>}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-4 pb-8 sm:px-6 sm:pt-6 sm:pb-10" tabIndex={0} aria-label="Detalle de la mano">
        <ul aria-label="Jugadores" className="mx-auto flex max-w-6xl flex-col items-center justify-center gap-4 sm:flex-row sm:flex-wrap sm:items-stretch sm:gap-5">
          {orderedPlayers.map(player => {
            const foldedWithoutJuego = player.isFolded && !player.passedWithJuego
            const cards = foldedWithoutJuego ? [] : player.revealedCards.split(',').map(card => card.trim()).filter(Boolean)
            const winner = winnerIds.has(player.id)
            const canEvaluate = !foldedWithoutJuego && !(player.isFolded && results?.kind === 'main')
            const hand = canEvaluate && hasCompletePublicHand(cards) ? evaluateHand(cards.join(',')) : null
            const handLabel = hand?.type === 'NINGUNA' ? 'Ninguna' : hand?.type === 'PRIMERA' ? 'Primera' : hand?.type === 'CHIVO' ? 'Chivo' : 'Segunda'
            return (
              <li key={player.id} className={`w-full min-w-0 max-w-sm rounded-xl border px-3 py-3 text-center sm:w-[min(100%,19rem)] ${winner ? 'border-primary bg-surface-leather' : 'border-border-brass bg-surface-wood'}`}>
                <div className="mb-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                  <h3 className="min-w-0 break-all text-lg font-bold">{player.nickname}</h3>
                  {player.id === dealerId && <span className="rounded-full border border-primary-muted px-2 text-sm text-primary-light">Mano</span>}
                  {winner && !hand && <span className="text-sm font-bold text-primary-light">Ganador</span>}
                </div>
                {player.passedWithJuego && <p className="mb-2 text-sm text-text-body-warm">Pasó con juego</p>}
                {foldedWithoutJuego ? (
                  <p className="py-4 text-text-body-warm">Retirado</p>
                ) : cards.length ? (
                  <div className="mx-auto flex max-w-[19rem] justify-center gap-1.5">
                    {cards.map((cardStr, index) => {
                      const card = parseCard(cardStr)
                      return <img key={`${cardStr}-${index}`} src={card.src} alt={`${card.value} de ${card.suit}`} className="min-w-0 w-1/4 max-w-18 rounded-md object-contain" />
                    })}
                  </div>
                ) : <p className="py-4 text-text-body-warm">Cartas no disponibles</p>}
                {hand ? (
                  <div className="mt-2">
                    <p className={`font-semibold ${winner ? 'text-primary-light' : 'text-text-primary'}`}>{winner ? `Ganador · ${handLabel} · ${hand.points} pts` : `${handLabel} · ${hand.points} puntos`}</p>
                    {player.id === dealerId && <p className="text-sm text-primary-light">Bono Mano +1 · {hand.points + 1} puntos para desempate</p>}
                  </div>
                ) : canEvaluate && cards.length > 0 && <p className="mt-2 text-sm text-text-body-warm">Evaluación no disponible</p>}
              </li>
            )
          })}
        </ul>
        {results && potIndexes.length > 0 && (
          <div className="mx-auto mt-6 max-w-2xl space-y-3" aria-label="Reparto de pozos">
            {potIndexes.map(potIndex => {
              const awards = results.awards.filter(award => award.potIndex === potIndex)
              const label = potIndex === 0 ? (results.kind === 'pique' ? 'Pozo pique' : 'Pozo principal') : `Pozo secundario ${potIndex}`
              return (
              <section key={potIndex} className="border-t border-border-brass pt-3">
                <h3 className="flex flex-wrap justify-between gap-x-3 text-lg font-bold"><span>{label}</span><span className="font-mono tabular-nums">{formatCurrency(awards[0].potAmount)}</span></h3>
                {awards.map((award, winnerIndex) => (
                  <p key={`${award.winnerId}-${winnerIndex}`} className="flex flex-wrap justify-between gap-x-3 text-text-body-warm">
                    <span className="break-all">{players.find(player => player.id === award.winnerId)?.nickname ?? award.winnerId}</span>
                    <span className="font-mono tabular-nums">{formatCurrency(award.payout)}</span>
                  </p>
                ))}
              </section>
              )
            })}
          </div>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-6 gap-y-2 border-t border-border-brass bg-surface-wood px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm">
          <p>Pozo <strong className="ml-1 font-mono text-base tabular-nums">{formatCurrency(pot)}</strong></p>
          {piquePot > 0 && <p>Pique <strong className="ml-1 font-mono text-base tabular-nums">{formatCurrency(piquePot)}</strong></p>}
        </div>
        {onDismiss && <button type="button" onClick={onDismiss} className="min-h-12 rounded-lg bg-primary px-8 font-bold text-text-on-primary hover:bg-primary-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-light">Cerrar</button>}
      </footer>
    </section>
  )
}
