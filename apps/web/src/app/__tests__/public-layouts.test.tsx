import { useContext } from 'react'
import { InviteOnly, RegistrationNotice } from '@/components/auth/invite-only'
import { betaCampaignClock } from '@/lib/security/beta-campaign'
import { render, screen, within } from '@testing-library/react'
import AuthLayout from '../(auth)/layout'
import * as login from '../(auth)/login/player/layout'
import * as device from '../(auth)/login/player/device-verify/layout'
import * as loginVerify from '../(auth)/login/player/verify/layout'
import * as register from '../(auth)/register/player/layout'
import * as registrationVerify from '../(auth)/register/player/verify/layout'
import * as pin from '../(auth)/register/player/pin/layout'
import * as recovery from '../(auth)/recovery/layout'
import LegalLayout from '../(legal)/layout'
import PlayLayout from '../play/layout'
import { LOCAL_LOCATION } from '@/components/landing/landingLocation'

jest.mock('@/lib/security/beta-campaign', () => ({
  betaCampaignClock: jest.fn().mockResolvedValue({ phase: 'preview' }),
}))
jest.mock('@/components/landing/beta-refresh', () => ({
  BetaRefresh: ({ nextMs }: { nextMs: number }) => <span data-testid="reloj">{nextMs}</span>,
}))

describe('Páginas públicas y pasos privados', () => {
  it.each([
    ['login/player', login],
    ['register/player', register],
  ] as const)('la ruta de navegación de %s coincide con el enlace canónico', async (path, page) => {
    const Layout = page.default
    const content = await Layout({ children: <main>Acceso</main> })
    const { container } = render(<AuthLayout>{content}</AuthLayout>)
    expect(screen.getByRole('main')).toHaveTextContent('Acceso')
    const canonical = 'https://primerariveradalos4ases.com/' + path
    expect(page.metadata.alternates?.canonical).toBe(canonical)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(JSON.parse(script?.textContent ?? '')).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, item: 'https://primerariveradalos4ases.com/' },
        { position: 2, item: canonical },
      ],
    })
  })

  it.each([
    ['verificación de dispositivo', device],
    ['verificación de acceso', loginVerify],
    ['verificación de alta', registrationVerify],
    ['creación de clave', pin],
  ] as const)('el paso de %s no es indexable y conserva el formulario', (name, page) => {
    const Layout = page.default
    render(<AuthLayout><Layout><form aria-label={name} /></Layout></AuthLayout>)
    expect(page.metadata.robots).toMatchObject({ index: false, follow: false })
    expect(screen.getByRole('form', { name })).toBeVisible()
  })

  it('la recuperación conserva su enlace público y el contenido del paso', () => {
    const Layout = recovery.default
    render(<Layout><main>Recuperar clave</main></Layout>)
    expect(screen.getByRole('main')).toHaveTextContent('Recuperar clave')
    expect(recovery.metadata.alternates?.canonical).toBe('https://primerariveradalos4ases.com/recovery')
  })

  it('el documento legal da acceso al inicio y muestra la dirección pública del club', () => {
    render(<LegalLayout>Privacidad</LegalLayout>)
    const navigation = screen.getByRole('navigation', { name: 'Principal' })
    expect(within(navigation).getByRole('link', { name: 'Volver al inicio' })).toHaveAttribute('href', '/')
    expect(screen.getByRole('main')).toHaveTextContent('Privacidad')
    expect(screen.getByRole('contentinfo')).toHaveTextContent(LOCAL_LOCATION.address)
  })

  it('la mesa conserva los controles de juego sin la navegación del lobby', () => {
    render(<PlayLayout><button>Pasar</button></PlayLayout>)
    expect(screen.getByRole('button', { name: 'Pasar' })).toBeVisible()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })
})

describe('Acceso a la campaña', () => {
  afterEach(() => jest.restoreAllMocks())

  function Formulario() {
    const inviteOnly = useContext(InviteOnly)
    return useContext(RegistrationNotice) ?? (inviteOnly ? <input aria-label="Invitación" /> : null)
  }

  it('con registro cerrado y campaña activa permite volver a ingresar sin solicitar una cuenta', async () => {
    jest.replaceProperty(process, 'env', { NODE_ENV: 'test', BETA_REGISTRATION_MODE: 'closed' })
    jest.mocked(betaCampaignClock).mockResolvedValueOnce({ phase: 'open', nextMs: 200 })
    render(await register.default({ children: <Formulario /> }))
    expect(screen.getByRole('heading', { name: 'El registro está en pausa' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login/player')
    expect(screen.getAllByTestId('reloj')).toHaveLength(1)
  })

  it('el cierre sustituye el alta inicial y conserva el paso de clave', async () => {
    jest.mocked(betaCampaignClock).mockResolvedValueOnce({ phase: 'ended' })
    render(await register.default({ children: <><Formulario /><p>Clave pendiente</p></> }))
    expect(screen.getByRole('heading', { name: 'La Beta 1 terminó' })).toBeVisible()
    expect(screen.getByText('Clave pendiente')).toBeVisible()
    expect(screen.queryByTestId('reloj')).toBeNull()
  })

  it.each([
    ['invite_only', true],
    ['open', false],
  ] as const)('propaga el requisito de invitación en modo %s', async (mode, required) => {
    jest.replaceProperty(process, 'env', { NODE_ENV: 'test', BETA_REGISTRATION_MODE: mode })
    jest.mocked(betaCampaignClock).mockResolvedValueOnce({ phase: 'open', nextMs: 451 })
    render(await register.default({ children: <Formulario /> }))
    expect(screen.getByTestId('reloj')).toHaveTextContent('451')
    expect(Boolean(screen.queryByRole('textbox', { name: 'Invitación' }))).toBe(required)
  })
})
