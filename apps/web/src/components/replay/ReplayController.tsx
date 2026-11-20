'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, Maximize2, Minimize2 } from 'lucide-react';
import type { ReplayFrame } from '@/types/replay';
import { ReplayBoard } from './ReplayBoard';
import { useFullscreen } from '@/hooks/useFullscreen';

interface ReplayControllerProps {
  frames: ReplayFrame[];
  initialIndex?: number;
  /** Intervalo base en ms entre frames al reproducir (a velocidad 1x). */
  intervalMs?: number;
  /** Manos finales de la BD (mapa por userId / supabaseUserId). */
  finalHands?: Record<string, { cards?: string; nickname?: string }>;
  className?: string;
}

const SPEEDS = [0.5, 1, 2, 4] as const;

/**
 * Reproductor de replays v2. Gestiona estado de playback (frame actual, play/pause,
 * velocidad) y delega el render visual a `ReplayBoard`.
 */
export function ReplayController({
  frames,
  initialIndex = 0,
  intervalMs = 1500,
  finalHands: _finalHands,
  className = '',
}: ReplayControllerProps) {
  const total = frames.length;
  const clampedInitial = Math.min(Math.max(initialIndex, 0), Math.max(total - 1, 0));
  const [index, setIndex] = useState(clampedInitial);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const indexRef = useRef(index);
  indexRef.current = index;

  // Contenedor objetivo del fullscreen: SOLO la mesa + controles del replay,
  // nunca toda la app. El hook recibe este ref para apuntar a este nodo.
  const fullscreenTargetRef = useRef<HTMLDivElement | null>(null);

  // La pantalla completa solo se activa por petición explícita.
  const { isFullscreen, toggle: toggleFullscreen } = useFullscreen(fullscreenTargetRef);
  const immersive = isFullscreen;
  const handlePlayToggle = useCallback(() => setPlaying(p => !p), []);

  /**
   * Memoria progresiva: para cada índice de frame, calcula las últimas cartas
   * conocidas por playerId / userId mirando ÚNICAMENTE los frames 0..index.
   * Evita filtrar cartas reveladas en SHOWDOWN al primer paso del timeline.
   *
   * `finalHands` deliberadamente no participa: solo es fuente del resumen
   * final, no del estado intermedio.
   */
  const progressiveFallback = useMemo(() => {
    const byPlayerId: Map<string, string[]>[] = [];
    const byUserId: Map<string, string[]>[] = [];
    const accPid = new Map<string, string[]>();
    const accUid = new Map<string, string[]>();
    for (const f of frames) {
      for (const p of f.players) {
        if (p.privateCards && p.privateCards.length > 0) {
          accPid.set(p.id, p.privateCards);
          if (p.userId) accUid.set(p.userId, p.privateCards);
        }
      }
      // Snapshot inmutable por frame (clones para que mutaciones futuras no
      // afecten frames anteriores).
      byPlayerId.push(new Map(accPid));
      byUserId.push(new Map(accUid));
    }
    return { byPlayerId, byUserId };
  }, [frames]);

  const goNext = useCallback(() => {
    setIndex(i => Math.min(total - 1, i + 1));
  }, [total]);

  const goPrev = useCallback(() => {
    setIndex(i => Math.max(0, i - 1));
  }, []);

  // Autoplay con intervalo fijo; se detiene al llegar al último frame.
  useEffect(() => {
    if (!playing || total === 0) return;
    const delay = Math.max(50, intervalMs / speed);
    const id = setInterval(() => {
      setIndex(i => {
        if (i >= total - 1) {
          setPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, delay);
    return () => clearInterval(id);
  }, [playing, total, intervalMs, speed]);

  // Navegación por teclado
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input, button, select, textarea, a, [contenteditable="true"], [data-replay-viewport]')) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying(p => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev]);

  if (total === 0) {
    return (
      <div
        data-testid="replay-empty"
        className={`w-full rounded-xl border border-[#8b6b2e]/60 bg-[#120806] p-8 text-center ${className}`}
      >
        <p className="font-display text-[1.375rem] font-bold text-text-premium">Sin mesa para reproducir</p>
        <p className="mt-2 text-base text-[#bdb7a6]">
          Esta partida se grabó con el formato anterior y solo tiene el resumen y la línea de tiempo.
        </p>
      </div>
    );
  }

  const frame = frames[index];
  const fullscreenControls = (location: 'header' | 'floating') => (
    <>
      <button type="button" data-testid={`replay-${location}-prev`} onClick={goPrev} disabled={index === 0} aria-label="Paso anterior" className={`${secondaryControl} [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:h-[44px] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:w-[44px]`}>
        <SkipBack className="h-5 w-5" aria-hidden="true" />
      </button>
      <button type="button" data-testid={`replay-${location}-play`} onClick={handlePlayToggle} aria-label={playing ? 'Pausar' : 'Reproducir'} className={`${primaryControl} [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:h-[44px] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:w-[44px]`}>
        {playing ? <Pause className="h-5 w-5" aria-hidden="true" /> : <Play className="h-5 w-5" aria-hidden="true" />}
      </button>
      <button type="button" data-testid={`replay-${location}-next`} onClick={goNext} disabled={index >= total - 1} aria-label="Paso siguiente" className={`${secondaryControl} [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:h-[44px] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:w-[44px]`}>
        <SkipForward className="h-5 w-5" aria-hidden="true" />
      </button>
      <button type="button" data-testid={`replay-${location}-exit`} onClick={() => { void toggleFullscreen(); }} aria-label="Salir de pantalla completa" className={`${secondaryControl} [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:h-[44px] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:w-[44px]`}>
        <Minimize2 className="h-5 w-5" aria-hidden="true" />
      </button>
    </>
  );

  return (
    <div
      data-testid="replay-root"
      data-speed={String(speed)}
      className={`w-full space-y-3 [@media(max-height:500px)]:space-y-2 ${className}`}
    >
      {/*
        Wrapper específico del fullscreen: cuando está activo, ocupa 100vw/100vh
        sobre fondo opaco, sin nav ni menús externos. El navegador aplica el
        backdrop fullscreen al primer hijo del documento; este nodo es el target.
      */}
      <div
        ref={fullscreenTargetRef}
        data-testid="replay-fullscreen-target"
        data-fullscreen={String(isFullscreen)}
        data-immersive={String(immersive)}
        className={
          immersive
            ? 'fixed inset-0 z-[1000] w-screen h-screen bg-[#120806] flex flex-col'
            : 'relative'
        }
      >
        <div
          role="region"
          aria-label="Mesa de la repetición"
          data-replay-viewport
          tabIndex={0}
          className={`overflow-y-auto rounded-xl focus-visible:outline-2 focus-visible:outline-brand-gold-light ${immersive ? 'flex-1 min-h-0 overflow-x-auto' : 'overflow-x-hidden [@media(max-height:500px)]:max-h-[max(200px,calc(100dvh_-_120px))]'}`}
        >
          <ReplayBoard
            frame={frame}
            cardFallbackByPlayerId={progressiveFallback.byPlayerId[index]}
            cardFallbackByUserId={progressiveFallback.byUserId[index]}
            fullscreenHeaderControls={immersive ? (
              <div data-testid="replay-header-controls" className="hidden items-center gap-1 [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:flex">
                {fullscreenControls('header')}
              </div>
            ) : undefined}
            className={immersive ? 'min-h-full! rounded-none!' : ''}
          />
        </div>

        {/* Controles flotantes superpuestos. Deben vivir DENTRO del target
            de fullscreen porque el navegador oculta cualquier nodo externo
            al elemento en pantalla completa. */}
        {immersive && (
          <div
            data-testid="replay-floating-controls"
            className="z-[1001] flex shrink-0 items-center justify-center gap-2 border-t border-[#8b6b2e] bg-[#120806] px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] [@media(max-height:400px)]:pt-0 [@media(max-height:400px)]:pb-[env(safe-area-inset-bottom)] [@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:hidden"
          >
            {fullscreenControls('floating')}
          </div>
        )}
      </div>

      {/* Barra de progreso y controles regulares: solo fuera de fullscreen. */}
      {!immersive && (
        <div className="rounded-xl border border-[#8b6b2e]/60 bg-[#120806] p-3 shadow-[inset_0_1px_0_rgba(240,170,105,0.2)] sm:p-4 [@media(max-height:500px)]:flex [@media(max-height:500px)]:flex-wrap [@media(max-height:500px)]:items-center [@media(max-height:500px)]:gap-3 [@media(max-height:500px)]:py-2">
          <label htmlFor="replay-scrub" className="sr-only">
            Momento de la partida
          </label>
          <input
            id="replay-scrub"
            data-testid="replay-progress"
            type="range"
            min={0}
            max={Math.max(total - 1, 0)}
            value={index}
            onChange={(e) => {
              setPlaying(false);
              setIndex(Number(e.target.value));
            }}
            aria-valuetext={`Paso ${index + 1} de ${total}`}
            className="h-11 w-full cursor-pointer accent-[#e2b044]"
          />

          <div className="mt-2 flex w-full min-w-0 flex-col flex-wrap gap-3 sm:flex-row sm:items-center sm:justify-between [@media(max-height:500px)]:mt-0">
            <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <button
                type="button"
                data-testid="replay-prev"
                onClick={goPrev}
                disabled={index === 0}
                aria-label="Paso anterior"
                className={secondaryControl}
              >
                <SkipBack className="h-5 w-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="replay-play"
                onClick={handlePlayToggle}
                aria-label={playing ? 'Pausar' : 'Reproducir'}
                className={`${primaryControl} w-14`}
              >
                {playing ? <Pause className="h-6 w-6" aria-hidden="true" /> : <Play className="h-6 w-6 fill-current" aria-hidden="true" />}
              </button>
              <button
                type="button"
                data-testid="replay-next"
                onClick={goNext}
                disabled={index >= total - 1}
                aria-label="Paso siguiente"
                className={secondaryControl}
              >
                <SkipForward className="h-5 w-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="replay-fullscreen"
                onClick={() => { void toggleFullscreen(); }}
                aria-label="Pantalla completa"
                className={secondaryControl}
              >
                <Maximize2 className="h-5 w-5" aria-hidden="true" />
              </button>
              <span data-testid="replay-counter" className="ml-2 font-mono text-base tabular-nums text-[#d9d3bf]">
                {index + 1} / {total}
              </span>
            </div>

            <div role="group" aria-label="Velocidad" className="flex items-center justify-center gap-1 rounded-lg border border-[#8b6b2e]/50 p-1 sm:justify-end">
              {SPEEDS.map(s => (
                <button
                  type="button"
                  key={s}
                  data-testid={`replay-speed-${s}`}
                  onClick={() => setSpeed(s)}
                  aria-pressed={speed === s}
                  className={`min-h-10 min-w-12 rounded-md px-2 font-mono text-base font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
                    speed === s ? 'bg-[#0a2c20] text-brand-gold-light shadow-[inset_0_0_0_1px_rgba(197,160,89,0.6)]' : 'text-[#d9d3bf] hover:text-text-premium'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const primaryControl =
  'inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-brand-gold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light';
const secondaryControl =
  'inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#8b6b2e]/80 text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:pointer-events-none disabled:opacity-35';
