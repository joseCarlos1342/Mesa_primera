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

const FRAME: Record<SegmentOrientation, { outer: string; screen: string; label: string }> = {
  // La pantalla interior tiene la proporción exacta de la grabación (390×844 o 844×390),
  // así el video la llena sin franjas y nunca se sale del marco.
  portrait: { outer: 'max-w-full rounded-[2.25rem]', screen: 'aspect-[390/844] h-[min(60dvh,540px)] max-w-full rounded-[1.75rem]', label: 'Celular vertical' },
  landscape: { outer: 'w-full max-w-3xl rounded-[1.75rem]', screen: 'aspect-[844/390] w-full rounded-[1.25rem]', label: 'Mesa horizontal' },
}

/**
 * Reproduce el tutorial dentro de un marco de celular con su proporción real.
 * Los subtítulos no van en la imagen ni encima del video: se leen del VTT y se
 * muestran debajo del teléfono, en un bloque fijo de dos líneas.
 */
export function TutorialVideoPlayer({ tutorial, onClose }: TutorialVideoPlayerProps) {
  const { segments, poster } = tutorial.video
  const videoRef = useRef<HTMLVideoElement>(null)
  const autoplayRef = useRef(true)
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
    setCueIndex(0)
    if (!autoplayRef.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const playing = element.play?.()
    if (playing && typeof playing.catch === 'function') playing.catch(() => undefined)
  }, [segmentIndex])

  const syncCaption = useCallback(() => {
    const element = videoRef.current
    if (element) setCueIndex(cueAt(cues[segmentIndex] ?? [], element.currentTime))
  }, [cues, segmentIndex])

  const handleEnded = useCallback(() => {
    if (segmentIndex < segments.length - 1) {
      autoplayRef.current = true
      setSegmentIndex(segmentIndex + 1)
    }
  }, [segmentIndex, segments.length])

  const showSegment = (index: number) => {
    autoplayRef.current = true
    setSegmentIndex(index)
  }

  const previousSteps = cues.slice(0, segmentIndex).reduce((sum, list) => sum + list.length, 0)
  const segmentCues = cues[segmentIndex] ?? []
  const caption = segmentCues[cueIndex]
  const stepNumber = caption ? previousSteps + cueIndex + 1 : null

  return (
    <div className="flex w-full flex-col items-center gap-4">
      {segments.length > 1 && (
        <div role="group" aria-label="Partes del tutorial" className="flex flex-wrap justify-center gap-2">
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
        className={`relative shrink-0 border border-[#8b6b2e] bg-[#120806] p-2.5 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(240,170,105,0.28)] ${frame.outer}`}
      >
        <div data-testid="tutorial-screen" className={`relative overflow-hidden bg-[#0a0a0a] ${frame.screen}`}>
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
            onTimeUpdate={syncCaption}
            onSeeked={syncCaption}
            onEnded={handleEnded}
            className="absolute inset-0 h-full w-full object-contain"
          >
            <source src={segment.src} type="video/mp4" />
            {/* Sin `default`: el texto va debajo del teléfono; la pista queda para pantalla completa. */}
            <track kind="captions" src={segment.captions} srcLang="es" label="Español" />
          </video>
        </div>
      </div>

      <div id="tutorial-caption" role="status" aria-live="polite" className="w-full max-w-xl px-2 text-center">
        <p className="text-sm font-semibold text-brand-gold-light">
          {stepNumber ? `Paso ${stepNumber} de ${tutorial.stepCount}` : `${tutorial.stepCount} pasos`}
        </p>
        <p
          data-testid="tutorial-caption-text"
          className="mt-1 line-clamp-2 min-h-14 font-display text-xl font-bold leading-7 text-text-premium"
        >
          {caption?.text ?? ''}
        </p>
      </div>

      <button
        type="button"
        onClick={onClose}
        className="inline-flex min-h-12 items-center gap-2 rounded-lg border border-[#8b6b2e]/70 px-6 text-base font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
      >
        <X className="h-5 w-5" aria-hidden="true" />
        Volver a tutoriales
      </button>
    </div>
  )
}
