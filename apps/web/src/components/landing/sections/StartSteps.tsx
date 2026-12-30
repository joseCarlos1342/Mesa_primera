import Link from 'next/link'
import styles from '../landing.module.css'

const STEPS = [
  { title: 'Regístrate', desc: 'Crea tu cuenta con tu número de celular.' },
  { title: 'Carga saldo', desc: 'Recarga vía Nequi desde tu billetera.' },
  { title: 'Juega', desc: 'Únete a una mesa activa o crea una nueva con tus amigos.' },
]

export function StartSteps() {
  return (
    <section id="empezar" tabIndex={-1} aria-labelledby="empezar-title" className="bg-text-on-primary px-5 pb-12 pt-20 sm:px-8 md:pt-24 lg:px-14 lg:pb-24">
      <div className="mx-auto grid max-w-[90rem] gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
        <div>
          <h2 id="empezar-title" className="text-balance font-display text-4xl font-bold leading-tight tracking-[-0.02em] text-text-premium md:text-5xl">
            Empieza en <span className="italic text-brand-gold-light">tres pasos</span>
          </h2>
          <p className="mt-3 max-w-[36ch] text-base text-text-body-warm">
            Juega en el navegador de tu celular. Instalar la app es opcional.
          </p>
        </div>
        <div>
          <ol className="m-0 list-none p-0">
            {STEPS.map((item, index) => (
              <li key={item.title} className="grid grid-cols-[1.5rem_1fr] items-baseline gap-x-3 border-t border-border-brass/50 py-4 md:grid-cols-[2.5rem_1fr] md:py-5">
                <span className="font-display text-3xl font-bold italic leading-none text-brand-gold-light md:text-4xl" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <h3 className="text-xl font-bold leading-tight text-text-premium md:text-2xl">{item.title}</h3>
                  <p className="mt-1 max-w-[44ch] text-base text-text-body-warm">{item.desc}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className={styles.brassRule} aria-hidden="true" />
          <p className="mt-4 text-base leading-relaxed text-text-body-warm">
            Antes de jugar, revisa las{' '}
            <Link href="/rules" className="font-semibold text-brand-gold-light underline underline-offset-4 hover:text-text-premium">
              reglas oficiales
            </Link>
            . Si detectas un problema, consulta la{' '}
            <Link href="/security-policy" className="font-semibold text-brand-gold-light underline underline-offset-4 hover:text-text-premium">
              política de divulgación responsable
            </Link>
            .
          </p>
        </div>
      </div>
    </section>
  )
}
