'use client';

import { PlayerBadge } from '@/components/game/PlayerBadge';
import { Card } from '@/components/game/Card';
import { TablePots, TableSurface } from '@/components/game/TableSurface';
import { formatCurrency } from '@/utils/format';
import { parseCard } from '@/types/replay';
import type { ReplayFrame, ReplayPlayerFrame } from '@/types/replay';
import type { ReactNode } from 'react';

interface ReplayBoardProps {
  frame: ReplayFrame;
  /** Cartas conocidas por playerId (de cualquier frame previo). */
  cardFallbackByPlayerId?: Map<string, string[]>;
  /** Cartas conocidas por userId en frames anteriores. */
  cardFallbackByUserId?: Map<string, string[]>;
  className?: string;
  fullscreenHeaderControls?: ReactNode;
}

const HIDE_MANO_PHASES = new Set(['LOBBY', 'STARTING', 'BARAJANDO', 'SORTEO_MANO']);

const PHASE_LABELS: Record<string, string> = {
  LOBBY: 'En espera',
  STARTING: 'Iniciando',
  BARAJANDO: 'Barajando',
  SORTEO_MANO: 'Sorteo de mano',
  PIQUE: 'Pique',
  DESCARTE: 'Descarte',
  APUESTA_4_CARTAS: 'Apuesta',
  CANTICOS: 'Cánticos',
  REVELAR_CARTA: 'Revelar carta',
  GUERRA: 'Guerra',
  GUERRA_JUEGO: 'Guerra — juego',
  SHOWDOWN: 'Showdown',
  SHOWDOWN_WAIT: 'Showdown',
  END: 'Fin',
};

function phaseLabel(phase: string): string {
  return PHASE_LABELS[phase] ?? phase;
}

function PlayerSeat({
  player,
  frame,
  cardFallbackByPlayerId,
  cardFallbackByUserId,
}: {
  player: ReplayPlayerFrame;
  frame: ReplayFrame;
  cardFallbackByPlayerId?: Map<string, string[]>;
  cardFallbackByUserId?: Map<string, string[]>;
}) {
  const hideMano = HIDE_MANO_PHASES.has(frame.phase);
  const isActive = frame.turnPlayerId === player.id;
  const isDealer = !hideMano && frame.dealerId === player.id;

  const privateCards = player.privateCards ?? [];
  const revealedCards = player.revealedCards ?? [];
  // En modo repetición usamos la memoria progresiva (frames 0..index) para
  // jugadores que ya foldearon. Nunca debe alimentarse con frames futuros.
  const fallbackCards =
    cardFallbackByPlayerId?.get(player.id) ||
    cardFallbackByUserId?.get(player.userId) ||
    [];
  const visibleCards =
    privateCards.length > 0
      ? privateCards
      : fallbackCards.length > 0
        ? fallbackCards
        : revealedCards;
  const cardCount = player.cardCount ?? 0;
  // En showdown (o cuando hay cualquier revelación pública) las cartas de
  // jugadores foldeados deben verse nítidas: nada de opacidad reducida ni de
  // grayscale. Sólo aplicamos el tratamiento atenuado de "fold" en fases
  // anteriores al showdown, donde la mano sigue siendo privada/oculta.
  const isRevealPhase =
    frame.phase === 'SHOWDOWN' ||
    frame.phase === 'SHOWDOWN_WAIT' ||
    privateCards.length > 0 ||
    revealedCards.length > 0;
  const dimFolded = player.isFolded && !isRevealPhase;

  return (
    <div
      id={`replay-seat-${player.id}`}
      data-testid={`replay-player-${player.id}`}
      data-active={String(isActive)}
      data-folded={String(player.isFolded)}
      data-connected={String(player.isConnected)}
      className="relative flex min-w-0 flex-col items-center"
    >
      <div data-seat-zone="avatar" title={player.nickname || 'VACÍO'} className={`flex w-full flex-col items-center [&_.group]:max-w-full [&_.group>div:first-child]:max-w-full [&_.group>div:first-child>div:last-child]:min-w-0 [&_.group>div:first-child>div:last-child>span]:max-w-full [&_.group>div:first-child>div:last-child>span:last-child]:whitespace-normal [&_.group>div:first-child>div:last-child>span:last-child]:break-all [&_[data-testid=player-avatar]]:h-5! [&_[data-testid=player-avatar]]:w-5! [@media(max-height:400px)]:[&_.group>div:first-child]:py-0! ${isDealer ? '[@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)]:absolute [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)]:left-0 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)]:-top-[18px] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)]:mt-0 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)>div]:px-[2px]!' : ''}`}>
        <PlayerBadge
          player={player}
          isActive={isActive}
          isMe={false}
          isDealer={isDealer}
          turnOrder={player.turnOrder}
          isWaiting={player.isWaiting}
          isAllIn={player.isAllIn}
        />
      </div>
      <span
        data-testid={`replay-player-${player.id}-chips`}
        className="sr-only"
      >
        {formatCurrency(player.chips)}
      </span>
      <div
        data-testid={`replay-player-${player.id}-cards`}
        data-seat-zone="cards"
        className="mt-1 flex w-full flex-nowrap justify-center gap-px [@media(max-height:400px)]:mt-0"
      >
        {visibleCards.length > 0
          ? visibleCards.map((cardStr, idx) => {
              const parsed = parseCard(cardStr);
              return (
                <div key={`${player.id}-card-${idx}`} data-card-hidden="false" className={`flex min-w-0 flex-1 max-w-8 flex-col items-center [@media(max-height:400px)]:max-w-6 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:max-w-[18px] ${dimFolded ? 'opacity-30 grayscale' : ''}`}>
                  {parsed && <span className="w-full break-words text-center text-[11px] font-bold leading-4 text-[#f3edd7]" aria-hidden="true">{parsed.value} {parsed.suit.charAt(0)}</span>}
                  <Card suit={parsed?.suit} value={parsed?.value} isHidden={!parsed} priority className="w-full! h-auto! aspect-[2/3] [&_span]:text-[11px]! [&_span]:leading-none!" />
                </div>
              );
            })
          : Array.from({ length: cardCount }).map((_, idx) => (
              <div key={`${player.id}-back-${idx}`} data-card-hidden="true" className={`min-w-0 flex-1 max-w-8 [@media(max-height:400px)]:max-w-6 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:max-w-[18px] ${player.isFolded ? 'opacity-30 grayscale' : ''}`}>
                <Card isHidden priority className="w-full! h-auto! aspect-[2/3]" />
              </div>
            ))}
      </div>
      {player.roundBet > 0 && (
        <div
          data-testid={`replay-player-${player.id}-bet`}
          className="mt-1 max-w-full break-all rounded-full border border-[#8b6b2e] bg-[#160b08]/95 px-1 py-0.5 text-center font-mono text-[11px] font-bold leading-none text-[#4ade80] shadow-[0_6px_12px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(240,170,105,0.28)] md:text-xs [@media(max-height:400px)]:mt-0"
        >
          {formatCurrency(player.roundBet)}
        </div>
      )}
    </div>
  );
}

/** Normaliza la carta del fondo (`07-O`, `7O`, `7-Oros`) al formato de la mesa (`7-O`). */
function normalizeBottomCard(card: string | null | undefined): string | null {
  const parsed = card ? parseCard(card) : null;
  return parsed ? `${parsed.value}-${parsed.suit.charAt(0)}` : null;
}

/**
 * Repetición con la superficie y el mazo compartidos con la partida. Los pozos
 * se presentan por separado para dejar libre el centro de la mesa.
 */
export function ReplayBoard({ frame, cardFallbackByPlayerId, cardFallbackByUserId, fullscreenHeaderControls, className = '' }: ReplayBoardProps) {
  const seatedPlayers = frame.players.slice(0, 7);
  // Orden de celdas izquierda→derecha, de arriba hacia abajo; recorriendo el
  // perímetro en sentido horario se conserva el orden original del frame.
  const layouts: Record<number, [number[], number[]]> = {
    0: [[], []],
    1: [[0], []],
    2: [[0, 1], []],
    3: [[0, 1], [2]],
    4: [[0, 1], [3, 2]],
    5: [[0, 1, 2], [4, 3]],
    6: [[0, 1, 2], [5, 4, 3]],
    7: [[0, 1, 2, 3], [6, 5, 4]],
  };
  const [topIndices, bottomIndices] = layouts[seatedPlayers.length];
  const topPlayers = topIndices.map(index => seatedPlayers[index]);
  const bottomPlayers = bottomIndices.map(index => seatedPlayers[index]);
  const renderSeats = (players: ReplayPlayerFrame[]) => players.map(player => (
    <PlayerSeat key={player.id} player={player} frame={frame} cardFallbackByPlayerId={cardFallbackByPlayerId} cardFallbackByUserId={cardFallbackByUserId} />
  ));

  return (
    <div
      data-testid="replay-board"
      data-phase={frame.phase}
      className={`relative flex min-h-[420px] w-full min-w-0 flex-col bg-surface-wood font-sans rounded-xl ${className}`}
      style={{ backgroundColor: '#120806' }}
    >
      {/* Fase actual, con el mismo display de nogal y latón que los pozos. */}
      <div data-testid="replay-table-header" className={`${fullscreenHeaderControls ? 'sticky top-0 bg-[#120806]' : 'relative'} z-30 flex flex-wrap items-start justify-between gap-1 px-1 pt-1 [@media(max-height:400px)]:pt-0`}>
        <div data-testid="replay-pot-main" className="shrink-0 min-w-0 rounded-lg border border-[#8b6b2e] bg-[#160b08] px-1 text-center text-xs text-[#fdf0a6]">
          <div>Apuesta Principal</div><div className="font-mono break-all text-[#4ade80] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:whitespace-nowrap">{formatCurrency(frame.pot)}</div>
        </div>
        <div className="flex min-w-0 max-w-full items-center justify-center gap-1">
        <span
          data-testid="replay-phase"
          className="inline-flex min-w-0 break-all items-center rounded-full border border-[#8b6b2e] bg-[#160b08]/95 px-3 py-1.5 text-xs [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:px-1 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:text-[11px] font-bold uppercase tracking-[0.1em] text-[#fdf0a6] shadow-[0_8px_16px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(240,170,105,0.28)] md:text-sm"
        >
          {phaseLabel(frame.phase)}
        </span>
        {fullscreenHeaderControls}
        </div>
        <div data-testid="replay-pot-pique" className={`shrink-0 min-w-0 rounded-lg border border-[#8b6b2e] bg-[#160b08] px-1 text-center text-xs text-[#fdf0a6] ${frame.piquePot > 0 ? 'opacity-100' : 'opacity-55'}`}>
          <div>Apuesta Pique</div><div className="font-mono break-all text-[#4ade80] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:whitespace-nowrap">{formatCurrency(frame.piquePot)}</div>
        </div>
      </div>

      <div className="relative flex flex-1 shrink-0 flex-col">
      <TableSurface />
      <div data-testid="replay-seats-top" className="relative z-10 grid grid-flow-col auto-cols-fr items-start gap-x-1 px-1 pt-1 [@media(max-height:400px)]:pt-0 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:pt-[18px]">
        {renderSeats(topPlayers)}
      </div>
      <div className="relative min-h-14 flex-1 md:min-h-28 [@media(max-height:400px)]:min-h-14! [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:min-h-[40px]!">
        <TablePots
          pot={frame.pot}
          piquePot={frame.piquePot}
          bottomCard={normalizeBottomCard(frame.bottomCard)}
          compact
          className="mb-0 [&_[data-testid=pot-main]]:hidden [&_[data-testid=pot-pique]]:hidden [@media(max-height:400px)]:[&_#deck-center>div:not([data-testid=bottom-card])]:h-9! [@media(max-height:400px)]:[&_#deck-center>div:not([data-testid=bottom-card])]:w-6! [@media(max-height:400px)]:[&_[data-testid=bottom-card]]:w-8!"
        />
      </div>
      <div data-testid="replay-seats-bottom" className="relative z-10 grid grid-flow-col auto-cols-fr items-start gap-x-1 px-1 pb-1 [@media(max-height:400px)]:pb-0 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:pt-[18px]">
        {renderSeats(bottomPlayers)}
      </div>
      </div>
    </div>
  );
}
