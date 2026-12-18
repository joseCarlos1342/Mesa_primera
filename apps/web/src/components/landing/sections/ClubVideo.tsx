'use client'

import { useState } from 'react'
import { Play } from 'lucide-react'
import Link from 'next/link'

const vertical = '(max-width: 767px)'
const folder = '/noprecache/beta1'

export function ClubVideo() {
  const [format, setFormat] = useState<'9x16' | '16x9'>()
  const [failed, setFailed] = useState(false)
  return (
    <section id="video" aria-labelledby="club-video" className="scroll-mt-20 bg-surface-wood px-5 py-12 sm:px-8 lg:py-20">
      <div className="mx-auto grid max-w-7xl items-center gap-7 md:grid-cols-[2fr_3fr] lg:gap-16">
        <div>
          <p className="font-mono text-sm uppercase tracking-widest text-brand-gold-light">Beta 1 · 2 minutos</p>
          <h2 id="club-video" className="mt-3 text-balance font-display text-4xl font-bold leading-tight text-text-premium lg:text-5xl">
            ¿Se apunta a una <span className="italic text-brand-gold-light">de Primera?</span>
          </h2>
          <p className="mt-4 max-w-[38ch] text-lg text-text-body-warm">
            Toño y el club le muestran cómo entrar a la mesa, jugar con fichas de prueba y contarnos si algo falla.
          </p>
          <Link href="/register/player" className="mt-5 inline-flex min-h-12 items-center rounded-lg bg-brand-gold px-5 font-bold text-[#0a0a0a] hover:bg-brand-gold-light">Quiero jugar</Link>
        </div>
        <div className="mx-auto w-full max-w-[min(100%,40svh)] overflow-hidden rounded-2xl border border-border-brass bg-black shadow-2xl md:max-w-none">
          {format && !failed ? (
            <video controls playsInline autoPlay preload="none" src={folder + '/' + format + '.mp4'}
              aria-label="Presentación de la Beta 1" onError={() => setFailed(true)}
              className={'block w-full bg-black ' + (format === '9x16' ? 'aspect-[9/16]' : 'aspect-video')} poster={folder + '/' + format + '.jpg'}>
              <track kind="captions" srcLang="es" label="Español" src={folder + '/' + format + '.es.vtt'} />
            </video>
          ) : (
            <button type="button" aria-label="Reproducir presentación de la Beta 1"
              onClick={() => { setFailed(false); setFormat(window.matchMedia(vertical).matches ? '9x16' : '16x9') }}
              className="group relative grid aspect-[9/16] w-full place-items-center focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-brand-gold md:aspect-video">
              <picture>
                <source media={vertical} srcSet={folder + '/9x16.jpg'} />
                <img loading="lazy" src={folder + '/16x9.jpg'} alt="" className="absolute inset-0 h-full w-full object-cover" />
              </picture>
              <span className="absolute top-[30%] flex md:left-[38%] md:top-[22%] md:-translate-x-1/2 min-h-12 items-center gap-2 rounded-full bg-brand-gold px-5 font-bold text-[#0a0a0a] shadow-lg group-hover:bg-brand-gold-light">
                <Play size={19} fill="currentColor" aria-hidden />{failed ? 'Reintentar' : 'Ver video'}
              </span>
            </button>
          )}
          {failed && <p role="alert" className="p-3 text-center text-text-premium">No se pudo reproducir el video.</p>}
        </div>
      </div>
    </section>
  )
}
