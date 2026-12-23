'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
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

function TutorialDialog({ tutorial, onSelect, onClose }: { tutorial: TutorialKey; onSelect: (key: TutorialKey) => void; onClose: () => void }) {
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
    dialogRef.current?.focus()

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
      className="fixed inset-0 z-[60] flex flex-col items-center overflow-y-auto overscroll-contain bg-black px-3 py-3"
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
        <div className="mb-2 flex w-full items-center justify-between gap-3">
          <h2 id="tutorial-dialog-title" className="font-display text-2xl font-bold leading-tight text-text-premium md:text-4xl">
            {definition.title}
          </h2>
          <button type="button" aria-label="Cerrar guía" onClick={onClose}
            className="grid size-11 shrink-0 place-items-center rounded-full border border-brand-gold-dark text-brand-gold-light hover:bg-surface-wood">
            <X aria-hidden="true" />
          </button>
        </div>
        <TutorialVideoPlayer tutorial={definition} onClose={onClose}
          next={next && { title: next.title, open: () => onSelect(next.key) }} />
      </div>
    </div>
  )
}

export function TutorialsSection() {
  const railRef = useRef<HTMLUListElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const [active, setActive] = useState<TutorialKey | null>(null)

  const open = useCallback((key: TutorialKey) => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setActive(key)
  }, [])

  const close = useCallback(() => {
    setActive(null)
    queueMicrotask(() => returnFocusRef.current?.focus())
  }, [])

  const scrollRail = useCallback((direction: 1 | -1) => {
    const rail = railRef.current
    rail?.scrollBy({ left: direction * rail.clientWidth * 0.8, behavior: 'smooth' })
  }, [])

  return (
    <section id="tutoriales" aria-labelledby="tutoriales-title" className="bg-[#0a0a0a] py-24 md:py-32">
      <div className="mx-auto max-w-[90rem] px-5 sm:px-8 lg:px-14">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <h2
              id="tutoriales-title"
              className="font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl"
            >
              Cómo usar la <span className="italic text-brand-gold-light">plataforma</span>
            </h2>
            <p className="mt-4 max-w-[44ch] text-lg leading-relaxed text-[#d9d3bf]">
              Sigue a Juan y Lina paso a paso. Puedes escuchar las guías, leer los subtítulos o consultar las instrucciones escritas.
            </p>
          </div>
          <div className="flex gap-3">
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
        className={`${styles.rail} mt-12 flex list-none gap-5 overflow-x-auto px-5 pb-6 sm:px-8 lg:px-14 [scroll-padding-inline:1.25rem] sm:[scroll-padding-inline:2rem] lg:[scroll-padding-inline:3.5rem]`}
        aria-label="Tutoriales disponibles"
      >
        {TUTORIAL_CATALOG.map((tutorial) => {
          return (
            <li key={tutorial.key} className="w-[17rem] shrink-0 sm:w-[19rem]">
              <button
                type="button"
                id={tutorial.key === 'install' ? 'instalar-app' : undefined}
                onClick={() => open(tutorial.key)}
                aria-label={`Abrir tutorial: ${tutorial.title}`}
                data-testid="tutorial-card"
                className="group flex h-full w-full flex-col rounded-2xl border border-[#8b6b2e]/45 bg-[#120806] p-4 text-left transition-colors duration-300 hover:border-brand-gold/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
              >
                <span className="relative block aspect-video w-full overflow-hidden rounded-xl bg-[#0a2c20]">
                  <img
                    src={tutorial.video.poster}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    width={640}
                    height={360}
                    className="h-full w-full object-contain motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]"
                  />
                  <span className="absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-full bg-brand-gold text-[#0a0a0a] shadow-[0_6px_16px_-4px_rgba(0,0,0,0.7)] transition-transform duration-300 group-hover:scale-105" aria-hidden="true">
                    <Play className="ml-0.5 h-5 w-5" fill="currentColor" />
                  </span>
                  <span className="absolute left-2 bottom-2 rounded-full bg-black/75 px-2.5 py-1 font-mono text-xs tabular-nums text-text-premium">
                    {formatTutorialDuration(tutorial.video.duration)} · {tutorial.steps.length} pasos
                  </span>
                </span>
                <span className="mt-4 block text-xl font-bold text-text-premium">{tutorial.title}</span>
                <span className="mt-1 block text-base leading-relaxed text-[#bdb7a6]">{tutorial.description}</span>
                <span className="mt-auto block pt-2 text-sm text-primary-muted">{ORIENTATION_LABEL[tutorial.orientation]}</span>
              </button>
            </li>
          )
        })}
      </ul>

      {active && <TutorialDialog key={active} tutorial={active} onSelect={setActive} onClose={close} />}
    </section>
  )
}
