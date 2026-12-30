import { BetaLimits } from '@/components/beta-limits'

export function PromoSection() {
  return (
    <section id="promo" aria-labelledby="promo-title" className="scroll-mt-16 bg-surface-wood px-5 pb-14 pt-6 sm:px-8 md:scroll-mt-20 md:py-16 lg:px-14">
      <div className="mx-auto grid max-w-[90rem] gap-4 lg:grid-cols-[5fr_7fr] lg:gap-x-20">
        <div>
          <h2 id="promo-title" className="font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl">
            Límites de la <span className="whitespace-nowrap italic text-brand-gold-light">Beta 1</span>
          </h2>
          <p className="mt-3 text-base font-semibold text-text-premium">Solo para mayores de 18 años.</p>
        </div>
        <div className="lg:row-span-2">
          <BetaLimits collapsible />
        </div>
        <p className="max-w-[42ch] text-base leading-relaxed text-text-body-warm">
          Si algo falla, toca «Contar un problema» en Inicio o en el lobby. Puedes escribir o grabar una nota de hasta dos minutos.
        </p>
      </div>
    </section>
  )
}
