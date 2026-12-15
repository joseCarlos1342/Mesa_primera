"use client"

import { m, AnimatePresence } from 'framer-motion'
import { Room } from '@colyseus/sdk'
import { remainingHandLimit } from '@/config/table-presets'
import { formatChips } from '@/utils/format'

interface ActionControlsProps {
  room: Room;
  phase: string;
  isMyTurn: boolean;
  selectedCards?: string[];
  onClearSelection?: () => void;
  /** Total bet amount in internal units (e.g. 1000000 = 10,000 chips). */
  totalBet?: number;
  /** Callback to send bet and clear chips. */
  onBetConfirm?: () => void;
  /** Callback to clear chip selection. */
  onBetClear?: () => void;
  /** Pique mínimo configurado (en centavos). */
  minPique?: number;
  /** Apuesta máxima actual en la ronda (synced desde el server). */
  currentMaxBet?: number;
  /** Apuesta del jugador local en esta ronda. */
  myRoundBet?: number;
  /** Fichas disponibles del jugador local. */
  myChips?: number;
  /** Aportes acumulados de todas las rondas, en centésimas de ficha. */
  handBetCents?: number;
  /** Si el jugador ya está restiado (all-in). */
  isAllIn?: boolean;
  /** Token del turno lateral, emitido por el motor. */
  lateralDecision?: string;
  /** Si el jugador pasó con juego en APUESTA_4_CARTAS — reclamará pique en DESCARTE. */
  passedWithJuego?: boolean;
  /** Opción válida de juego derivada por el servidor (null = aún no recibida). */
  validJuegoOption?: { hasJuego: boolean; handType: string } | null;
  /** Si se reabrió el Pique para que los que pasaron puedan igualar. */
  piqueReopenActive?: boolean;
  /** Prompt de resolución inmediata: paso definitivo con juego en APUESTA_4_CARTAS. */
  pasoJuegoChoice?: { hasJuego: boolean; handType: string } | null;
  /** Callback al resolver el prompt de paso-juego. */
  onPasoJuegoResolved?: () => void;
  /** Estado privado de la revalidación simultánea tras all-check. */
  juegoValidation?: { hasJuego: boolean; handType: string; minPique: number } | null;
  /** Callback al enviar una respuesta de revalidación. */
  onJuegoValidationResolved?: () => void;
}

const EMPTY_CARDS: string[] = [];
const ACTIVE_PHASES = ['PIQUE', 'APUESTA_4_CARTAS', 'JUEGO_VALIDACION', 'DESCARTE', 'GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL', 'DECLARAR_JUEGO'];
const BETTING_PHASES_4CARDS = ['APUESTA_4_CARTAS', 'GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL'];
const CHOICE_PANEL = 'flex w-max max-w-[min(22rem,45vw)] flex-col items-center gap-2 rounded-tl-2xl border-l border-t border-border-brass bg-surface-wood px-3 py-2 text-center text-text-primary md:p-3';
const CHOICE_BUTTON = 'min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-light';
const CHOICE_PRIMARY = `${CHOICE_BUTTON} bg-primary text-text-on-primary hover:bg-primary-light`;
const CHOICE_SECONDARY = `${CHOICE_BUTTON} border border-border-brass hover:border-primary hover:text-primary-light`;
const CHOICE_ROW = 'flex flex-wrap justify-center gap-2';

export function ActionControls({
  room, phase, isMyTurn, selectedCards = EMPTY_CARDS, onClearSelection,
  totalBet = 0, onBetConfirm, onBetClear, minPique = 500_000,
  currentMaxBet = 0, myRoundBet = 0, myChips = 0, handBetCents = 0, isAllIn = false, lateralDecision,
  passedWithJuego = false, validJuegoOption = null, piqueReopenActive = false,
  pasoJuegoChoice = null, onPasoJuegoResolved, juegoValidation = null, onJuegoValidationResolved,
}: ActionControlsProps) {
  if (!isMyTurn || !ACTIVE_PHASES.includes(phase)) return null;
  const remaining = remainingHandLimit(handBetCents);
  const available = Math.min(myChips, remaining);
  const atLimit = isAllIn || remaining === 0;
  if (atLimit && (phase === 'PIQUE' || BETTING_PHASES_4CARDS.includes(phase)) && !pasoJuegoChoice) return null;

  // En la apuesta de cuatro cartas, el jugador decide si canta su juego.
  if (pasoJuegoChoice && BETTING_PHASES_4CARDS.includes(phase)) {
    const canDeclineJuego = phase === 'APUESTA_4_CARTAS' && pasoJuegoChoice.hasJuego;
    const sendPasoJuego = (llevaJuego: boolean) => {
      if (navigator.vibrate) navigator.vibrate(50);
      room.send('paso-juego-response', { llevaJuego });
      onPasoJuegoResolved?.();
    };

    return (
      <AnimatePresence>
        <m.div
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 20, opacity: 0 }}
          transition={{ type: "spring", stiffness: 200, damping: 20 }}
          className={canDeclineJuego ? CHOICE_PANEL : 'flex flex-col items-center gap-1 z-[60] pointer-events-auto shrink-0 max-w-[calc(100vw-1rem)] overflow-x-auto bg-[#0a180e]/95 rounded-tl-2xl border-t border-l border-[#d4af37]/30 backdrop-blur-xl shadow-[0_-10px_30px_rgba(0,0,0,0.6)] px-3 py-2 md:p-3'}
        >
          <span className={canDeclineJuego ? 'font-semibold text-primary-light' : 'text-[11px] md:text-xs text-[#d4af37] font-bold uppercase tracking-wider'}>
            Tienes {pasoJuegoChoice.handType}
          </span>
          {canDeclineJuego && (
            <p className="max-w-[34ch] text-sm leading-snug">
              Si no cantas o se agota el tiempo: {pasoJuegoChoice.handType === 'CHIVO'
                ? 'conservas tus cartas sin mostrarlas y solo disputas lo que cubre tu aporte previo.'
                : 'te botas y devuelves tus cartas al mazo.'}
            </p>
          )}
          <div className={canDeclineJuego ? CHOICE_ROW : 'flex flex-row gap-1'}>
            {pasoJuegoChoice.hasJuego && (
              <button
                onClick={() => sendPasoJuego(true)}
                className={canDeclineJuego ? CHOICE_PRIMARY : 'h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#fdf0a6] via-[#d4af37] to-[#8a6d1c] text-[#2a1b04] rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#5c4613] active:scale-95 transition-all uppercase tracking-wider'}
              >
                Llevo Juego
              </button>
            )}
            {(canDeclineJuego || !pasoJuegoChoice.hasJuego) && (
              <button
                onClick={() => sendPasoJuego(false)}
                className={canDeclineJuego ? CHOICE_SECONDARY : 'h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#f87171] to-[#dc2626] text-white rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#7f1d1d] active:scale-95 transition-all uppercase tracking-wider'}
              >
                {canDeclineJuego ? 'No cantar' : 'No Llevo'}
              </button>
            )}
          </div>
        </m.div>
      </AnimatePresence>
    );
  }

  if (phase === 'JUEGO_VALIDACION') {
    if (!juegoValidation) return null;
    const validationCall = Math.min(available, juegoValidation.minPique);
    const sendValidation = (action: 'pass' | 'call' | 'claim-juego') => {
      if (navigator.vibrate) navigator.vibrate(50);
      room.send('juego-validation-response', {
        action,
        ...(action === 'call' ? { amount: validationCall } : {}),
      });
      onJuegoValidationResolved?.();
    };

    return (
      <AnimatePresence>
        <m.div
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 20, opacity: 0 }}
          className={CHOICE_PANEL}
        >
          <span className="font-semibold text-primary-light">
            {juegoValidation.hasJuego ? `Tienes ${juegoValidation.handType}` : 'No tienes combinación'}
          </span>
          {juegoValidation.hasJuego && (
            <p className="max-w-[34ch] text-sm leading-snug">
              Solo «Llevo Juego» reclama el pique. Entre reclamos, cuenta el valor de la mano.
            </p>
          )}
          <div className={CHOICE_ROW}>
            <button onClick={() => sendValidation('pass')} className={CHOICE_SECONDARY}>
              Pasar
            </button>
            {!atLimit && validationCall > 0 && (
              <button onClick={() => sendValidation('call')} className={CHOICE_SECONDARY}>
                Igualar al principal {formatChips(validationCall)}{validationCall < juegoValidation.minPique && ' (Resto)'}
              </button>
            )}
            {juegoValidation.hasJuego && (
              <button onClick={() => sendValidation('claim-juego')} className={CHOICE_PRIMARY}>
                Llevo Juego
              </button>
            )}
          </div>
        </m.div>
      </AnimatePresence>
    );
  }

  const is4CardBetting = BETTING_PHASES_4CARDS.includes(phase);
  const isPique = phase === 'PIQUE';
  const isDeclararJuego = phase === 'DECLARAR_JUEGO';
  const isLateral = phase === 'GUERRA_LATERAL';
  const exceedsAvailable = totalBet > available;
  const isBetBelowMin = isPique && totalBet > 0 && totalBet < minPique;

  // Pique obligatorio: La Mano ya fijó el monto y yo no soy La Mano
  const piqueFixed = isPique && currentMaxBet > 0;
  const canAffordPique = piqueFixed && available >= currentMaxBet;

  // For 4-card phases: determine call amount and affordability
  const callAmount = is4CardBetting ? Math.max(0, currentMaxBet - myRoundBet) : 0;
  const canAffordCall = available >= callAmount;
  const hasActiveBet = is4CardBetting && currentMaxBet > 0 && myRoundBet < currentMaxBet;
  // Show IR/Limpiar for pique always when chips selected, for 4-card only as raise
  const showPiqueBet = isPique && totalBet > 0;
  const showRaiseBet = is4CardBetting && totalBet > 0;

  const send = (action: string, extra?: object) => {
    if (navigator.vibrate) navigator.vibrate(50);
    room.send('action', { action, ...extra, ...(isLateral && { lateralDecision }) });
    onClearSelection?.();
  };

  return (
    <AnimatePresence>
      <m.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 20, opacity: 0 }}
        transition={{ type: "spring", stiffness: 200, damping: 20 }}
        className="flex flex-row items-center gap-1 z-[60] pointer-events-auto shrink-0 max-w-[calc(100vw-1rem)] overflow-x-auto whitespace-nowrap bg-[#0a180e]/95 rounded-tl-2xl border-t border-l border-[#d4af37]/30 backdrop-blur-xl shadow-[0_-10px_30px_rgba(0,0,0,0.6)] px-2 py-1 md:p-2"
      >
        {/* ── PIQUE: Monto fijo impuesto por La Mano ── */}
        {piqueFixed && canAffordPique && (
          <button
            onClick={() => {
              if (navigator.vibrate) navigator.vibrate(50);
              room.send('action', { action: 'voy', amount: currentMaxBet });
              onClearSelection?.();
            }}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#4ade80] to-[#16a34a] text-white rounded-lg font-bold text-[11px] md:text-xs shadow uppercase tracking-wider border-b-2 border-green-700 active:scale-95 transition-all"
          >
            {piqueReopenActive ? 'IGUALAR' : 'VOY'} {formatChips(currentMaxBet)}
          </button>
        )}
        {piqueFixed && !canAffordPique && available > 0 && (
          <button
            onClick={() => {
              if (navigator.vibrate) navigator.vibrate(50);
              room.send('action', { action: 'voy', amount: available });
              onClearSelection?.();
            }}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#fbbf24] to-[#d97706] text-[#1a0a00] rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#92400e] active:scale-95 transition-all uppercase tracking-widest"
          >
            Resto {formatChips(available)}
          </button>
        )}

        {/* ── PIQUE: Limpiar + IR (selección libre, solo La Mano o si no hay pique fijado) ── */}
        {showPiqueBet && !piqueFixed && (
          <button
            onClick={onBetClear}
            className="h-8 md:h-10 px-2 md:px-3 bg-gradient-to-b from-[#6b7280] to-[#374151] text-white rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#1f2937] active:scale-95 transition-all uppercase tracking-wider">
            Limpiar
          </button>
        )}
        {showPiqueBet && !piqueFixed && (
          <button 
            onClick={onBetConfirm}
            disabled={isBetBelowMin || exceedsAvailable}
            className={`h-8 md:h-10 px-3 md:px-5 rounded-lg font-bold text-[11px] md:text-xs shadow uppercase tracking-wider border-b-2 active:scale-95 transition-all ${
              isBetBelowMin || exceedsAvailable
                ? 'bg-gradient-to-b from-gray-500 to-gray-700 text-gray-300 border-gray-800 cursor-not-allowed opacity-60'
                : 'bg-gradient-to-b from-[#4ade80] to-[#16a34a] text-white border-green-700'
            }`}>
            IR! {formatChips(totalBet)}
          </button>
        )}
        {isPique && isBetBelowMin && !piqueFixed && (
          <span className="text-[11px] md:text-xs text-red-400 font-bold uppercase tracking-wider whitespace-nowrap">
            Mín: {formatChips(minPique)}
          </span>
        )}

        {/* ── 4-CARD PHASES: IR handles both Igualar and Raise ── */}
        {/* IR (Igualar) — when there's an active bet, no chips selected, and player can afford it */}
        {is4CardBetting && hasActiveBet && canAffordCall && callAmount > 0 && !showRaiseBet && (
          <button
            onClick={() => send('igualar')}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#4ade80] to-[#16a34a] text-white rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-green-700 active:scale-95 transition-all uppercase tracking-wider"
          >
            {isLateral ? 'Igualar' : 'IR'} {formatChips(callAmount)}
          </button>
        )}

        {/* IR (Resto) — when there's an active bet and player can't afford to call */}
        {is4CardBetting && hasActiveBet && !canAffordCall && available > 0 && !showRaiseBet && (
          <button
            onClick={() => send('resto')}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#fbbf24] to-[#d97706] text-[#1a0a00] rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#92400e] active:scale-95 transition-all uppercase tracking-widest"
          >
            IR Resto {formatChips(available)}
          </button>
        )}

        {/* Raise (IR) — for 4-card phases, when chips are selected */}
        {showRaiseBet && (
          <>
            <button
              onClick={onBetClear}
              className="h-8 md:h-10 px-2 md:px-3 bg-gradient-to-b from-[#6b7280] to-[#374151] text-white rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#1f2937] active:scale-95 transition-all uppercase tracking-wider">
              Limpiar
            </button>
            <button
              onClick={onBetConfirm}
              disabled={exceedsAvailable || myRoundBet + totalBet <= currentMaxBet}
              className="disabled:opacity-50 h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#4ade80] to-[#16a34a] text-white rounded-lg font-bold text-[11px] md:text-xs shadow uppercase tracking-wider border-b-2 border-green-700 active:scale-95 transition-all"
            >
              IR! {formatChips(totalBet)}
            </button>
          </>
        )}

        {/* ── DESCARTE: Llevo Juego (for players who passed with game) ── */}
        {phase === 'DESCARTE' && passedWithJuego && (
          <button
            onClick={() => {
              if (navigator.vibrate) navigator.vibrate(50);
              room.send('llevo-juego');
            }}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#fdf0a6] via-[#d4af37] to-[#8a6d1c] text-[#2a1b04] rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#5c4613] active:scale-95 transition-all uppercase tracking-wider"
          >
            Llevo Juego
          </button>
        )}

        {/* ── DESCARTE: only show Botar button when cards are selected (not for passedWithJuego) ── */}
        {phase === 'DESCARTE' && !passedWithJuego && selectedCards.length > 0 && (
          <button
            onClick={() => send('discard', { droppedCards: selectedCards })}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#fdf0a6] via-[#d4af37] to-[#8a6d1c] text-[#2a1b04] rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#5c4613] active:scale-95 transition-all uppercase tracking-wider"
          >
            Botar {selectedCards.length}
          </button>
        )}

        {/* ── DECLARAR_JUEGO: Show only the server-validated option ── */}
        {isDeclararJuego && validJuegoOption && validJuegoOption.hasJuego && (
          <button
            type="button"
            onClick={() => {
              if (navigator.vibrate) navigator.vibrate(50);
              room.send('declarar-juego', { tiene: true });
            }}
            className={CHOICE_PRIMARY}
          >
            {atLimit ? 'Llevo juego' : `Tengo ${validJuegoOption.handType}`}
          </button>
        )}
        {isDeclararJuego && validJuegoOption && !validJuegoOption.hasJuego && (
          <button
            onClick={() => {
              if (navigator.vibrate) navigator.vibrate(50);
              room.send('declarar-juego', { tiene: false });
            }}
            className="h-8 md:h-10 px-3 md:px-5 bg-gradient-to-b from-[#f87171] to-[#dc2626] text-white rounded-lg font-bold text-[11px] md:text-xs shadow border-b-2 border-b-[#7f1d1d] active:scale-95 transition-all uppercase tracking-wider"
          >
            No Tengo Juego
          </button>
        )}
        {/* Fallback: if server option not yet received, show loading */}
        {isDeclararJuego && !validJuegoOption && (
          <span className="text-[11px] md:text-xs text-[#d4af37] font-bold uppercase animate-pulse">
            Evaluando...
          </span>
        )}

        {/* ── PASO — hidden during DECLARAR_JUEGO and DESCARTE (en bajada se debe descartar obligatoriamente) ── */}
        {!isDeclararJuego && phase !== 'DESCARTE' && (
          <button
            onClick={() => {
              if (phase === 'DESCARTE') {
                // En DESCARTE, Paso = mantener todas las cartas (no botarse)
                send('discard', { droppedCards: [] });
              } else {
                send('paso');
              }
            }}
            className={isLateral ? CHOICE_SECONDARY : `h-8 md:h-10 px-3 md:px-6 rounded-lg font-bold text-[11px] md:text-sm shadow border-b-2 active:scale-95 transition-all uppercase tracking-widest ${
              // Check style (green/neutral) when no active bet in 4-card phases or DESCARTE
              ((is4CardBetting && !hasActiveBet) || phase === 'DESCARTE')
                ? 'bg-gradient-to-b from-[#6b7280] to-[#4b5563] text-white border-b-[#374151]'
                // Fold/Stay style (red) otherwise
                : 'bg-gradient-to-b from-[#f87171] to-[#dc2626] text-white border-b-[#7f1d1d]'
            }`}
          >
            {isLateral ? (hasActiveBet ? 'Pasar sin botarse' : 'Mostrar') : 'Paso'}
          </button>
        )}
      </m.div>
    </AnimatePresence>
  )
}
