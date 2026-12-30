'use client'

import { useCallback, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react'
import {
  formatTutorialDuration,
  getTutorialDefinition,
  TUTORIAL_CATALOG,
  type TutorialKey,
} from '../tutorialCatalog'
import { TutorialVideoPlayer } from '../tutorials/TutorialVideoPlayer'
import styles from '../landing.module.css'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), summary, video[controls], [tabindex]:not([tabindex="-1"])'

const ORIENTATION_LABEL = {
  portrait: 'Celular vertical',
  landscape: 'Mesa horizontal',
  mixed: 'Vertical y mesa horizontal',
} as const

export function TutorialDialog({ tutorial, onSelect, onClose }: { tutorial: TutorialKey; onSelect: (key: TutorialKey) => void; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const definition = getTutorialDefinition(tutorial)

  const next = TUTORIAL_CATALOG[TUTORIAL_CATALOG.findIndex(item => item.key === tutorial) + 1]

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) onClose()
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', handleKeyDown)
    dialogRef.current?.focus({ preventScroll: true })

    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose])

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tutorial-dialog-title"
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex flex-col items-center overflow-y-auto overscroll-contain bg-black px-3 pb-3 pt-[env(safe-area-inset-top)]"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE))
        if (focusable.length === 0) {
          event.preventDefault()
          return
        }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="relative my-auto flex w-full max-w-5xl shrink-0 flex-col items-center">
        <div className="sticky top-0 z-10 flex w-full items-center justify-between gap-3 bg-black py-2">
          <h2 id="tutorial-dialog-title" className="font-display text-xl font-bold leading-tight text-text-premium md:text-3xl">
            {definition.title}
          </h2>
          <button type="button" aria-label="Cerrar guía" onClick={onClose}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 px-1 font-semibold text-brand-gold-light hover:text-text-premium">
            <X className="size-5" aria-hidden="true" /> Cerrar
          </button>
        </div>
        <TutorialVideoPlayer tutorial={definition} onClose={onClose}
          next={next && { title: next.title, open: () => onSelect(next.key) }} />
      </div>
    </div>
  )
}

interface TutorialsSectionProps {
  onOpen: (key: TutorialKey, button: HTMLButtonElement) => void
}

export function TutorialsSection({ onOpen }: TutorialsSectionProps) {
  const railRef = useRef<HTMLUListElement>(null)

  const scrollRail = useCallback((direction: 1 | -1) => {
    const rail = railRef.current
    if (!rail) return
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    rail.scrollBy({ left: direction * rail.clientWidth * 0.8, behavior: reduceMotion ? 'instant' : 'smooth' })
  }, [])

  return (
    <section id="tutoriales" tabIndex={-1} aria-labelledby="tutoriales-title" className="bg-text-on-primary pb-14 pt-20 md:py-24">
      <div className="mx-auto max-w-[90rem] px-5 sm:px-8 lg:px-14">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <h2
              id="tutoriales-title"
              className="font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl"
            >
              Tutoriales
            </h2>
            <p className="mt-3 max-w-[44ch] text-base text-text-body-warm md:text-lg">
              Escucha las guías con subtítulos en español o sigue los pasos por escrito.
            </p>
          </div>
          <div className="hidden gap-3 md:flex">
            <button
              type="button"
              onClick={() => scrollRail(-1)}
              aria-label="Tutoriales anteriores"
              className="flex h-12 w-12 items-center justify-center rounded-full border border-[#8b6b2e]/70 text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => scrollRail(1)}
              aria-label="Tutoriales siguientes"
              className="flex h-12 w-12 items-center justify-center rounded-full border border-[#8b6b2e]/70 text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <ul
        ref={railRef}
        className={`${styles.rail} mt-5 flex list-none flex-col px-5 sm:px-8 md:mt-10 md:scroll-px-8 md:flex-row md:gap-5 md:overflow-x-auto md:pb-6 lg:scroll-px-14 lg:px-14`}
        aria-label="Tutoriales disponibles"
      >
        {TUTORIAL_CATALOG.map((tutorial) => {
          return (
            <li key={tutorial.key} className="w-full border-t border-border-brass/60 max-md:last:border-b md:w-[19rem] md:shrink-0 md:border-0">
              <button
                type="button"
                id={tutorial.key === 'install' ? 'instalar-app' : undefined}
                onClick={event => onOpen(tutorial.key, event.currentTarget)}
                aria-label={`Abrir tutorial: ${tutorial.title}`}
                data-testid="tutorial-card"
                className="group flex h-full min-h-14 w-full items-center gap-3 py-3 text-left transition-colors md:flex-col md:items-stretch md:gap-0 md:rounded-2xl md:border md:border-border-brass/50 md:bg-surface-wood md:p-4 md:hover:border-brand-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
              >
                <span className="relative hidden aspect-video w-full overflow-hidden rounded-xl bg-[#0a2c20] md:block">
                  <img
                    src={tutorial.video.poster}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    width={640}
                    height={360}
                    className="h-full w-full object-contain motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]"
                  />
                  <span className="absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-full bg-brand-gold text-[#0a0a0a] shadow-[0_6px_16px_-4px_rgba(0,0,0,0.7)] motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105" aria-hidden="true">
                    <Play className="ml-0.5 h-5 w-5" fill="currentColor" />
                  </span>
                  <span className="absolute left-2 bottom-2 rounded-full bg-black/75 px-2.5 py-1 font-mono text-xs tabular-nums text-text-premium">
                    {formatTutorialDuration(tutorial.video.duration)} · {tutorial.steps.length} pasos
                  </span>
                </span>
                <span className={`min-w-0 flex-1 text-lg font-semibold leading-tight group-hover:text-brand-gold-light md:mt-4 md:flex-none md:text-xl md:font-bold ${
                  tutorial.key === 'register' ? 'text-brand-gold-light md:text-text-premium' : 'text-text-premium'
                }`}>
                  {tutorial.title}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums text-text-body-warm md:hidden">
                  {formatTutorialDuration(tutorial.video.duration)}
                  <Play className="size-5 text-brand-gold" aria-hidden="true" />
                </span>
                <span className="mt-1 hidden text-base leading-relaxed text-text-muted-warm md:block">{tutorial.description}</span>
                <span className="mt-auto hidden pt-2 text-sm text-text-body-warm md:block">{ORIENTATION_LABEL[tutorial.orientation]}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
