import Image from 'next/image'
import { Mail } from 'lucide-react'
import styles from '@/components/landing/landing.module.css'

export const metadata = {
  title: 'Acceso a la beta | Los 4 Ases de Neiva',
  robots: { index: false, follow: false },
}

const correo = 'soporte@primerariveradalos4ases.com'
const asunto = encodeURIComponent('Acceso anticipado a la beta de Primera')
const mensaje = encodeURIComponent('¡Hola, Los 4 Ases! Vi la invitación en el club y quisiera que me avisen cuando pueda entrar a la beta.')

export default function Jugar() {
  return (
    <main className={`${styles.felt} ${styles.rim} flex min-h-dvh items-center justify-center px-7 py-12 text-center font-sans text-text-premium`}>
      <div className="w-full max-w-md">
        <Image src="/brand/logo-transparent.svg" width={144} height={144} alt="Los 4 Ases de Neiva" className="mx-auto" />
        <p className="mt-2 text-sm font-bold tracking-widest text-brand-gold-light uppercase">Primera Riverada · Neiva</p>
        <h1 className="mt-5 font-display text-4xl leading-tight font-bold sm:text-5xl">
          ¿Se apunta a una <em className="text-brand-gold-light">de Primera?</em>
        </h1>
        <p className="mx-auto mt-5 max-w-sm text-lg leading-relaxed">
          El registro aún no está abierto. Pídale al club que le avise cuando pueda entrar a la beta gratuita.
        </p>
        <a
          className="mt-7 inline-flex min-h-14 items-center justify-center gap-3 rounded-lg bg-brand-gold px-6 py-3 text-lg font-bold text-text-on-primary hover:bg-brand-gold-light focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-gold-light"
          href={`mailto:${correo}?subject=${asunto}&body=${mensaje}`}
        >
          <Mail aria-hidden="true" /> Pedir acceso por correo
        </a>
        <p className="mt-4 text-base text-text-body-warm">
          Se abrirá un mensaje para que lo envíe a <span className="block break-all select-all">{correo}</span>
        </p>
        <p className="mt-8 border-t border-border-brass pt-5 text-base text-text-body-warm">
          Solo para mayores de 18 años. Las fichas de prueba no tienen valor en dinero.
        </p>
      </div>
    </main>
  )
}
