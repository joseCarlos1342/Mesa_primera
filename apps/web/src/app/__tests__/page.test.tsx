import { render, screen } from '@testing-library/react'
import LandingPage, { metadata } from '../page'

jest.mock('@/components/landing/LandingContent', () => ({
  LandingContent: () => <main>Landing de Primera Riverada</main>,
}))

describe('LandingPage', () => {
  it('renderiza el contenido principal de landing', () => {
    render(<LandingPage />)

    expect(screen.getByRole('main')).toHaveTextContent('Landing de Primera Riverada')
  })

  it('declara metadata SEO canonica para la landing publica', () => {
    expect(metadata.title).toBe('Primera Riverada los 4 Ases | Club en Neiva')
    expect(metadata.description).toContain('Neiva, Huila')
    for (const description of [metadata.description, metadata.openGraph?.description, metadata.twitter?.description]) {
      expect(description).toMatch(/beta 1 gratuita/i)
      expect(description).toMatch(/fichas de prueba/i)
    }
    expect(metadata.alternates).toEqual({ canonical: 'https://primerariveradalos4ases.com/' })
    expect(metadata.openGraph).toEqual(expect.objectContaining({
      type: 'website',
      locale: 'es_CO',
      siteName: 'Primera Riverada los 4 Ases',
      url: 'https://primerariveradalos4ases.com/',
      images: [{ url: '/og-image', width: 1200, height: 630, alt: 'Primera Riverada los 4 Ases, club de cartas en Neiva' }],
    }))
    expect(metadata.twitter).toEqual(expect.objectContaining({ card: 'summary_large_image', site: '@primerariverada', images: ['/og-image'] }))
  })
})
