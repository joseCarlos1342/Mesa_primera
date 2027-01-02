import { act, fireEvent, render, screen } from '@testing-library/react'
import LandingPage, { generateMetadata } from '../page'
import { betaCampaignClock } from '@/lib/security/beta-campaign'
import { BetaNotice } from '@/components/landing/beta-notice'

jest.mock('@/lib/security/beta-campaign', () => ({ betaCampaignClock: jest.fn() }))
const mockRouter = { refresh: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }))

jest.mock('@/components/landing/LandingContent', () => ({
  LandingContent: () => <main>Landing de Primera Riverada</main>,
}))

describe('LandingPage', () => {
  afterEach(() => {
    jest.useRealTimers()
    jest.clearAllMocks()
  })

  it.each([
    ['upcoming', 'La Beta 1 aún no empezó'],
    ['paused', 'La Beta 1 está en pausa'],
    ['unavailable', 'No pudimos comprobar el estado de la Beta 1'],
  ] as const)('distingue %s del cierre definitivo', async (phase, title) => {
    jest.mocked(betaCampaignClock).mockResolvedValue(phase === 'unavailable' ? { phase } : { phase, nextMs: 45 })
    render(await LandingPage())
    expect(screen.getByRole('heading', { name: title })).toBeVisible()
    if (phase === 'paused') {
      expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login/player')
      expect(screen.queryByRole('link', { name: /crear cuenta/i })).not.toBeInTheDocument()
    } else {
      expect(screen.queryByRole('link', { name: 'Iniciar sesión' })).not.toBeInTheDocument()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar' }))
    expect(mockRouter.refresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/terminó/)).toBeNull()
  })

  it('un plazo de 30 días no desborda el reloj y solo actualiza al restaurar una página guardada', async () => {
    jest.useFakeTimers()
    jest.mocked(betaCampaignClock).mockResolvedValue({ phase: 'open', nextMs: 2_592_000_000 })
    const { unmount } = render(await LandingPage())
    act(() => jest.advanceTimersByTime(1_999_999_999))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    expect(mockRouter.refresh).not.toHaveBeenCalled()
    act(() => jest.advanceTimersByTime(1))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(mockRouter.refresh).toHaveBeenCalledTimes(2)
    unmount()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(mockRouter.refresh).toHaveBeenCalledTimes(2)
  })

  it('vuelve a consultar al vencer el plazo y cancela la consulta al salir', () => {
    jest.useFakeTimers()
    const { rerender, container } = render(<BetaNotice clock={{ phase: 'upcoming', nextMs: 500 }} />)
    act(() => jest.advanceTimersByTime(600))
    expect(mockRouter.refresh).toHaveBeenCalledTimes(1)
    rerender(<BetaNotice clock={{ phase: 'paused', nextMs: 200 }} />)
    rerender(<BetaNotice clock={{ phase: 'open', nextMs: 50 }} />)
    expect(container).toBeEmptyDOMElement()
    act(() => jest.advanceTimersByTime(900))
    expect(mockRouter.refresh).toHaveBeenCalledTimes(1)
  })

  it('renderiza el contenido principal de landing', async () => {
    jest.mocked(betaCampaignClock).mockResolvedValue({ phase: 'preview' })
    render(await LandingPage())

    expect(screen.getByRole('main')).toHaveTextContent('Landing de Primera Riverada')
  })

  it('no invita a registrarse después de cerrar', async () => {
    jest.mocked(betaCampaignClock).mockResolvedValue({ phase: 'ended' })
    render(await LandingPage())
    expect(screen.getByRole('heading', { level: 1, name: 'La Beta 1 terminó' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login/player')
    expect(screen.getByRole('link', { name: 'Consultar las reglas' })).toHaveAttribute('href', '/rules')
    expect(screen.queryByText('Landing de Primera Riverada')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /crear cuenta/i })).not.toBeInTheDocument()
    expect((await generateMetadata()).description).toContain('terminó')
  })

  it('declara metadata SEO canonica para la landing publica', async () => {
    jest.mocked(betaCampaignClock).mockResolvedValue({ phase: 'open', nextMs: 120 })
    const metadata = await generateMetadata()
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
