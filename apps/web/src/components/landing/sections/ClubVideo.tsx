'use client'

import { useState } from 'react'
import { ArrowUpRight, CirclePlay, Play } from 'lucide-react'
import Link from 'next/link'

const vertical = '(max-width: 767px)'
const folder = '/noprecache/beta1'
const youtubeId = 'NlN2dRrcLks'
const films = [
  { id: 'tutorial', title: 'Cómo jugar', description: 'Cree su cuenta, reclame las fichas de prueba e invite a sus amigos a la mesa.' },
  { id: 'club', title: 'Conozca el club', description: 'Toño le presenta el club y le muestra cómo avisarnos si algo falla.' },
] as const

export function ClubVideo() {
  const [selected, select] = useState<(typeof films)[number]['id']>('tutorial')
  return (
    <section id="video" aria-labelledby="club-video" className="scroll-mt-20 bg-surface-wood px-5 py-12 sm:px-8 lg:py-20">
      <div className="mx-auto grid max-w-7xl items-center gap-7 md:grid-cols-[2fr_3fr] lg:gap-16">
        <div>
          <p className="font-mono text-sm uppercase tracking-widest text-brand-gold-light">Beta 1 · Videos</p>
          <h2 id="club-video" className="mt-3 text-balance font-display text-4xl font-bold leading-tight text-text-premium lg:text-5xl">
            ¿Se apunta a una <span className="italic text-brand-gold-light">de Primera?</span>
          </h2>
          <div role="group" aria-label="Elija un video" className="mt-5 divide-y divide-border-brass/60 border-y border-border-brass/60">
            {films.map(({ id, title, description }) => (
              <button key={id} type="button" aria-pressed={selected === id} aria-controls="club-player"
                onClick={() => select(id)}
                className="flex w-full items-start gap-3 py-4 text-left text-text-body-warm hover:text-brand-gold-light focus-visible:ring-2 focus-visible:ring-brand-gold-light aria-pressed:text-brand-gold-light">
                <CirclePlay aria-hidden className="mt-1 size-6 shrink-0" />
                <span>
                  <span className="block text-xl font-semibold">{title}</span>
                  {selected === id && <span className="mt-1 block text-base leading-relaxed text-text-body-warm">{description}</span>}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div id="club-player" className="min-w-0">
          {selected === 'tutorial' ? <Tutorial /> : <Presentation />}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-6 gap-y-1">
            <Link data-landing-register href="/register/player" className="inline-flex min-h-12 items-center rounded-lg bg-brand-gold px-5 font-bold text-text-on-primary hover:bg-brand-gold-light">Quiero jugar</Link>
            {selected === 'tutorial' && (
              <a href={'https://youtu.be/' + youtubeId} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-12 items-center gap-1 font-semibold text-brand-gold-light underline underline-offset-4">
                Ver en YouTube <ArrowUpRight size={18} aria-hidden />
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

function Tutorial() {
  const [playing, setPlaying] = useState(false)
  return (
    <div className="overflow-hidden rounded-2xl border border-border-brass bg-black">
      {playing ? (
        <iframe title="Cómo jugar la Beta 1" className="block aspect-video w-full"
          {...{ credentialless: true }}
          src={'https://www.youtube-nocookie.com/embed/' + youtubeId + '?autoplay=1&playsinline=1'}
          referrerPolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />
      ) : (
        <button type="button" aria-label="Reproducir tutorial de la Beta 1" onClick={() => setPlaying(true)}
          className="group relative block aspect-video w-full focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-gold-light">
          <img loading="lazy" src={folder + '/tutorial.jpg'} alt="" width="1920" height="1080" className="w-full" />
          <span className="absolute bottom-[6%] right-[4%] inline-flex min-h-12 items-center gap-2 rounded-full bg-brand-gold px-4 font-bold text-text-on-primary shadow-lg group-hover:bg-brand-gold-light">
            <Play size={19} fill="currentColor" aria-hidden />Ver tutorial
          </span>
        </button>
      )}
    </div>
  )
}

function Presentation() {
  const [format, setFormat] = useState<'9x16' | '16x9'>()
  const [failed, setFailed] = useState(false)
  return (
    <div className="mx-auto w-full max-w-[min(100%,40svh)] overflow-hidden rounded-2xl border border-border-brass bg-black shadow-2xl md:max-w-none">
      {format && !failed ? (
        <video controls playsInline autoPlay preload="none" src={folder + '/' + format + '.mp4'}
          aria-label="Presentación de la Beta 1" onError={() => setFailed(true)}
          className={'block w-full bg-black ' + (format === '9x16' ? 'aspect-[9/16]' : 'aspect-video')} poster={folder + '/' + format + '.jpg'}>
          <track kind="captions" srcLang="es" label="Español" src={folder + '/' + format + '.es.vtt'} />
        </video>
      ) : (
        <button type="button" aria-label="Reproducir presentación de la Beta 1"
          onClick={() => { setFailed(false); setFormat(window.matchMedia?.(vertical)?.matches ? '9x16' : '16x9') }}
          className="group relative grid aspect-[9/16] w-full place-items-center focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-gold md:aspect-video">
          <picture>
            <source media={vertical} srcSet={folder + '/9x16.jpg'} />
            <img loading="lazy" src={folder + '/16x9.jpg'} alt="" className="absolute inset-0 h-full w-full object-cover" />
          </picture>
          <span className="absolute top-[30%] flex md:left-[38%] md:top-[22%] md:-translate-x-1/2 min-h-12 items-center gap-2 rounded-full bg-brand-gold px-5 font-bold text-text-on-primary shadow-lg group-hover:bg-brand-gold-light">
            <Play size={19} fill="currentColor" aria-hidden />{failed ? 'Reintentar' : 'Ver video'}
          </span>
        </button>
      )}
      {failed && <p role="alert" className="p-3 text-center text-text-premium">No se pudo reproducir el video.</p>}
    </div>
  )
}
