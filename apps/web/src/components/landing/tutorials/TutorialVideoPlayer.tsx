'use client'

import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import type { TutorialDefinition } from '../tutorialCatalog'

interface TutorialVideoPlayerProps {
  readonly tutorial: TutorialDefinition
  readonly onClose: () => void
}

/** Video del tutorial con subtítulos en español activados por defecto (sin voz). */
export function TutorialVideoPlayer({ tutorial, onClose }: TutorialVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const { video } = tutorial

  useEffect(() => {
    const element = videoRef.current
    if (!element) return
    // Algunos navegadores ignoran `default` en <track>; se fuerza la pista en español.
    const track = element.textTracks?.[0]
    if (track) track.mode = 'showing'
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const playing = element.play?.()
    if (playing && typeof playing.catch === 'function') playing.catch(() => undefined)
  }, [])

  return (
    <div className="flex w-full flex-col items-center gap-4">
      <figure className="w-full overflow-hidden rounded-2xl border border-[#8b6b2e]/60 bg-[#0a0a0a] shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)]">
        <video
          ref={videoRef}
          controls
          muted
          playsInline
          preload="metadata"
          tabIndex={0}
          poster={video.poster}
          aria-label={`Video: ${tutorial.title}`}
          className="block aspect-video w-full bg-[#0a0a0a]"
        >
          <source src={video.src} type="video/mp4" />
          <track kind="captions" src={video.captions} srcLang="es" label="Español" default />
        </video>
        <figcaption className="border-t border-[#8b6b2e]/35 px-4 py-3 text-center text-base text-[#d9d3bf]">
          Grabado en la app real. {tutorial.stepCount} pasos, con subtítulos en español.
        </figcaption>
      </figure>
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
