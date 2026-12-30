'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Maximize, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import { formatTutorialDuration, type TutorialDefinition } from '../tutorialCatalog'
import styles from '../landing.module.css'

interface TutorialVideoPlayerProps {
  readonly tutorial: TutorialDefinition
  readonly onClose: () => void
  readonly next?: { title: string; open: () => void }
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

const control = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-xl border border-brand-gold-dark px-2 font-semibold text-text-premium hover:border-brand-gold disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-brand-gold-light'
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-gold px-3 font-bold text-text-on-primary hover:bg-brand-gold-light'
const rates = [1, 0.75, 1.25]

export function TutorialVideoPlayer({ tutorial, onClose, next }: TutorialVideoPlayerProps) {
  const { steps, video: { segments } } = tutorial
  const videoRef = useRef<HTMLVideoElement & { webkitEnterFullscreen?: () => void }>(null)
  const playRef = useRef<HTMLButtonElement>(null)
  const pending = useRef<{ time: number; resume: boolean } | null>(null)
  const [segmentIndex, setSegmentIndex] = useState(0)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [ended, setEnded] = useState(false)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [failed, setFailed] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [captions, setCaptions] = useState<{ url: string; cues: CaptionCue[] }>()
  const segment = segments[segmentIndex]
  const vertical = segment.orientation === 'portrait'
  const step = steps.reduce((current, item, i) =>
    item.segment === segmentIndex && item.start <= time ? i : current, 0)
  const caption = captions?.url === segment.captions
    ? captions.cues.find(cue => time >= cue.start && time < cue.end)?.text
    : undefined

  useEffect(() => {
    let active = true
    fetch(segment.captions)
      .then(response => response.ok ? response.text() : '')
      .then(parseVtt)
      .then(cues => {
        if (active && cues.length) setCaptions({ url: segment.captions, cues })
      })
      .catch(() => { /* Se mantiene la instrucción escrita del paso. */ })
    return () => { active = false }
  }, [segment.captions])

  // El video sigue montado incluso en caso de error. Los controles de reproducción
  // leen su referencia de forma síncrona al recibir el evento.
  // En pantalla completa el navegador controla la reproducción y los subtítulos.
  async function expand() {
    const video = videoRef.current!
    const restore = () => {
      if (document.fullscreenElement === video) return
      video.controls = false
      if (video.textTracks[0]) video.textTracks[0].mode = 'disabled'
      video.removeEventListener('fullscreenchange', restore)
      video.removeEventListener('webkitendfullscreen', restore)
    }
    video.controls = true
    if (video.textTracks[0]) video.textTracks[0].mode = 'showing'
    video.addEventListener('fullscreenchange', restore)
    video.addEventListener('webkitendfullscreen', restore)
    try {
      if (document.fullscreenEnabled) await video.requestFullscreen()
      else video.webkitEnterFullscreen?.()
    } catch {
      restore()
      setCanExpand(false)
    }
  }

  function play(video: HTMLVideoElement) {
    setBlocked(false)
    video.play()?.catch(error => {
      if (videoRef.current === video && error?.name !== 'AbortError') setBlocked(true)
    })
  }

  function jump(index: number, resume = playing) {
    const target = steps[index]
    const video = videoRef.current
    if (!video || !target) return
    setEnded(false)
    setBlocked(false)
    setTime(target.start)
    if (target.segment === segmentIndex) {
      if (pending.current) pending.current = { time: target.start, resume }
      video.currentTime = target.start
      if (resume && video.paused) play(video)
    } else {
      pending.current = { time: target.start, resume }
      setPlaying(false)
      setFailed(false)
      setSegmentIndex(target.segment)
    }
  }

  function togglePlay() {
    const video = videoRef.current!
    if (pending.current) pending.current.resume = video.paused
    if (ended) jump(0, true)
    else if (video.paused) play(video)
    else video.pause()
  }

  function changeSpeed() {
    const speed = rates[(rates.indexOf(rate) + 1) % rates.length]
    if (videoRef.current) videoRef.current.playbackRate = speed
    setRate(speed)
  }

  return (
    <>
      <div data-testid="tutorial-player" className={styles.tutorialPanel}>
        <div data-testid="tutorial-phone" data-orientation={segment.orientation}
          hidden={failed} className={`${styles.tutorialPhone} rounded-[1.5rem] border border-brand-gold-dark bg-surface-wood p-1.5 shadow-xl`}>
          <div data-testid="tutorial-screen"
            className={`relative overflow-hidden rounded-[1.125rem] bg-black ${vertical ? 'aspect-[412/716]' : 'aspect-[884/420]'}`}>
            <video
              key={segment.src}
              ref={videoRef}
              muted={muted}
              playsInline
              preload="metadata"
              poster={segment.src.replace('.mp4', '.jpg')}
              aria-label={`Video: ${tutorial.title}`}
              aria-describedby="tutorial-caption"
              onLoadedMetadata={({ currentTarget: video }) => {
                setCanExpand(Boolean(document.fullscreenEnabled || videoRef.current?.webkitEnterFullscreen))
                video.playbackRate = rate
                const target = pending.current
                if (!target) return
                pending.current = null
                video.currentTime = target.time
                if (target.resume) play(video)
              }}
              onPlaying={() => { setPlaying(true); setEnded(false); setBlocked(false) }}
              onPause={() => setPlaying(false)}
              onVolumeChange={event => setMuted(event.currentTarget.muted)}
              onRateChange={event => setRate(event.currentTarget.playbackRate)}
              onTimeUpdate={event => setTime(event.currentTarget.currentTime)}
              onSeeked={event => {
                setTime(event.currentTarget.currentTime)
                if (!event.currentTarget.ended) setEnded(false)
              }}
              onError={() => setFailed(true)}
              onEnded={() => {
                const first = steps.findIndex(item => item.segment === segmentIndex + 1)
                if (first >= 0) jump(first, !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
                else { setPlaying(false); setEnded(true) }
              }}
              className="absolute inset-0 block h-full w-full object-contain"
            >
              <source src={segment.src} type="video/mp4" onError={() => setFailed(true)} />
              <track kind="captions" src={segment.captions} srcLang="es" label="Español" />
            </video>
            <button type="button" tabIndex={-1} aria-label={playing ? 'Pausar video' : 'Reproducir video'}
              onClick={togglePlay} className="absolute inset-0" />
          </div>
        </div>
        <div className="flex w-full min-w-0 max-w-xl flex-col gap-2 md:gap-4">
          <div id="tutorial-caption" role="status" aria-live="polite" className="text-center md:text-left">
            <p className="font-semibold text-brand-gold-light">
              Instrucción {step + 1} de {steps.length}
              {segments.length > 1 && (vertical ? ' · Celular vertical' : ' · Mesa horizontal')}
            </p>
            <p data-testid="tutorial-caption-text" className="mt-1 min-h-12 min-[360px]:min-h-[4.5rem] text-lg font-semibold leading-6 text-text-premium md:min-h-28 md:text-2xl md:leading-8">
              {caption ?? steps[step].text}
            </p>
          </div>
          {failed ? (
            <p role="alert" className="text-text-premium">No se pudo cargar el video. Puedes seguir los pasos escritos.</p>
          ) : (
            <>
              {blocked && <p role="alert" className="text-text-premium">Toca reproducir para continuar.</p>}
              <div className="flex items-center gap-2 font-mono text-sm tabular-nums text-text-premium">
                {formatTutorialDuration(time)}
                <input type="range" min={0} max={segment.duration} step={0.01}
                  aria-label="Posición en el video" aria-valuetext={formatTutorialDuration(time)}
                  value={time} className="h-11 min-w-0 flex-1 cursor-pointer accent-brand-gold"
                  onChange={event => {
                    const target = event.currentTarget.valueAsNumber
                    if (pending.current) pending.current.time = target
                    if (videoRef.current) videoRef.current.currentTime = target
                    setTime(target)
                    setEnded(false)
                  }} />
                {formatTutorialDuration(segment.duration)}
                {canExpand && (
                  <button type="button" className="grid size-11 place-items-center text-brand-gold-light"
                    aria-label="Pantalla completa" onClick={expand}>
                    <Maximize size={20} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button type="button" ref={playRef} className={`${primary} flex-1 text-sm max-[360px]:gap-1 max-[360px]:px-1 sm:text-base`} onClick={togglePlay}>
                  {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
                  {playing ? 'Pausar' : ended ? 'Ver de nuevo' : muted ? 'Reproducir' : 'Reproducir con voz'}
                </button>
                <button type="button" className={`${control} min-w-11`} aria-label={muted ? 'Activar voz' : 'Silenciar voz'}
                  onClick={() => {
                    if (videoRef.current) videoRef.current.muted = !muted
                    setMuted(!muted)
                  }}>
                  {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                </button>
                <button type="button" className={`${control} min-w-11 tabular-nums min-[360px]:min-w-16`} onClick={changeSpeed}
                  aria-label={`Cambiar velocidad, actual ${rate}×`}>{String(rate).replace('.', ',')}×</button>
              </div>
              <div role="group" aria-label="Navegar por pasos" className="grid grid-cols-3 gap-1 text-sm sm:text-base">
                <button type="button" className={control} disabled={step === 0} onClick={() => jump(step - 1)}>
                  <ChevronLeft size={17} aria-hidden="true" />Anterior
                </button>
                <button type="button" className={control} aria-label="Repetir paso" onClick={() => jump(step, true)}>
                  <RotateCcw size={16} aria-hidden="true" />Repetir
                </button>
                <button type="button" className={control} disabled={step === steps.length - 1} onClick={() => jump(step + 1)}>
                  Siguiente<ChevronRight size={17} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
          {(segments.length > 1 || tutorial.key === 'install') && (
            <div role="group" aria-label="Partes del tutorial" className="flex gap-2">
              {segments.length > 1 ? segments.map((part, i) => (
                <button key={part.src} type="button" aria-pressed={i === segmentIndex}
                  className={`${control} flex-1 text-sm aria-pressed:border-brand-gold aria-pressed:text-brand-gold-light`}
                  onClick={() => jump(steps.findIndex(item => item.segment === i))}>
                  Parte {i + 1} · {part.orientation === 'portrait' ? 'Inicio' : 'Mesa'}
                </button>
              )) : ['Android', 'iPhone'].map(platform => (
                <button type="button" key={platform} className={`${control} flex-1`}
                  onClick={() => jump(steps.findIndex(item => item.text.startsWith(platform)))}>
                  {platform}
                </button>
              ))}
            </div>
          )}
          {ended && next && <button type="button" className={primary} onClick={next.open}>Otra guía · {next.title}</button>}
        </div>
      </div>
      <details className="mt-2 w-full rounded-xl border border-brand-gold-dark bg-surface-wood text-text-premium"
        open={failed || undefined} onToggle={event => {
          if (event.currentTarget.open && playing) videoRef.current?.pause()
        }}>
        <summary className="min-h-12 cursor-pointer px-4 py-3 font-semibold text-brand-gold-light">Leer los {steps.length} pasos</summary>
        <ol aria-label="Pasos del tutorial" className="list-decimal px-8 pb-3 text-lg marker:text-brand-gold-light">
          {steps.map((item, i) => (
            <li key={i} className="ml-3 border-t border-brand-gold-dark/35">
              <button type="button" disabled={failed && item.segment === segmentIndex} className="min-h-12 w-full py-2 text-left aria-current:text-brand-gold-light"
                aria-current={i === step ? 'step' : undefined}
                onClick={event => {
                  jump(i)
                  event.currentTarget.closest('details')?.removeAttribute('open')
                  playRef.current?.focus()
                  videoRef.current?.scrollIntoView({ block: 'center' })
                }}>{item.text}</button>
            </li>
          ))}
        </ol>
      </details>
      <button type="button" onClick={onClose} className={`${control} mt-3 px-6`}>Volver a tutoriales</button>
    </>
  )
}
