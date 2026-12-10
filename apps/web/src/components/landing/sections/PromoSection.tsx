const PROMO = {
  landscape: {
    src: '/promo/mesa-promo-16x9.mp4',
    poster: '/promo/mesa-promo-16x9-poster.jpg',
  },
  portrait: {
    src: '/promo/mesa-promo-9x16.mp4',
    poster: '/promo/mesa-promo-9x16-poster.jpg',
  },
  captions: '/promo/mesa-promo.es.vtt',
} as const

/**
 * Video promocional de la plataforma. En pantallas anchas se ve el corte 16:9;
 * en móvil, el 9:16 (con `preload="none"` para no gastar datos del visitante).
 */
export function PromoSection() {
  return (
    <section id="promo" aria-labelledby="promo-title" className="bg-[#0a0a0a] py-24 md:py-32">
      <div className="mx-auto max-w-[90rem] px-5 sm:px-8 lg:px-14">
        <div className="max-w-[46ch]">
          <h2
            id="promo-title"
            className="font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl"
          >
            Así se juega en <span className="italic text-brand-gold-light">Mesa Primera</span>
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-[#d9d3bf]">
            Un minuto para conocer la mesa: el pique, las apuestas y el showdown, en la app real.
          </p>
        </div>

        <div className="mt-12 overflow-hidden rounded-2xl border border-[#8b6b2e]/45 bg-[#120806]">
          <video
            data-testid="promo-video-landscape"
            className="hidden aspect-video w-full md:block"
            controls
            playsInline
            preload="metadata"
            poster={PROMO.landscape.poster}
            aria-label="Video promocional de Mesa Primera (horizontal)"
          >
            <source src={PROMO.landscape.src} type="video/mp4" />
            <track kind="captions" src={PROMO.captions} srcLang="es" label="Español" default />
            Tu navegador no puede reproducir este video.
          </video>

          <video
            data-testid="promo-video-portrait"
            className="mx-auto block aspect-[9/16] w-full max-w-sm md:hidden"
            controls
            playsInline
            preload="none"
            poster={PROMO.portrait.poster}
            aria-label="Video promocional de Mesa Primera (vertical)"
          >
            <source src={PROMO.portrait.src} type="video/mp4" />
            <track kind="captions" src={PROMO.captions} srcLang="es" label="Español" default />
            Tu navegador no puede reproducir este video.
          </video>
        </div>
      </div>
    </section>
  )
}
