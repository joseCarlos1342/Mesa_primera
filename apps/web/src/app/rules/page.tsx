import type { Metadata } from 'next'
import { RulesContent } from '@/components/rules/RulesContent'

export const metadata: Metadata = {
  title: 'Reglas del Juego en la Beta 1',
  description:
    'Aprende a jugar Primera en la Beta 1 con fichas de prueba. Consulta las combinaciones, el límite por mano, las reglas del pique y los desempates.',
  alternates: { canonical: '/rules' },
  robots: { index: true, follow: true },
  keywords: [
    'reglas primera riverada',
    'reglas juego primera',
    'reglas los 4 ases',
    'cómo jugar primera',
    'reglamento primera riverada',
  ],
  openGraph: {
    title: 'Reglas del Juego en la Beta 1 — Primera Riverada los 4 Ases',
    description:
      'Conoce las reglas de la Beta 1 de Primera Riverada y practica con fichas de prueba sin valor monetario.',
    url: 'https://primerariveradalos4ases.com/rules',
    type: 'article',
    locale: 'es_CO',
    images: [{ url: '/og-image', width: 1200, height: 630, alt: 'Reglas Primera Riverada los 4 Ases' }],
  },
}

export default function PublicRulesPage() {
  return <RulesContent />
}
