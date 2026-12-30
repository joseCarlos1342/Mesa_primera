import { render, screen } from '@testing-library/react'
import AdminUsersPage, { dynamic, revalidate } from '../page'
import { getUsersList, type AdminUserView } from '@/app/actions/admin-users'

jest.mock('@/app/actions/admin-broadcast', () => ({ sendPlayerNotice: jest.fn() }))

jest.mock('@/app/actions/admin-users', () => ({
  getUsersList: jest.fn(),
}))

jest.mock('@/components/admin/UserSearch', () => ({
  UserSearch: () => <input aria-label="Buscar usuarios" />,
}))

jest.mock('@/components/admin/UserBalanceControl', () => ({
  UserBalanceControl: ({ userName, layout }: { userName: string; layout?: string }) => <button>Ajustar {userName} {layout ?? 'desktop'}</button>,
}))

jest.mock('@/components/admin/UserBanControl', () => ({
  UserBanControl: ({ userName, isBanned, layout }: { userName: string; isBanned: boolean; layout?: string }) => (
    <button>{isBanned ? 'Revisar' : 'Banear'} {userName} {layout ?? 'desktop'}</button>
  ),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...props}>{children}</a>,
}))

jest.mock('@/components/admin/ResponsiveDataView', () => ({
  ResponsiveDataView: ({ columns, data, emptyMessage, renderCard, rowClassName, keyExtractor }: {
    columns: Array<{ header: string; render: (row: Record<string, unknown>) => React.ReactNode }>
    data: Array<Record<string, unknown>>
    emptyMessage: string
    renderCard: (row: Record<string, unknown>) => React.ReactNode
    rowClassName: (row: Record<string, unknown>) => string
    keyExtractor: (row: Record<string, unknown>) => string
  }) => (
    <div data-testid="responsive-data-view">
      {data.length === 0 ? <p>{emptyMessage}</p> : data.map((row) => (
        <article key={keyExtractor(row)} data-row-class={rowClassName(row)}>
          {columns.map((column) => <section key={column.header}>{column.render(row)}</section>)}
          <div data-testid={`card-${keyExtractor(row)}`}>{renderCard(row)}</div>
        </article>
      ))}
    </div>
  ),
}))

const mockGetUsersList = getUsersList as jest.MockedFunction<typeof getUsersList>

const users: AdminUserView[] = [
  {
    id: 'user-11111111', display_reference: 'J-1',
    display_name: 'Ana Mesa',
    username: 'ana',
    phone: '300123',
    role: 'player',
    balance_cents: 150000,
    is_banned: false,
    ban_reason: null,
    created_at: '2026-05-25T09:00:00.000Z',
    sharesDevice: true,
    games_played: 7,
  },
  {
    id: 'user-22222222',
    display_name: 'Beto Bloqueado',
    username: 'beto',
    phone: '301456',
    role: 'player',
    balance_cents: 0,
    is_banned: true,
    ban_reason: 'Fraude',
    created_at: '2026-05-24T09:00:00.000Z',
    sharesDevice: true,
    games_played: 0,
  },
  {
    id: 'admin-33333333',
    display_name: 'Admin Uno',
    username: 'admin',
    phone: '',
    role: 'admin',
    balance_cents: 999000,
    is_banned: false,
    ban_reason: null,
    created_at: '2026-05-23T09:00:00.000Z',
    sharesDevice: false,
    games_played: 0,
  },
]

describe('AdminUsersPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetUsersList.mockResolvedValue({ items: users, more: false })
  })

  it('distingue un saldo ausente de cero y una sanción sin motivo', async () => {
    const rows = [
      { ...users[0]!, username: '', sharesDevice: false, balance_cents: null, created_at: null },
      { ...users[1]!, username: '', sharesDevice: false, ban_reason: null },
    ]
    mockGetUsersList.mockResolvedValueOnce({ items: rows, more: false })
    const view = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getAllByRole('button', { name: 'Mensaje para Ana Mesa' })).toHaveLength(2)
    expect(screen.getAllByText('Sancionado')).toHaveLength(2)
    expect(screen.queryByText('"Fraude"')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ajustar Ana Mesa/ })).toBeNull()
    expect(screen.getAllByText('Sin saldo verificado')).toHaveLength(2)
    mockGetUsersList.mockResolvedValueOnce({ items: [], more: false })
    view.rerender(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'fraud' }) }))
    expect(screen.getByText('Ningún usuario coincide')).toBeVisible()
  })

  it('indica un fallo del directorio si la acción rechaza sin mensaje', async () => {
    mockGetUsersList.mockRejectedValueOnce(null)
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('No se pudo cargar el directorio')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Volver al directorio' })).toHaveAttribute('href', '/admin/users')
    expect(screen.queryByText('Ningún usuario coincide')).not.toBeInTheDocument()
  })

  it('fuerza render dinamico sin cache', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
  })

  it('renderiza directorio, señal de dispositivo compartido y controles de moderacion', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
    expect(screen.getAllByText('J-1 · 300123').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Buscar usuarios')).toBeInTheDocument()
    expect(screen.getAllByText('Uso compartido')).toHaveLength(4)
    expect(screen.queryByText(/sospechosa/i)).toBeNull()
    expect(screen.getByRole('link', { name: 'Dispositivo compartido' })).toHaveAttribute('href', '/admin/users?device=shared')
  })

  it('el titulo permite wrap para no desbordar el viewport en mobile', async () => {
    const { container } = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    const heading = container.querySelector('h1') as HTMLElement
    expect(heading).not.toBeNull()
    // El heading debe tener min-w-0 o flex-wrap para permitir que el texto baje
    // de línea en lugar de sobresalir.
    const hasMinW0 = heading.className.includes('min-w-0') ||
      heading.parentElement?.className.includes('min-w-0')
    const hasWrap = heading.className.includes('flex-wrap') ||
      heading.parentElement?.className.includes('flex-wrap')
    const hasBreak = heading.className.includes('break-words') ||
      heading.className.includes('break-all') ||
      heading.parentElement?.className.includes('break-words')
    expect(hasMinW0 || hasWrap || hasBreak).toBe(true)
    expect(screen.getAllByText('Sancionado')).toHaveLength(2)
    expect(screen.getAllByText('Admin')).toHaveLength(2)
    expect(screen.getByRole('button', { name: /Ajustar Ana Mesa desktop/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Banear Ana Mesa mobile-split/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ajustar Admin Uno/ })).not.toBeInTheDocument()
  })

  it('filtra por busqueda textual y muestra empty state', async () => {
    mockGetUsersList.mockResolvedValueOnce({ items: [], more: false })
    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'no-existe' }) }))

    expect(screen.getByText('Ningún usuario coincide')).toBeInTheDocument()
  })

  it('mantiene los enlaces anteriores sin tratar la señal como prueba de fraude', async () => {
    mockGetUsersList.mockResolvedValueOnce({ items: users.slice(0, 2), more: false })
    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'fraud' }) }))

    expect(mockGetUsersList).toHaveBeenCalledWith({ query: '', sharedOnly: true })
    expect(screen.getByText(/últimos 30 días/i)).toBeVisible()
    expect(screen.getAllByText('Ana Mesa')).toHaveLength(2)
    expect(screen.getAllByText('Beto Bloqueado')).toHaveLength(2)
    expect(screen.queryByText('Admin Uno')).not.toBeInTheDocument()
  })

  it.each(['2026-05-18T10:00:00.123456+00:00', null])('conserva búsqueda y filtro al paginar con fecha %s', async stamp => {
    const id = '89000000-0000-4000-8000-000000000002'
    const search = { q: 'Ana & Beto', device: 'shared' }
    mockGetUsersList.mockResolvedValueOnce({ items: [{ ...users[0]!, id, created_at: stamp }], more: true })
    const view = render(await AdminUsersPage({ searchParams: Promise.resolve(search) }))
    const next = new URL(screen.getByRole('link', { name: 'Siguiente' }).getAttribute('href')!, 'https://example.invalid')
    expect(next.searchParams.get('q')).toBe(search.q)
    expect(next.searchParams.get('device')).toBe('shared')
    expect(next.searchParams.get('at')).toBe(stamp)
    expect(next.searchParams.get('before')).toBe(id)
    view.rerender(await AdminUsersPage({ searchParams: Promise.resolve(Object.fromEntries(next.searchParams)) }))
    expect(mockGetUsersList).toHaveBeenLastCalledWith({
      query: search.q, sharedOnly: true, before: { id, created_at: stamp },
    })
    expect(screen.getByRole('link', { name: 'Primera página' }).getAttribute('href')).not.toContain('before')
    expect(screen.queryByRole('link', { name: 'Siguiente' })).toBeNull()
  })

  it('explica que hace falta 2FA en lugar de romper la página', async () => {
    jest.mocked(getUsersList).mockRejectedValueOnce(new Error('Se requiere autenticación multifactor'))
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText('Verifica tu 2FA para ver los usuarios')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Verificar código' })).toHaveAttribute('href', '/login/admin/mfa')
  })

  it('muestra el error genérico de carga', async () => {
    jest.mocked(getUsersList).mockRejectedValueOnce(new Error('timeout'))
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText('No se pudo cargar el directorio')).toBeInTheDocument()
    expect(screen.queryByText('timeout')).not.toBeInTheDocument()
  })
})
