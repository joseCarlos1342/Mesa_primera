import { BETA_DESCRIPTION } from '@/components/landing/public-content'
import type { Metadata } from 'next'
import { LandingContent } from '@/components/landing/LandingContent'

export const metadata: Metadata = {
  title: 'Primera Riverada los 4 Ases | Club en Neiva',
  description: BETA_DESCRIPTION,
  alternates: { canonical: 'https://primerariveradalos4ases.com/' },
  openGraph: {
    title: 'Primera Riverada los 4 Ases | Club en Neiva',
    description: BETA_DESCRIPTION,
    url: 'https://primerariveradalos4ases.com/',
    siteName: 'Primera Riverada los 4 Ases',
    type: 'website',
    locale: 'es_CO',
    images: [{ url: '/og-image', width: 1200, height: 630, alt: 'Primera Riverada los 4 Ases, club de cartas en Neiva' }],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@primerariverada',
    title: 'Primera Riverada los 4 Ases | Club en Neiva',
    description: BETA_DESCRIPTION,
    images: ['/og-image'],
  },
}

export default function LandingPage() {
  return <LandingContent />
}
