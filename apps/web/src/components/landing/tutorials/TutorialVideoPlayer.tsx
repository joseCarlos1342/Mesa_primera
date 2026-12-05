'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { SegmentOrientation, TutorialDefinition } from '../tutorialCatalog'
import styles from '../landing.module.css'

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
    screen: 'aspect-[390/844] rounded-[1.5rem]',
    label: 'Celular vertical',
  },
  landscape: {
    screen: 'aspect-[844/390] rounded-[1.25rem]',
    label: 'Mesa horizontal',
  },
}

/**
 * Tutorial en video dentro de un marco de celular.
 * Un único video para ambos layouts. En escritorio, la barra permite saltar de paso.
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
  const [currentTime, setCurrentTime] = useState(0)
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
    if (element) {
      setCurrentTime(element.currentTime)
      setCueIndex(cueAt(cues[segmentIndex] ?? [], element.currentTime))
    }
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
  const platform = stepNumber && tutorial.platforms?.find(({ throughStep }) => stepNumber <= throughStep)?.label
  const steps = cues.flatMap((list, index) => list.map((cue, cueNo) => ({ index, cue, cueNo })))

  return (
    <>
      <div data-testid="tutorial-player" className={styles.tutorialPanel}>
        <div className="hidden md:col-start-1 md:row-start-1 md:block">
          <p className="text-sm font-bold tracking-wide text-brand-gold">Primera Riverada los 4 Ases · Tutorial</p>
          <p aria-hidden="true" className="mt-1 font-display text-4xl font-bold leading-tight text-text-premium">{tutorial.title}</p>
        </div>

        {segments.length > 1 && (
          <div role="group" aria-label="Partes del tutorial" className="order-last flex flex-wrap justify-center gap-2 md:col-start-1 md:row-start-2 md:justify-start">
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
          className={`${styles.tutorialPhone} rounded-[2rem] border border-brand-gold-dark bg-[#120806] p-2 shadow-xl md:col-start-2 md:row-span-4 md:row-start-1 md:place-self-center`}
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
          className="w-full max-w-xl px-2 text-center md:col-start-1 md:row-start-3 md:self-center md:px-0 md:text-left"
        >
          <p className="text-sm font-semibold text-brand-gold-light">
            {stepNumber ? `Paso ${stepNumber} de ${tutorial.stepCount}${platform ? ` · ${platform}` : ''}` : `${tutorial.stepCount} pasos`}
          </p>
          <p
            data-testid="tutorial-caption-text"
            className="mt-1 min-h-14 font-display text-xl font-bold leading-7 text-text-premium md:text-3xl md:leading-tight"
          >
            {caption?.text ?? ''}
          </p>
        </div>

        <ol aria-label="Pasos del tutorial" className="hidden md:col-start-1 md:row-start-4 md:flex">
          {steps.map(({ index, cue, cueNo }, n) => {
            const active = index === segmentIndex && cueNo === cueIndex
            const fraction = active
              ? Math.min(1, Math.max(0, (currentTime - cue.start) / (cue.end - cue.start)))
              : Number(n + 1 < (stepNumber ?? 0))
            return (
              <li key={`${index}-${cueNo}`} className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => jumpTo(index, cue, cueNo)}
                  aria-current={active ? 'step' : undefined}
                  aria-label={`Paso ${n + 1}: ${cue.text}`}
                  title={cue.text}
                  className="group flex min-h-11 w-full items-center rounded px-px focus-visible:outline-2 focus-visible:outline-brand-gold-light"
                >
                  <span aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-text-premium/25 group-hover:bg-text-premium/50">
                    <span
                      className="block size-full origin-left bg-brand-gold motion-safe:transition-transform motion-safe:duration-200"
                      style={{ transform: `scaleX(${fraction})` }}
                    />
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </div>

      <button
        type="button"
        onClick={onClose}
        className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-lg border border-brand-gold-dark bg-black px-6 text-base font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
      >
        <X className="h-5 w-5" aria-hidden="true" />
        Volver a tutoriales
      </button>
    </>
  )
}
