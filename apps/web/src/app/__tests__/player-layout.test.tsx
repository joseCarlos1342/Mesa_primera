import type { ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import PlayerLayout, { metadata } from '../(player)/layout'
import { createClient } from '@/utils/supabase/server'
import { betaCampaignClock } from '@/lib/security/beta-campaign'

jest.mock('@/lib/security/beta-campaign', () => ({
  betaCampaignClock: jest.fn().mockResolvedValue({ phase: 'preview' }),
}))
jest.mock('@/components/landing/beta-refresh', () => ({
  BetaRefresh: ({ nextMs }: { nextMs: number }) => <span data-testid="reloj">{nextMs}</span>,
}))

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }))
jest.mock('@/components/OrientationPortrait', () => ({ OrientationPortrait: () => null }))
jest.mock('@/components/PWAInstallPrompt', () => ({ PWAInstallPrompt: () => null }))
jest.mock('@/components/providers/PlayerAppLockWrapper', () => ({
  PlayerAppLockWrapper: ({ children, userId }: { children: ReactNode; userId: string }) =>
    <div data-lock={userId}>{children}</div>,
}))
jest.mock('@/components/player/community', () => ({
  CommunityProvider: ({ children, userId }: { children: ReactNode; userId: string }) =>
    <div data-community={userId}>{children}</div>,
  CommunityHeader: () => <button>Comunidad</button>,
}))
jest.mock('@/components/NotificationCenter', () => ({
  NotificationCenter: ({ userId }: { userId: string }) => <div data-alerts={userId} />,
}))
jest.mock('@/components/OneSignalPushOptIn', () => ({
  OneSignalPushOptIn: ({ userId }: { userId: string }) => <div data-push={userId} />,
}))
jest.mock('@/components/PresenceTracker', () => ({ PresenceTracker: () => <div data-presence /> }))
jest.mock('@/components/SupportChat', () => ({
  SupportChat: ({ userId }: { userId: string }) => <div data-support={userId} />,
}))
jest.mock('@/components/providers/NotificationSocketProvider', () => ({
  NotificationSocketProvider: ({ userId }: { userId: string }) => <div data-socket={userId} />,
}))
jest.mock('@/components/BroadcastBanner', () => ({
  BroadcastBanner: ({ userId }: { userId: string }) => <div data-broadcast={userId} />,
}))

const profile = { username: 'Mar', full_name: 'Nombre privado', avatar_url: '/jugadora.png' }
const session = { id: 'jugadora-1', email: 'cuenta@example.invalid' }
const services = ['device', 'support', 'alerts', 'push', 'socket', 'broadcast']

async function mount(user: typeof session | null, data: typeof profile | null = profile) {
  const db = {
    auth: { getUser: async () => ({ data: { user } }) },
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: async () => ({ data }),
  }
  jest.mocked(createClient).mockResolvedValueOnce(db as unknown as Awaited<ReturnType<typeof createClient>>)
  const { container } = render(await PlayerLayout({ children: <p>Mi cuenta</p> }))
  return { db, container }
}

describe('Identidad del jugador en el layout', () => {
  it('sin sesión no consulta perfiles ni abre servicios personales', async () => {
    const { db, container } = await mount(null)
    expect(db.from).not.toHaveBeenCalled()
    expect(metadata.robots).toMatchObject({ index: false, follow: false })
    expect(container.querySelector('[data-lock]')).toHaveAttribute('data-lock', '')
    expect(container.querySelector('[data-community]')).toHaveAttribute('data-community', '')
    for (const service of services) expect(container.querySelector('[data-' + service + ']')).toBeNull()
    expect(container.querySelector('[data-presence]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Soporte|Comunidad/ })).not.toBeInTheDocument()
  })

  it('vincula las suscripciones y la consulta al mismo jugador sin mostrar su nombre legal o su correo', async () => {
    jest.mocked(betaCampaignClock).mockResolvedValueOnce({ phase: 'open', nextMs: 2560 })
    const { db, container } = await mount(session)
    expect(screen.getByTestId('reloj')).toHaveTextContent('2560')
    expect(db.from).toHaveBeenCalledWith('profiles')
    expect(db.eq).toHaveBeenCalledWith('id', session.id)
    expect(screen.getByRole('main')).toHaveTextContent('Mi cuenta')
    const profileLink = screen.getByRole('link', { name: 'Tu perfil, Mar' })
    expect(profileLink.querySelector('img')).toHaveAttribute('src', profile.avatar_url)
    expect(container.innerHTML).not.toContain(profile.full_name)
    expect(container.innerHTML).not.toContain(session.email)
    for (const service of ['lock', 'community', ...services]) {
      const attribute = 'data-' + service
      expect(container.querySelector('[' + attribute + ']')).toHaveAttribute(attribute, session.id)
    }
    expect(container.querySelector('[data-presence]')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Comunidad' })).toBeVisible()
    const open = jest.fn()
    window.addEventListener('open-support-chat', open, { once: true })
    fireEvent.click(screen.getByRole('button', { name: 'Soporte' }))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('si no se encuentra el perfil conserva el acceso sin sustituir el apodo por el correo', async () => {
    const { container } = await mount(session, null)
    expect(screen.getByRole('link', { name: 'Tu perfil, Jugador' })).toHaveAttribute('href', '/profile')
    expect(container.innerHTML).not.toContain(session.email)
  })
})

jest.mock('@/components/DeviceSetup', () => ({
  DeviceSetup: ({ userId }: { userId: string }) => <div data-device={userId} />,
}))
jest.mock('@/components/auth/registration-photo', () => ({
  RegistrationPhoto: ({ userId, reference }: { userId: string; reference: string }) =>
    <div data-photo={reference} data-owner={userId} />,
}))

describe('Alta en la beta', () => {
  it.each([
    [null, 'foto', false],
    ['2026-12-01', 123, false],
    ['2026-12-01', 'foto', true],
  ] as const)('alta con confirmación %s y referencia %s', async (confirmed, reference, showPhoto) => {
    const user = { ...session, phone_confirmed_at: confirmed, user_metadata: { beta_photo_ref: reference } }
    const { container } = await mount(user)
    expect(container.querySelector('[data-device]')).toHaveAttribute('data-device', session.id)
    const photo = container.querySelector('[data-photo]')
    if (showPhoto) {
      expect(photo).toHaveAttribute('data-owner', session.id)
      expect(photo).toHaveAttribute('data-photo', 'foto')
    } else {
      expect(photo).toBeNull()
    }
  })
})
