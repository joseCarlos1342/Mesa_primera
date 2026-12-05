'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { SegmentOrientation, TutorialDefinition } from '../tutorialCatalog'

interface TutorialVideoPlayerProps {
  readonly tutorial: TutorialDefinition
  readonly onClose: () => void
}

export interface CaptionCue {
  readonly start: number
  readonly end: number
  readonly text: string
}

function seconds(stamp: string): number {
  const parts = stamp.trim().split(':').map(Number)
  return parts.reduce((total, part) => total * 60 + part, 0)
}

/** Lector mínimo de WebVTT: tiempos y texto de cada cue. */
export function parseVtt(source: string): CaptionCue[] {
  return source
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .flatMap((block) => {
      const lines = block.split('\n')
      const timing = lines.findIndex((line) => line.includes('-->'))
      if (timing === -1) return []
      const [from, to] = lines[timing].split('-->')
      const text = lines.slice(timing + 1).join(' ').trim()
      return text ? [{ start: seconds(from), end: seconds(to.trim().split(/\s+/)[0]), text }] : []
    })
}

function cueAt(cues: readonly CaptionCue[], time: number): number {
  if (cues.length === 0) return -1
  const index = cues.findIndex((cue) => time >= cue.start && time < cue.end)
  if (index !== -1) return index
  return time >= cues[cues.length - 1].end ? cues.length - 1 : 0
}

// La pantalla interior tiene la proporción exacta de la grabación (390×844 o 844×390)
// y se dimensiona por el ancho: el video la llena entero, sin franjas ni desborde.
const FRAME: Record<SegmentOrientation, { screen: string; label: string }> = {
  portrait: {
    screen: 'aspect-[390/844] w-[min(62vw,250px,27.7dvh)] rounded-[1.75rem] lg:w-[min(30dvh,290px)]',
    label: 'Celular vertical',
  },
  landscape: {
    screen: 'aspect-[844/390] w-[min(92vw,640px,130dvh)] rounded-[1.25rem] lg:w-[min(52vw,620px)]',
    label: 'Mesa horizontal',
  },
}

/**
 * Tutorial en video dentro de un marco de celular.
 * - Móvil: teléfono centrado y, debajo, el subtítulo en un bloque fijo de dos líneas.
 * - Escritorio (lg): dos columnas; a la izquierda título, subtítulo y lista de pasos
 *   (se puede saltar a cualquiera), a la derecha el teléfono.
 * Los subtítulos nunca se dibujan sobre el video: se leen del VTT.
 */
export function TutorialVideoPlayer({ tutorial, onClose }: TutorialVideoPlayerProps) {
  const { segments, poster } = tutorial.video
  const videoRef = useRef<HTMLVideoElement>(null)
  const autoplayRef = useRef(true)
  const pendingSeekRef = useRef<number | null>(null)
  const [segmentIndex, setSegmentIndex] = useState(0)
  const [cues, setCues] = useState<readonly CaptionCue[][]>(() => segments.map(() => []))
  const [cueIndex, setCueIndex] = useState(0)
  const segment = segments[segmentIndex]
  const frame = FRAME[segment.orientation]

  useEffect(() => {
    let current = true
    Promise.all(
      segments.map((item) =>
        fetch(item.captions)
          .then((response) => (response.ok ? response.text() : ''))
          .then(parseVtt)
          .catch(() => []),
      ),
    ).then((loaded) => {
      if (current) setCues(loaded)
    })
    return () => {
      current = false
    }
  }, [segments])

  useEffect(() => {
    const element = videoRef.current
    if (!element) return
    if (pendingSeekRef.current === null) setCueIndex(0)
    if (!autoplayRef.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const playing = element.play?.()
    if (playing && typeof playing.catch === 'function') playing.catch(() => undefined)
  }, [segmentIndex])

  const syncCaption = useCallback(() => {
    const element = videoRef.current
    if (element) setCueIndex(cueAt(cues[segmentIndex] ?? [], element.currentTime))
  }, [cues, segmentIndex])

  const applyPendingSeek = useCallback(() => {
    const element = videoRef.current
    if (!element || pendingSeekRef.current === null) return
    element.currentTime = pendingSeekRef.current
    pendingSeekRef.current = null
  }, [])

  const handleEnded = useCallback(() => {
    if (segmentIndex < segments.length - 1) {
      autoplayRef.current = true
      setSegmentIndex(segmentIndex + 1)
    }
  }, [segmentIndex, segments.length])

  const showSegment = (index: number) => {
    autoplayRef.current = true
    pendingSeekRef.current = null
    setSegmentIndex(index)
  }

  const jumpTo = (index: number, cue: CaptionCue, cueNo: number) => {
    autoplayRef.current = true
    setCueIndex(cueNo)
    if (index === segmentIndex) {
      if (videoRef.current) videoRef.current.currentTime = cue.start
      return
    }
    pendingSeekRef.current = cue.start
    setSegmentIndex(index)
  }

  const previousSteps = cues.slice(0, segmentIndex).reduce((sum, list) => sum + list.length, 0)
  const caption = (cues[segmentIndex] ?? [])[cueIndex]
  const stepNumber = caption ? previousSteps + cueIndex + 1 : null
  const steps = cues.flatMap((list, index) => list.map((cue, cueNo) => ({ index, cue, cueNo })))

  return (
    <div
      data-testid="tutorial-player"
      className="flex w-full flex-col items-center gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] lg:items-start lg:gap-x-12 lg:gap-y-5"
    >
      {/* Escritorio: título y descripción en la columna de texto. */}
      <div aria-hidden="true" className="hidden lg:col-start-1 lg:row-start-1 lg:block">
        <p className="font-display text-4xl font-bold leading-tight text-text-premium">{tutorial.title}</p>
        <p className="mt-2 text-lg leading-relaxed text-[#d9d3bf]">{tutorial.description}</p>
      </div>

      {segments.length > 1 && (
        <div role="group" aria-label="Partes del tutorial" className="flex flex-wrap justify-center gap-2 lg:col-start-1 lg:row-start-2 lg:justify-start">
          {segments.map((item, index) => (
            <button
              key={item.src}
              type="button"
              onClick={() => showSegment(index)}
              aria-pressed={index === segmentIndex}
              className={`min-h-11 rounded-full border px-4 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
                index === segmentIndex
                  ? 'border-brand-gold bg-brand-gold text-[#0a0a0a]'
                  : 'border-[#8b6b2e]/70 text-text-premium hover:border-brand-gold'
              }`}
            >
              {`Parte ${index + 1} · ${FRAME[item.orientation].label}`}
            </button>
          ))}
        </div>
      )}

      <div
        data-testid="tutorial-phone"
        data-orientation={segment.orientation}
        className="relative inline-flex shrink-0 rounded-[2.25rem] border border-[#8b6b2e] bg-[#120806] p-2.5 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(240,170,105,0.28)] lg:col-start-2 lg:row-span-5 lg:row-start-1 lg:self-center"
      >
        <div data-testid="tutorial-screen" className={`relative block overflow-hidden bg-[#0a0a0a] ${frame.screen}`}>
          <video
            key={segment.src}
            ref={videoRef}
            controls
            muted
            playsInline
            preload="metadata"
            tabIndex={0}
            poster={segmentIndex === 0 ? poster : undefined}
            aria-label={`Video: ${tutorial.title}`}
            aria-describedby="tutorial-caption"
            onLoadedMetadata={applyPendingSeek}
            onTimeUpdate={syncCaption}
            onSeeked={syncCaption}
            onEnded={handleEnded}
            className="absolute inset-0 block h-full w-full max-w-none bg-[#0a0a0a] object-cover"
          >
            <source src={segment.src} type="video/mp4" />
            {/* Sin `default`: el texto va fuera del teléfono; la pista queda para pantalla completa. */}
            <track kind="captions" src={segment.captions} srcLang="es" label="Español" />
          </video>
        </div>
      </div>

      <div
        id="tutorial-caption"
        role="status"
        aria-live="polite"
        className="w-full max-w-xl px-2 text-center lg:col-start-1 lg:row-start-3 lg:max-w-none lg:rounded-xl lg:border lg:border-[#8b6b2e]/45 lg:bg-[#120806] lg:px-5 lg:py-4 lg:text-left"
      >
        <p className="text-sm font-semibold text-brand-gold-light">
          {stepNumber ? `Paso ${stepNumber} de ${tutorial.stepCount}` : `${tutorial.stepCount} pasos`}
        </p>
        <p
          data-testid="tutorial-caption-text"
          className="mt-1 line-clamp-2 min-h-14 font-display text-xl font-bold leading-7 text-text-premium lg:text-2xl lg:leading-8 lg:min-h-16"
        >
          {caption?.text ?? ''}
        </p>
      </div>

      {/* Escritorio: lista de pasos sincronizada; tocar un paso salta a ese momento. */}
      <ol aria-label="Pasos del tutorial" className="hidden max-h-[40dvh] space-y-1 overflow-y-auto pr-1 lg:col-start-1 lg:row-start-4 lg:block">
        {steps.map(({ index, cue, cueNo }, n) => {
          const active = index === segmentIndex && cueNo === cueIndex
          return (
            <li key={`${index}-${cueNo}`}>
              <button
                type="button"
                onClick={() => jumpTo(index, cue, cueNo)}
                aria-current={active ? 'step' : undefined}
                className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
                  active ? 'bg-[#0a2c20] text-text-premium' : 'text-[#bdb7a6] hover:bg-[#120806] hover:text-text-premium'
                }`}
              >
                <span className={`mt-0.5 font-mono text-sm tabular-nums ${active ? 'text-brand-gold-light' : 'text-[#8b6b2e]'}`}>{n + 1}</span>
                <span>{cue.text}</span>
              </button>
            </li>
          )
        })}
      </ol>

      <button
        type="button"
        onClick={onClose}
        className="inline-flex min-h-12 items-center gap-2 rounded-lg border border-[#8b6b2e]/70 px-6 text-base font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light lg:col-start-1 lg:row-start-5 lg:justify-self-start"
      >
        <X className="h-5 w-5" aria-hidden="true" />
        Volver a tutoriales
      </button>
    </div>
  )
}
