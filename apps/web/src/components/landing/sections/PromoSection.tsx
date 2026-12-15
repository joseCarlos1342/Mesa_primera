import { BetaLimits } from '@/components/beta-limits'

export function PromoSection() {
  return (
    <section id="promo" aria-labelledby="promo-title" className="scroll-mt-20 bg-surface-wood px-5 py-14 sm:px-8 md:py-20 lg:px-14">
      <div className="mx-auto grid max-w-[90rem] gap-8 lg:grid-cols-[5fr_7fr] lg:gap-20">
        <div>
          <h2 id="promo-title" className="text-balance font-display text-4xl font-bold leading-tight text-text-premium md:text-5xl">
            Tus fichas en la <span className="whitespace-nowrap italic text-brand-gold-light">Beta 1</span>
          </h2>
          <p className="mt-4 max-w-[40ch] text-lg leading-relaxed text-text-body-warm">
            Estos límites te ayudan a practicar más manos. Si algo falla o te resulta confuso,
            toca «Contar un problema». Puedes escribir o grabar una nota de hasta dos minutos desde Inicio o el lobby.
          </p>
          <p className="mt-4 text-base text-text-muted-warm">Solo para mayores de 18 años.</p>
        </div>
        <BetaLimits />
      </div>
    </section>
  )
}
