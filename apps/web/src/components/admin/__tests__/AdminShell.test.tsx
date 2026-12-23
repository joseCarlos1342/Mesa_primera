import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { ADMIN_HOME, ADMIN_TABS, findActive, getBreadcrumbs, isItemActive, isTabActive, sumCounts } from '../admin-nav'
import { AdminShell } from '../shell/admin-shell'
import { AdminNavList } from '../shell/nav-list'
import { ThemeSwitcher } from '../shell/theme-switcher'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

const mockPathname = jest.fn(() => '/admin/ledger')
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname(),
  useRouter: () => ({ push: jest.fn() }),
}))

const mockSignOut = jest.fn()
jest.mock('@/app/(auth)/auth-actions', () => ({ signOut: (...args: unknown[]) => mockSignOut(...args) }))
jest.mock('@/components/OneSignalPushOptIn', () => ({ logoutOneSignalUser: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/app-lock-session', () => ({ clearSessionValidated: jest.fn() }))

describe('admin-nav', () => {
  it('resuelve el elemento activo, incluidas subrutas', () => {
    expect(findActive('/admin').item).toBe(ADMIN_HOME)
    expect(findActive('/admin/ledger/abc').item?.href).toBe('/admin/ledger')
    expect(findActive('/admin/spectate/room-1').item?.href).toBe('/admin/tables')
    expect(findActive('/admin/desconocida').item).toBeUndefined()
    expect(isItemActive({ href: '/admin/rules', label: 'Reglas', icon: ADMIN_HOME.icon }, '/admin/rules')).toBe(true)
  })

  it('calcula migas, título y destino de volver', () => {
    expect(getBreadcrumbs('/admin')).toEqual({ crumbs: [], title: 'Inicio' })
    expect(getBreadcrumbs('/admin/ledger')).toEqual({ crumbs: [{ label: 'Finanzas' }, { label: 'Ledger' }], title: 'Ledger' })
    expect(getBreadcrumbs('/admin/consultas/archive')).toEqual({
      crumbs: [{ label: 'Jugadores' }, { label: 'Consultas', href: '/admin/consultas' }, { label: 'Archivo' }],
      title: 'Archivo',
      backHref: '/admin/consultas',
    })
    expect(getBreadcrumbs('/admin/disputes/new').title).toBe('Nueva')
    expect(getBreadcrumbs('/admin/nada')).toEqual({ crumbs: [], title: 'Inicio' })
  })

  it('un grupo retirado del menú no suma pendientes de otro grupo', () => {
    const tab = ADMIN_TABS.find(item => item.groupId)!
    const original = tab.groupId
    try {
      tab.groupId = 'retirado'
      render(<AdminShell counts={{ support: 3 }} email={null} theme="dark"><p>Panel</p></AdminShell>)
      expect(screen.getByRole('link', { name: 'Finanzas' })).not.toHaveTextContent('pendientes')
      expect(sumCounts({}, ['support'])).toBe(0)
    } finally {
      tab.groupId = original
    }
  })

  it('marca pestañas por grupo o por ruta y suma contadores', () => {
    const finance = ADMIN_TABS.find((tab) => tab.label === 'Finanzas')!
    expect(isTabActive(finance, '/admin/ganancias')).toBe(true)
    expect(isTabActive(finance, '/admin/tables')).toBe(false)
    expect(isTabActive(ADMIN_TABS[0], '/admin')).toBe(true)
    expect(sumCounts({ support: 2, alerts: 3 }, ['support', 'alerts', undefined, undefined])).toBe(5)
  })
})

describe('AdminNavList', () => {
  it('filtra sin distinguir tildes y avisa si no hay coincidencias', () => {
    const onNavigate = jest.fn()
    const { rerender } = render(<AdminNavList pathname="/admin/audit" counts={{ alerts: 2 }} filter="auditoria" onNavigate={onNavigate} />)
    const link = screen.getByRole('link', { name: 'Auditoría' })
    expect(link).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('link', { name: 'Inicio' })).not.toBeInTheDocument()
    link.addEventListener('click', event => event.preventDefault(), { once: true })
    fireEvent.click(link)
    expect(onNavigate).toHaveBeenCalled()

    rerender(<AdminNavList pathname="/admin" counts={{ alerts: 2 }} size="touch" />)
    expect(within(screen.getByRole('link', { name: /alertas de mesa/i })).getByText('2')).toBeInTheDocument()

    rerender(<AdminNavList pathname="/admin" counts={{}} filter="zzz" />)
    expect(screen.getByText(/ninguna sección coincide/i)).toBeInTheDocument()
  })
})

describe('ThemeSwitcher', () => {
  it('guarda la cookie y aplica el tema al layout', () => {
    const layout = document.createElement('div')
    layout.className = 'admin-layout'
    document.body.appendChild(layout)
    render(<ThemeSwitcher initialTheme="system" />)

    fireEvent.click(screen.getByRole('radio', { name: 'Oscuro' }))

    expect(screen.getByRole('radio', { name: 'Oscuro' })).toHaveAttribute('aria-checked', 'true')
    expect(layout.dataset.theme).toBe('dark')
    expect(document.cookie).toContain('admin_theme=dark')
    layout.remove()
  })
})

describe('AdminShell', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPathname.mockReturnValue('/admin/ledger')
  })

  it('pinta barra lateral, migas, pestañas del grupo y barra inferior con contadores', () => {
    render(
      <AdminShell counts={{ support: 4 }} email="admin@club.co" theme="dark" topActions={<span>push</span>}>
        <p>Contenido</p>
      </AdminShell>,
    )
    expect(screen.getByRole('main')).toHaveTextContent('Contenido')
    expect(screen.getByRole('navigation', { name: 'Migas de pan' })).toHaveTextContent('Finanzas')
    expect(screen.getByRole('navigation', { name: 'Finanzas' })).toBeInTheDocument()
    const tabBar = screen.getByRole('navigation', { name: 'Navegación principal' })
    expect(within(tabBar).getByRole('link', { name: /finanzas/i })).toHaveAttribute('aria-current', 'page')
    expect(within(tabBar).getByRole('link', { name: /finanzas/i })).toHaveAttribute('href', '/admin/ledger')
    expect(screen.queryByRole('link', {name: /depósitos|retiros/i})).not.toBeInTheDocument()
    expect(screen.getAllByText('push').length).toBeGreaterThan(0)
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('link', { name: /broadcast/i })).toHaveAttribute('href', '/admin/broadcast')
  })

  it('muestra volver en subrutas y oculta broadcast dentro de broadcast', () => {
    mockPathname.mockReturnValue('/admin/broadcast/history')
    render(<AdminShell counts={{}} email={null} theme="light"><p>x</p></AdminShell>)
    expect(screen.getByRole('link', { name: 'Volver' })).toHaveAttribute('href', '/admin/broadcast')
    const header = screen.getByRole('banner')
    expect(within(header).getAllByRole('link', { name: /broadcast/i }).every((link) => link.closest('nav'))).toBe(true)
  })

  it('abre el panel Más, atrapa el foco y se cierra con Escape, el fondo o deslizando', () => {
    mockPathname.mockReturnValue('/admin/audit')
    render(<AdminShell counts={{}} email="admin@club.co" theme="system"><p>x</p></AdminShell>)
    const more = screen.getByRole('button', { name: 'Más' })
    expect(more.className).toContain('text-adm-fg')

    fireEvent.click(more)
    const dialog = screen.getByRole('dialog', { name: 'Todas las secciones' })
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'ledger' } })
    expect(within(dialog).getByRole('link', { name: 'Ledger' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('link', { name: 'Mesas' })).not.toBeInTheDocument()

    const focusables = dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input')
    focusables[focusables.length - 1].focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(focusables[0]).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(focusables[focusables.length - 1]).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Todas las secciones' })).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')

    fireEvent.click(more)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar menú' }))
    expect(screen.queryByRole('dialog', { name: 'Todas las secciones' })).not.toBeInTheDocument()

    fireEvent.click(more)
    const handle = screen.getByTestId('admin-more-handle')
    handle.setPointerCapture = jest.fn()
    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientY: 100 }))
    expect(handle.setPointerCapture).toHaveBeenCalledTimes(1)
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientY: 130 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true }))
    expect(screen.getByRole('dialog', { name: 'Todas las secciones' })).toBeInTheDocument()
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientY: 300 }))
    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientY: 100 }))
    fireEvent(handle, new MouseEvent('pointermove', { bubbles: true, clientY: 300 }))
    fireEvent(handle, new MouseEvent('pointerup', { bubbles: true }))
    expect(screen.queryByRole('dialog', { name: 'Todas las secciones' })).not.toBeInTheDocument()
  })

  it('tolera una ruta pendiente y resume más de 99 avisos sin exponer un correo inexistente', () => {
    mockPathname.mockReturnValueOnce(null as never)
    render(<AdminShell counts={{ support: 100 }} email={null} theme="dark"><p>Inicio</p></AdminShell>)
    expect(screen.getAllByText('99+').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Administrador' }))
    expect(within(screen.getByRole('dialog', { name: 'Cuenta' })).getByText('Sesión admin')).toBeVisible()
  })

  it('deja escribir en el buscador y conserva el panel cuando no quedan destinos de foco', () => {
    render(<AdminShell counts={{}} email={null} theme="dark"><p>Inicio</p></AdminShell>)
    fireEvent.click(screen.getByRole('button', { name: 'Más' }))
    const dialog = screen.getByRole('dialog', { name: 'Todas las secciones' })
    const input = within(dialog).getByRole('searchbox')
    expect(fireEvent.keyDown(input, { key: 'l' })).toBe(true)
    const empty = jest.spyOn(dialog, 'querySelectorAll').mockReturnValue(document.createDocumentFragment().querySelectorAll('*'))
    try {
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(dialog).toBeVisible()
    } finally {
      empty.mockRestore()
    }
  })

  it('abre el menú de usuario, lo cierra fuera o con Escape y cierra sesión tras confirmar', async () => {
    mockPathname.mockReturnValue('/admin')
    const confirm = jest.spyOn(window, 'confirm')
    render(<AdminShell counts={{}} email="admin@club.co" theme="dark"><p>x</p></AdminShell>)
    const trigger = screen.getByRole('button', { name: /admin@club.co/i })

    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Cuenta' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Cuenta' })).not.toBeInTheDocument()

    fireEvent.click(trigger)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Cuenta' })).not.toBeInTheDocument()

    fireEvent.click(trigger)
    const menu = screen.getByRole('dialog', { name: 'Cuenta' })
    confirm.mockReturnValueOnce(false)
    fireEvent.click(within(menu).getByRole('button', { name: 'Cerrar sesión' }))
    expect(mockSignOut).not.toHaveBeenCalled()

    confirm.mockReturnValueOnce(true)
    await act(async () => {
      fireEvent.click(within(menu).getByRole('button', { name: 'Cerrar sesión' }))
    })
    expect(mockSignOut).toHaveBeenCalledWith('/login/admin')
    confirm.mockRestore()
  })
})
