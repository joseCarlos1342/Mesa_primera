import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { LandingContent } from '../LandingContent'
import { LandingNav } from '../LandingNav'
import { ClubSection } from '../sections/ClubSection'
import { DeckBoard } from '../sections/DeckBoard'

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ priority: _priority, unoptimized: _unoptimized, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { priority?: boolean; unoptimized?: boolean }) => (
    <img {...props} alt={props.alt ?? ''} />
  ),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        event.preventDefault()
        onClick?.(event)
      }}
    >
      {children}
    </a>
  ),
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: jest.fn(() =>
    function MockDynamicLocationMap() {
      return <div data-testid="location-map-dynamic">Mapa dinámico</div>
    },
  ),
}))

type ObserverEntry = { isIntersecting: boolean; target?: Element }
interface MockObserver {
  callback: (entries: ObserverEntry[]) => void
  targets: Element[]
  disconnect: jest.Mock
}

const originalIntersectionObserver = window.IntersectionObserver
const originalScrollIntoView = Element.prototype.scrollIntoView
const originalScrollBy = Element.prototype.scrollBy
const scrollIntoViewMock = jest.fn()
const scrollByMock = jest.fn()
let observers: MockObserver[] = []

function boardObserver(): MockObserver {
  return observers.find((observer) => observer.targets.some((target) => target.hasAttribute('data-board-step')))!
}

function mapObserver(): MockObserver {
  return observers.find(
    (observer) => !observer.targets.some((target) => target.hasAttribute('data-board-step') || target.id === 'hero-cta'),
  )!
}

function heroCtaObserver(): MockObserver {
  return observers.find((observer) => observer.targets.some((target) => target.id === 'hero-cta'))!
}

function navRegisterLink(): HTMLElement | null {
  const nav = screen.getByRole('navigation', { name: 'Principal' })
  return within(nav).queryByRole('link', { name: /^crear cuenta$/i })
}

function tutorialsSection(): HTMLElement {
  return screen.getByRole('heading', { name: /^tutoriales$/i, level: 2 }).closest('section') as HTMLElement
}

describe('LandingContent', () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve('WEBVTT\n') }) as unknown as typeof fetch
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    observers = []
    Object.defineProperty(window, 'IntersectionObserver', {
      writable: true,
      configurable: true,
      value: jest.fn().mockImplementation((callback) => {
        const observer: MockObserver = { callback, targets: [], disconnect: jest.fn() }
        observers.push(observer)
        return {
          observe: (target: Element) => observer.targets.push(target),
          disconnect: observer.disconnect,
          unobserve: jest.fn(),
        }
      }),
    })
    Element.prototype.scrollIntoView = scrollIntoViewMock
    Element.prototype.scrollBy = scrollByMock
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllMocks()
    Object.defineProperty(window, 'IntersectionObserver', { writable: true, configurable: true, value: originalIntersectionObserver })
    Element.prototype.scrollIntoView = originalScrollIntoView
    Element.prototype.scrollBy = originalScrollBy
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 })
    document.body.style.overflow = ''
  })

  it('renderiza la marca, los CTAs de registro y el tablero de 28 cartas', () => {
    render(<LandingContent />)

    expect(screen.getByRole('heading', { name: /primera riverada/i, level: 1 })).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /crear cuenta gratis/i })[0]).toHaveAttribute('href', '/register/player')
    expect(screen.getAllByRole('link', { name: /^iniciar sesión$/i })[0]).toHaveAttribute('href', '/login/player')

    const board = screen.getByRole('figure', { name: /baraja española de 28 cartas/i })
    expect(board).toHaveAttribute('data-step', 'deal')
    expect(board.querySelectorAll('[data-card]')).toHaveLength(28)
    expect(within(board).getByText('Carta')).toBeInTheDocument()
    expect(within(board).getByText('Puntos')).toBeInTheDocument()
    expect(within(board).getByText('Baraja completa repartida sobre la mesa.')).toBeInTheDocument()
  })

  it('pinta el fondo del documento y lo restaura al desmontar', () => {
    document.body.style.backgroundColor = 'red'
    const { unmount } = render(<LandingContent />)
    expect(document.body.style.backgroundColor).toBe('rgb(10, 10, 10)')

    unmount()
    expect(document.body.style.backgroundColor).toBe('red')
  })

  it('enseña la jerarquía oficial en orden con sus cartas', () => {
    render(<LandingContent />)

    const section = screen.getByRole('heading', { name: /cómo se gana/i, level: 2 }).closest('section') as HTMLElement
    const titles = within(section).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(titles).toEqual(['Segunda', 'Chivo', 'Primera', 'Puntos'])
    expect(within(section).getByRole('img', { name: 'As de Copas' })).toBeInTheDocument()
    expect(within(section).getByRole('link', { name: /lee el reglamento completo/i })).toHaveAttribute('href', '/rules')
  })

  it('ilumina en el tablero la mano que cruza el centro de la pantalla', () => {
    render(<LandingContent />)

    const board = screen.getByRole('figure', { name: /baraja española/i })
    const observer = boardObserver()
    const chivo = observer.targets.find((target) => target.getAttribute('data-board-step') === 'chivo')!

    act(() => {
      observer.callback([
        { isIntersecting: false, target: observer.targets[0] },
        { isIntersecting: true, target: chivo },
      ])
    })

    expect(board).toHaveAttribute('data-step', 'chivo')
    const lit = Array.from(board.querySelectorAll('[data-lit="true"][data-card]')).map((el) => el.getAttribute('data-card'))
    expect(lit.sort()).toEqual(['1-oros', '3-bastos', '6-oros', '7-oros'])
    expect(within(board).getByText(/ejemplo de chivo/i)).toBeInTheDocument()
  })

  it('restaura la baraja al pasar de escritorio a móvil y deja de observar las manos', () => {
    const original = window.matchMedia
    const desktop = { matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() }
    window.matchMedia = jest.fn().mockReturnValue(desktop)
    try {
      const { unmount } = render(<LandingContent />)
      const board = screen.getByRole('figure', { name: /baraja española/i })
      const observer = boardObserver()
      const chivo = observer.targets.find(target => target.getAttribute('data-board-step') === 'chivo')!
      act(() => observer.callback([{ isIntersecting: true, target: chivo }]))
      expect(board).toHaveAttribute('data-step', 'chivo')

      const sync = desktop.addEventListener.mock.calls[0][1]
      desktop.matches = false
      act(() => sync())
      expect(observer.disconnect).toHaveBeenCalled()
      expect(board).toHaveAttribute('data-step', 'deal')
      unmount()
      expect(desktop.removeEventListener).toHaveBeenCalledWith('change', sync)
    } finally {
      window.matchMedia = original
    }
  })

  it('respeta el movimiento reducido al navegar y avanzar por los tutoriales', () => {
    const original = window.matchMedia
    window.matchMedia = jest.fn().mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() })
    try {
      render(<LandingContent />)
      fireEvent.click(screen.getAllByRole('button', { name: 'Tutoriales' })[0])
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'instant' })
      expect(tutorialsSection()).toHaveFocus()
      fireEvent.click(within(tutorialsSection()).getByRole('button', { name: /tutoriales siguientes/i }))
      expect(scrollByMock).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))
    } finally {
      window.matchMedia = original
    }
  })

  it('desconecta el observador del tablero al desmontar', () => {
    const { unmount } = render(<LandingContent />)
    const observer = boardObserver()

    unmount()
    expect(observer.disconnect).toHaveBeenCalled()
  })

  it('el nav solo muestra "Crear cuenta" cuando el CTA del hero sale de pantalla', () => {
    const { unmount } = render(<LandingContent />)
    const observer = heroCtaObserver()
    expect(navRegisterLink()).toBeNull()

    act(() => observer.callback([{ isIntersecting: false, target: observer.targets[0] }]))
    expect(navRegisterLink()).toHaveAttribute('href', '/register/player')

    act(() => observer.callback([{ isIntersecting: true, target: observer.targets[0] }]))
    expect(navRegisterLink()).toBeNull()

    unmount()
    expect(observer.disconnect).toHaveBeenCalled()
  })

  it('oculta el registro fijo mientras se ve el botón del cierre', () => {
    render(<LandingContent />)
    const observer = heroCtaObserver()
    const cierre = screen.getByRole('region', { name: /siéntate a la mesa/i })
    const enlace = within(cierre).getByRole('link', { name: /crear cuenta gratis/i })
    expect(observer.targets).toContain(enlace)
    act(() => observer.callback([{ isIntersecting: false, target: document.getElementById('hero-cta')! }]))
    expect(navRegisterLink()).not.toBeNull()
    act(() => observer.callback([{ isIntersecting: true, target: enlace }]))
    expect(navRegisterLink()).toBeNull()
    act(() => observer.callback([{ isIntersecting: false, target: enlace }]))
    expect(navRegisterLink()).not.toBeNull()
  })

  it('sin IntersectionObserver el nav muestra "Crear cuenta" siempre', () => {
    Object.defineProperty(window, 'IntersectionObserver', { writable: true, configurable: true, value: undefined })
    render(<LandingNav />)
    expect(navRegisterLink()).toHaveAttribute('href', '/register/player')
  })

  it('no falla si el navegador no tiene IntersectionObserver', () => {
    Object.defineProperty(window, 'IntersectionObserver', { writable: true, configurable: true, value: undefined })

    render(<DeckBoard onInstallHint={jest.fn()} />)
    expect(screen.getByRole('figure', { name: /baraja española/i })).toHaveAttribute('data-step', 'deal')
  })

  it('abre la guía desde la portada sin desplazar la página y devuelve el foco al cerrar', async () => {
    render(<LandingContent />)

    const aviso = screen.getAllByRole('button', { name: /disponible como app/i })[0]
    fireEvent.click(aviso)
    const dialogo = screen.getByRole('dialog', { name: /cómo instalar la app/i })
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Cerrar guía' }))
    })
    expect(aviso).toHaveFocus()
  })

  it('devuelve el foco al acceso de instalación visible si cambia el ancho', async () => {
    render(<LandingContent />)
    const [desktop, mobile] = screen.getAllByRole('button', { name: /disponible como app/i })
    fireEvent.click(desktop)
    desktop.style.display = 'none'
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(mobile).toHaveFocus()
  })

  it('abre, navega y cierra el menú móvil', () => {
    render(<LandingContent />)

    const toggle = screen.getByRole('button', { name: /abrir menú/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: /cerrar menú/i })).toHaveAttribute('aria-expanded', 'true')

    const mobileMenu = document.getElementById('menu-movil') as HTMLElement
    fireEvent.click(within(mobileMenu).getByRole('button', { name: 'Tutoriales' }))
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth' })
    expect(document.getElementById('menu-movil')).toBeNull()
  })

  it('cierra el menú móvil con Escape y al elegir iniciar sesión', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /abrir menú/i }))
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(document.getElementById('menu-movil')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.getElementById('menu-movil')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /abrir menú/i }))
    fireEvent.click(within(document.getElementById('menu-movil') as HTMLElement).getByRole('link', { name: /iniciar sesión/i }))
    expect(document.getElementById('menu-movil')).toBeNull()
  })

  it('navega al inicio desde la marca y a una sección desde el nav de escritorio', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /primera riverada los 4 ases/i }))
    fireEvent.click(screen.getAllByRole('button', { name: 'El club' })[0])
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2)
  })

  it('marca la sección activa al desplazarse', () => {
    render(<LandingContent />)
    const sections = document.querySelectorAll<HTMLElement>('#contenido-principal section[id]')
    sections.forEach((section, index) => {
      Object.defineProperty(section, 'offsetTop', { configurable: true, value: index * 1000 })
    })
    function scrollToSection(id: string) {
      const top = document.getElementById(id)!.offsetTop
      Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: top - 80 })
      fireEvent.scroll(window)
    }

    scrollToSection('club')
    expect(screen.getAllByRole('button', { name: 'El club' })[0]).toHaveAttribute('aria-current', 'true')
    fireEvent.click(screen.getByRole('button', { name: /abrir menú/i }))
    const menu = within(document.getElementById('menu-movil')!)
    expect(menu.getByRole('button', { name: 'El club' })).toHaveClass('text-brand-gold-light')
    expect(menu.getByRole('button', { name: 'Tutoriales' })).not.toHaveClass('text-brand-gold-light')

    scrollToSection('promo')
    expect(document.querySelector('nav [aria-current]')).toBeNull()
    scrollToSection('tutoriales')
    expect(screen.getAllByRole('button', { name: 'Tutoriales' })[0]).toHaveAttribute('aria-current', 'true')
    scrollToSection('cierre')
    expect(document.querySelector('nav [aria-current]')).toBeNull()
  })

  it('presenta los tres pasos y los enlaces de confianza', () => {
    render(<LandingContent />)

    expect(screen.getByRole('heading', { name: /empieza en tres pasos/i, level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /regístrate/i, level: 3 })).toBeInTheDocument()
    expect(document.querySelector('#empezar a[href="/register/player"]')).toBeNull()
    expect(document.getElementById('empezar')).toHaveTextContent('16.000.000 fichas')
    expect(document.getElementById('inicio')).toHaveTextContent(/beta 1 gratuita/i)
    expect(screen.getByRole('link', { name: /ver límites de la beta/i })).toHaveAttribute('href', '#promo')
    expect(screen.getByRole('link', { name: /reglas oficiales/i })).toHaveAttribute('href', '/rules')
    expect(screen.getByRole('link', { name: /política de divulgación responsable/i })).toHaveAttribute('href', '/security-policy')
  })

  it('presenta el club, sus servicios y no muestra fotos inventadas', () => {
    render(<LandingContent />)

    const club = screen.getByRole('heading', { name: /el club en neiva/i, level: 2 }).closest('section') as HTMLElement
    expect(club).not.toHaveTextContent(/seguridad de tus fondos/i)
    expect(within(club).getByText(/juego de primera/i)).toBeInTheDocument()
    expect(within(club).getByText(/partidas de dominó/i)).toBeInTheDocument()
    expect(within(club).getByRole('link', { name: /cra\. 7 #06-87/i })).toHaveAttribute('href', '#ubicacion')
    expect(screen.queryByText(/foto próximamente/i)).not.toBeInTheDocument()
    expect(screen.queryByTestId('club-photos')).not.toBeInTheDocument()
  })

  it('muestra las fotos del club cuando existen', () => {
    render(
      <ClubSection
        address="Cra. 7 #06-87, Neiva, Huila"
        photos={[{ src: '/club/mesa.jpg', alt: 'Mesa de Primera del club', width: 1200, height: 800 }]}
      />,
    )

    expect(screen.getByTestId('club-photos')).toBeInTheDocument()
    expect(screen.getByAltText('Mesa de Primera del club')).toHaveAttribute('src', '/club/mesa.jpg')
  })

  it('ofrece el tutorial sin cargar YouTube hasta reproducirlo y detiene el vídeo al cambiar', () => {
    render(<LandingContent />)
    const section = document.getElementById('video')!
    const videos = within(section)
    const guide = videos.getByRole('button', { name: /Cómo jugar/i })
    expect(guide).toHaveAttribute('aria-pressed', 'true')
    expect(section.querySelector('iframe, video')).toBeNull()
    expect(videos.getByRole('link', { name: /Ver en YouTube/i })).toHaveAttribute('href', 'https://youtu.be/NlN2dRrcLks')
    fireEvent.click(videos.getByRole('button', { name: 'Reproducir tutorial de la Beta 1' }))
    const frame = videos.getByTitle('Cómo jugar la Beta 1')
    expect(frame).toHaveAttribute('credentialless')
    expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/NlN2dRrcLks?autoplay=1&playsinline=1')
    fireEvent.click(videos.getByRole('button', { name: /Conozca el club/i }))
    expect(frame).not.toBeInTheDocument()
    fireEvent.click(videos.getByRole('button', { name: 'Reproducir presentación de la Beta 1' }))
    expect(section.querySelector('video')).toBeInTheDocument()
    fireEvent.click(guide)
    expect(section.querySelector('iframe, video')).toBeNull()
  })

  it.each([[true, '9x16'], [false, '16x9']] as const)('elige un solo vídeo de la beta al pulsar reproducir, móvil %s', (mobile, format) => {
    const original = window.matchMedia
    window.matchMedia = jest.fn().mockReturnValue({ matches: mobile, addEventListener: jest.fn(), removeEventListener: jest.fn() })
    try {
      render(<LandingContent />)
      expect(document.querySelector('video')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /Conozca el club/i }))
      fireEvent.click(screen.getByRole('button', { name: 'Reproducir presentación de la Beta 1' }))
      const video = document.querySelector('video')!
      expect(video).toHaveAttribute('src', '/noprecache/beta1/' + format + '.mp4')
      expect(video).toHaveAttribute('controls')
      expect(video).toHaveAttribute('playsinline')
      expect(video.querySelector('track')).toHaveAttribute('src', '/noprecache/beta1/' + format + '.es.vtt')
    } finally { window.matchMedia = original }
  })

  it('permite consultar los cuatro límites de la beta por separado', () => {
    render(<LandingContent />)
    const section = screen.getByRole('region', { name: /límites de la beta 1/i })
    const limites = section.querySelectorAll('details')
    expect(limites).toHaveLength(4)
    expect(section).toHaveTextContent('18 años')
    fireEvent.click(limites[1].querySelector('summary')!)
    expect(limites[1].open).toBe(true)
    expect(limites[0].open).toBe(false)
    expect(limites[1]).toHaveTextContent('20.000')
  })

  it('explica el cupo de la mano, las operaciones únicas y el cierre antes de jugar', () => {
    render(<LandingContent />)
    const section = document.getElementById('promo')
    expect(section).toHaveTextContent(/fichas de prueba sin valor en dinero/i)
    expect(section).toHaveTextContent('16.000.000 fichas')
    expect(section).toHaveTextContent('100.000 fichas por mano')
    expect(section).toHaveTextContent('20.000')
    expect(section).toHaveTextContent(/una sola transferencia/i)
    expect(section).toHaveTextContent('50.000')
    expect(section).toHaveTextContent(/una sola recarga/i)
    expect(section).toHaveTextContent(/automáticamente/i)
    expect(section).toHaveTextContent(/30 días/i)
    expect(section).toHaveTextContent(/puede cambiar/i)
    expect(document.querySelector('video')).toBeNull()
    expect(document.body).not.toHaveTextContent(/nequi|comprobante de pago|cargar saldo|retirar saldo/i)
  })

  it('muestra los tutoriales con sus pasos reales y desplaza el carril', () => {
    render(<LandingContent />)

    const section = tutorialsSection()
    expect(within(section).getAllByTestId('tutorial-card')).toHaveLength(9)
    expect(section.querySelector('video')).toBeNull()
    expect(within(section).getByText('0:52 · 8 pasos')).toBeInTheDocument()
    expect(within(section).getAllByText('Celular vertical')).toHaveLength(7)
    expect(within(section).getByText('Mesa horizontal')).toBeInTheDocument()
    expect(within(section).getAllByTestId('tutorial-card')[0]).toHaveAccessibleName('Abrir tutorial: Cómo registrarte')
    expect(document.getElementById('instalar-app')).toHaveAttribute('aria-label', 'Abrir tutorial: Cómo instalar la app')

    fireEvent.click(within(section).getByRole('button', { name: /tutoriales siguientes/i }))
    fireEvent.click(within(section).getByRole('button', { name: /tutoriales anteriores/i }))
    expect(scrollByMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ behavior: 'smooth' }))
    expect(scrollByMock).toHaveBeenCalledTimes(2)
  })

  it('abre instrucciones escritas, bloquea el scroll y lo cierra devolviendo el foco', async () => {
    render(<LandingContent />)

    const card = screen.getByRole('button', { name: /abrir tutorial: cómo instalar la app/i })
    card.focus()
    fireEvent.click(card)

    const dialog = screen.getByRole('dialog', { name: /cómo instalar la app/i })
    expect(dialog.querySelector('video')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByText('Leer los 7 pasos'))
    expect(dialog).toHaveTextContent(/añadir a pantalla de inicio/i)
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(within(dialog).getByRole('heading', { name: /cómo instalar la app/i }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /volver a tutoriales/i }))
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    expect(card).toHaveFocus()
  })

  it('muestra video, póster y subtítulos del registro y cierra con Escape', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /abrir tutorial: cómo registrarte/i }))
    const video = screen.getByRole('dialog').querySelector('video')
    expect(video).toHaveAttribute('poster', '/noprecache/guias-beta1/register-1.jpg')
    expect(video?.querySelector('track')).toHaveAttribute('src', '/noprecache/guias-beta1/register-1.vtt')

    fireEvent.keyDown(document, { key: 'a' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('cambia de guía únicamente al elegir la siguiente tras terminar', () => {
    render(<LandingContent />)
    fireEvent.click(document.getElementById('instalar-app')!)
    const first = screen.getByRole('dialog')
    fireEvent.ended(first.querySelector('video')!)
    fireEvent.click(within(first).getByRole('button', { name: /Otra guía/ }))
    const next = screen.getByRole('dialog')
    expect(first).not.toBeInTheDocument()
    expect(next.querySelector('video')).toHaveProperty('currentTime', 0)
    expect(within(next).getByRole('button', { name: 'Reproducir con voz' })).toBeEnabled()
  })

  it('vuelve a ofrecer la presentación si falla la descarga del video', () => {
    render(<LandingContent />)
    fireEvent.click(screen.getByRole('button', { name: /Conozca el club/i }))
    const play = () => fireEvent.click(screen.getByRole('button', { name: 'Reproducir presentación de la Beta 1' }))
    play()
    fireEvent.error(screen.getByLabelText('Presentación de la Beta 1'))
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo reproducir el video.')
    expect(screen.getByText('Reintentar')).toBeVisible()
    play()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Presentación de la Beta 1')).toHaveAttribute('controls')
  })

  it('cierra el tutorial al tocar el fondo', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /abrir tutorial: amigos/i }))
    fireEvent.click(screen.getByRole('dialog'))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('mantiene el foco dentro del tutorial con Tab', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /abrir tutorial: cómo registrarte/i }))
    const dialog = screen.getByRole('dialog')
    const close = within(dialog).getByRole('button', { name: /cerrar guía/i })
    const back = screen.getByRole('button', { name: /volver a tutoriales/i })

    fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    back.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(close).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(back).toHaveFocus()

    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(dialog).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(back).toHaveFocus()
  })

  it.each([
    [/recargar fichas/i, /una sola vez/i],
    [/transferir fichas/i, /apodo exacto/i],
    [/primera partida/i, /100.000 fichas/i],
  ])('explica %s sin mostrar los controles de dinero real', (title, instruction) => {
    render(<LandingContent />)
    const section = tutorialsSection()
    expect(within(section).queryByRole('button', { name: /saldo|retiro/i })).not.toBeInTheDocument()
    fireEvent.click(within(section).getByRole('button', { name: title }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent(instruction)
    expect(dialog.querySelector('video')).toBeInTheDocument()
    expect(dialog.querySelector('ol')).toBeInTheDocument()
  })

  it('ignora Tab cuando el diálogo no tiene elementos enfocables', () => {
    render(<LandingContent />)

    fireEvent.click(screen.getByRole('button', { name: /abrir tutorial: cómo registrarte/i }))
    const dialog = screen.getByRole('dialog')
    dialog.querySelectorAll('button, video, summary, [tabindex], a, input').forEach((el) => el.remove())
    dialog.focus()
    expect(fireEvent.keyDown(dialog, { key: 'Tab' })).toBe(false)
    expect(dialog).toHaveFocus()
  })

  it('renderiza las preguntas frecuentes como acordeón con el texto en el DOM', () => {
    render(<LandingContent />)

    expect(screen.getByRole('heading', { name: /preguntas frecuentes/i, level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /¿dónde queda primera riverada los 4 ases/i, level: 3 })).toBeInTheDocument()
    expect(screen.getByText(/valida tu número de celular/i)).toBeInTheDocument()
    expect(document.querySelectorAll('#faq details')).toHaveLength(5)
  })

  it('ofrece el mapa sin depender de IntersectionObserver', () => {
    Object.defineProperty(window, 'IntersectionObserver', { writable: true, configurable: true, value: undefined })
    render(<LandingContent />)
    expect(screen.getByTestId('location-map-dynamic')).toBeVisible()
    expect(screen.queryByText('Cargando mapa…')).toBeNull()
  })

  it('abre y cierra el tutorial incluso si el documento perdió el foco', () => {
    render(<LandingContent />)
    const card = document.getElementById('instalar-app')!
    const active = jest.spyOn(document, 'activeElement', 'get').mockReturnValueOnce(null)
    try {
      fireEvent.click(card)
      const dialog = screen.getByRole('dialog')
      fireEvent.click(dialog)
      expect(dialog).not.toBeInTheDocument()
    } finally {
      active.mockRestore()
    }
  })

  it('carga el mapa solo cuando su espacio entra en pantalla', () => {
    render(<LandingContent />)

    expect(screen.getByText(/cargando mapa/i)).toBeInTheDocument()
    const observer = mapObserver()
    act(() => observer.callback([{ isIntersecting: false }]))
    expect(screen.queryByTestId('location-map-dynamic')).not.toBeInTheDocument()

    act(() => observer.callback([{ isIntersecting: true }]))
    expect(screen.getByTestId('location-map-dynamic')).toBeInTheDocument()
    expect(observer.disconnect).toHaveBeenCalled()
  })

  it('renderiza ubicación y enlaces externos de Google Maps', () => {
    render(<LandingContent />)

    expect(screen.getByRole('heading', { name: /cómo llegar al club/i, level: 2 })).toBeInTheDocument()
    expect(screen.getAllByText(/cra\. 7 #06-87, neiva, huila/i).length).toBeGreaterThanOrEqual(3)
    expect(screen.getByRole('link', { name: /ver en google maps/i })).toHaveAttribute('href', expect.stringContaining('maps.google.com/maps?q='))
    expect(screen.getByRole('link', { name: /cómo llegar/i })).toHaveAttribute('href', expect.stringContaining('maps.google.com/maps/dir/'))
  })

  it('cierra con la invitación a la mesa y el footer completo', () => {
    render(<LandingContent />)

    const closing = screen.getByRole('heading', { name: /siéntate a la mesa/i, level: 2 }).closest('section') as HTMLElement
    expect(within(closing).getByRole('link', { name: /crear cuenta gratis/i })).toHaveAttribute('href', '/register/player')

    const footerNav = screen.getByRole('navigation', { name: /enlaces del sitio/i })
    expect(within(footerNav).getByRole('link', { name: /^iniciar sesión$/i })).toHaveAttribute('href', '/login/player')
    expect(within(footerNav).getByRole('link', { name: /crear cuenta/i })).toHaveAttribute('href', '/register/player')
    expect(within(footerNav).getByRole('link', { name: /política de privacidad/i })).toHaveAttribute('href', '/privacy')
    expect(within(footerNav).getByRole('link', { name: /términos y condiciones/i })).toHaveAttribute('href', '/terms')
    expect(screen.getByRole('link', { name: /facebook de primera riverada/i })).toHaveAttribute('href', expect.stringContaining('facebook.com'))
    expect(screen.getByRole('link', { name: /instagram de primera riverada/i })).toHaveAttribute('href', expect.stringContaining('instagram.com'))
    expect(screen.getByRole('link', { name: /correo electrónico de contacto/i })).toHaveAttribute('href', expect.stringContaining('mailto:'))
    expect(screen.getByRole('link', { name: /desarrollado por gnesis\.group/i })).toHaveAttribute('href', 'https://gnesis.group')
    expect(screen.getByText(/también conocido como primera riverada dario/i)).toHaveClass('sr-only')
  })
})
