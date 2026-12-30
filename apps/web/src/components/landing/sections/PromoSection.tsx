const PROMO = {
  landscape: {
    src: '/promo/mesa-promo-16x9.mp4',
    poster: '/promo/mesa-promo-16x9-poster.jpg',
    captions: '/promo/mesa-promo.es.vtt',
  },
  portrait: {
    src: '/promo/mesa-promo-9x16.mp4',
    poster: '/promo/mesa-promo-9x16-poster.jpg',
    captions: '/promo/mesa-promo-9x16.es.vtt',
  },
} as const

/**
 * Video promocional de la plataforma. En pantallas anchas se ve el recorrido completo 16:9;
 * en móvil, la versión vertical 9:16 (con `preload="none"` para no gastar datos del visitante).
 */
export function PromoSection() {
  return (
    <section id="promo" aria-labelledby="promo-title" className="bg-text-on-primary pb-14 pt-20 md:py-24">
      <div className="mx-auto grid max-w-[90rem] gap-5 px-5 sm:px-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:items-center lg:gap-12 lg:px-14">
        <div className="max-w-[54ch]">
          <h2
            id="promo-title"
            className="text-balance font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl"
          >
            Así se juega en <span className="italic text-brand-gold-light">Mesa Primera</span>
          </h2>
          <p className="mt-3 text-base text-text-body-warm lg:text-lg">
            Mira cómo recargar por Nequi, elegir una mesa, jugar una mano y solicitar retiros.
          </p>
          <p className="mt-3 text-base font-semibold text-text-premium">
            Exclusivo para mayores de 18 años. Juega responsablemente.
          </p>
        </div>

        <div className="mx-auto w-full overflow-hidden rounded-2xl border border-border-brass/50 bg-surface-wood max-md:max-w-[clamp(11.5rem,calc((100svh_-_21.5rem)*9/16),24rem)]">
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
            <track kind="captions" src={PROMO.landscape.captions} srcLang="es" label="Español" default />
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
            <track kind="captions" src={PROMO.portrait.captions} srcLang="es" label="Español" default />
            Tu navegador no puede reproducir este video.
          </video>
        </div>
      </div>
    </section>
  )
}
