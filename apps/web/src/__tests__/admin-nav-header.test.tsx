/**
 * Navegación del admin: marca a /admin, Broadcast como acción de la barra superior,
 * volver en subrutas y sin enlaces redundantes al panel en páginas de primer nivel.
 */
import { render, screen, within } from '@testing-library/react'
import fs from 'fs'
import path from 'path'
import { usePathname, useRouter } from 'next/navigation'

jest.mock('next/navigation', () => ({ usePathname: jest.fn(), useRouter: jest.fn() }))
jest.mock('next/headers', () => ({ cookies: jest.fn().mockResolvedValue({ get: () => undefined }) }))
jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) } }),
}))
jest.mock('@/app/actions/admin-nav', () => ({ getAdminNavCounts: jest.fn().mockResolvedValue({ deposits: 2 }) }))
jest.mock('@/components/OneSignalPushOptIn', () => ({ OneSignalPushOptIn: () => null, logoutOneSignalUser: jest.fn() }))
jest.mock('@/app/(auth)/auth-actions', () => ({ signOut: jest.fn() }))

async function renderLayout(pathname: string) {
  jest.mocked(usePathname).mockReturnValue(pathname)
  jest.mocked(useRouter).mockReturnValue({ push: jest.fn() } as never)
  const { default: AdminLayout } = await import('@/app/(admin)/admin/layout')
  return render(await AdminLayout({ children: <p>contenido</p> }))
}

describe('Admin layout', () => {
  it('pinta el tema del sistema por defecto y enlaza la marca a /admin', async () => {
    const { container } = await renderLayout('/admin')
    expect(container.querySelector('.admin-layout')).toHaveAttribute('data-theme', 'system')
    expect(screen.getAllByRole('link', { name: /mesa primera/i })[0]).toHaveAttribute('href', '/admin')
  })

  it('muestra Broadcast como acción de la barra superior fuera de broadcast', async () => {
    await renderLayout('/admin/users')
    expect(within(screen.getByRole('banner')).getByRole('link', { name: /broadcast/i })).toHaveAttribute('href', '/admin/broadcast')
  })

  it('ofrece volver en el detalle del ledger y en el historial de broadcast', async () => {
    const { unmount } = await renderLayout('/admin/ledger/user-123')
    expect(screen.getByRole('link', { name: 'Volver' })).toHaveAttribute('href', '/admin/ledger')
    unmount()
    await renderLayout('/admin/broadcast/history')
    expect(screen.getByRole('link', { name: 'Volver' })).toHaveAttribute('href', '/admin/broadcast')
  })

  it('expone cerrar sesión y los contadores de pendientes', async () => {
    await renderLayout('/admin')
    expect(screen.getAllByRole('button', { name: /cerrar sesión|administrador/i }).length).toBeGreaterThan(0)
    expect(within(screen.getByRole('navigation', { name: 'Navegación principal' })).getByText('2')).toBeInTheDocument()
  })
})

const FIRST_LEVEL_PAGES = ['broadcast', 'alerts', 'audit', 'deposits', 'withdrawals', 'ganancias']

describe('Páginas de primer nivel sin enlace redundante al panel', () => {
  for (const name of FIRST_LEVEL_PAGES) {
    it(`${name}/page.tsx no enlaza a /admin`, () => {
      const source = fs.readFileSync(path.resolve(__dirname, `../app/(admin)/admin/${name}/page.tsx`), 'utf-8')
      expect(source).not.toMatch(/href=["']\/admin["']/)
    })
  }
})
