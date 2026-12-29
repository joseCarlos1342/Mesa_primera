import { render, screen } from '@testing-library/react'
import AdminUsersPage, { dynamic, revalidate } from '../page'
import { getUsersList } from '@/app/actions/admin-users'

jest.mock('@/app/actions/admin-broadcast', () => ({ sendPlayerNotice: jest.fn() }))

jest.mock('@/app/actions/admin-users', () => ({
  getUsersList: jest.fn(),
}))

jest.mock('@/components/admin/UserSearch', () => ({
  UserSearch: () => <input aria-label="Buscar usuarios" />,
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

const users = [
  {
    id: 'user-11111111',
    display_name: 'Ana Mesa',
    username: 'ana',
    phone: '300123',
    role: 'player',
    balance_cents: 150000,
    is_banned: false,
    ban_reason: null,
    banned_at: null,
    created_at: '2026-05-25T09:00:00.000Z',
    last_login: '2026-05-25T10:00:00.000Z',
    sharesDevice: true,
    stats: { games_played: 7, games_won: 3 },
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
    banned_at: '2026-05-25T09:30:00.000Z',
    created_at: '2026-05-24T09:00:00.000Z',
    last_login: '',
    sharesDevice: true,
    stats: undefined,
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
    banned_at: null,
    created_at: '2026-05-23T09:00:00.000Z',
    last_login: '',
    sharesDevice: false,
    stats: { games_played: 0, games_won: 0 },
  },
]

describe('AdminUsersPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetUsersList.mockResolvedValue(users)
  })

  it('pagina después de filtrar, conserva la búsqueda y revisa dispositivos entre páginas', async () => {
    const records = Array.from({ length: 21 }, (_, i) => ({
      ...users[0], id: 'ref-' + i, display_name: 'Ana & Luis ' + i,
      sharesDevice: i === 0 || i === 20,
    }))
    mockGetUsersList.mockResolvedValue([users[2], ...records])
    const q = 'ana & luis'
    const view = render(await AdminUsersPage({ searchParams: Promise.resolve({ q }) }))
    expect(screen.getAllByRole('article')).toHaveLength(20)
    expect(screen.queryByText('Ana & Luis 20')).toBeNull()
    expect(screen.getByRole('link', { name: 'Siguiente' })).toHaveAttribute('href', '/admin/users?q=ana+%26+luis&pagina=2')
    view.rerender(await AdminUsersPage({ searchParams: Promise.resolve({ q, pagina: '2' }) }))
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getAllByText('Ana & Luis 20')).toHaveLength(2)
    expect(screen.getAllByText('Dispositivo compartido')).toHaveLength(3)
    expect(screen.getByRole('link', { name: 'Anterior' })).toHaveAttribute('href', '/admin/users?q=ana+%26+luis')
    view.rerender(await AdminUsersPage({ searchParams: Promise.resolve({ pagina: '3' }) }))
    expect(screen.getByRole('link', { name: 'Primera página' })).toHaveAttribute('href', '/admin/users')
  })

  it('no asocia dispositivos sin huella y distingue una sanción sin motivo', async () => {
    const rows = [
      { ...users[0]!, username: '', sharesDevice: false },
      { ...users[1]!, username: '', sharesDevice: false, ban_reason: null },
    ]
    mockGetUsersList.mockResolvedValue(rows as unknown as Awaited<ReturnType<typeof getUsersList>>)
    const view = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getAllByRole('button', { name: 'Mensaje para Ana Mesa' })).toHaveLength(2)
    expect(screen.getAllByText('Sancionado')).toHaveLength(2)
    expect(screen.queryByText('"Fraude"')).not.toBeInTheDocument()
    view.rerender(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'fraud' }) }))
    expect(screen.getByText('Ningún usuario coincide')).toBeVisible()
  })

  it('indica un fallo del directorio si la acción rechaza sin mensaje', async () => {
    mockGetUsersList.mockRejectedValueOnce(null)
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('No se pudo cargar el directorio')).toBeVisible()
    expect(screen.getByText('Error desconocido')).toBeVisible()
    expect(screen.queryByText('Ningún usuario coincide')).not.toBeInTheDocument()
  })

  it('busca el código exacto y muestra el teléfono correspondiente', async () => {
    const rows = [{ ...users[0]!, display_reference: 'J-57' }, { ...users[1]!, display_reference: 'J-570' }]
    mockGetUsersList.mockResolvedValueOnce(rows)
    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'j57' }) }))
    expect(screen.getAllByText('J-57 · 300123')).toHaveLength(2)
    expect(screen.queryByText('Beto Bloqueado')).not.toBeInTheDocument()
  })

  it('fuerza render dinamico sin cache', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
  })

  it('renderiza directorio, fraude por dispositivo compartido y controles de moderacion', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
    expect(screen.getByLabelText('Buscar usuarios')).toBeInTheDocument()
    expect(screen.getAllByText('Dispositivo compartido')).toHaveLength(3)
    expect(screen.getByRole('link', { name: 'Dispositivo compartido' })).toHaveAttribute('href', '/admin/users?q=fraud')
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
    expect(screen.queryByRole('button', { name: /Ajustar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Banear Ana Mesa mobile-split/ })).toBeInTheDocument()
    expect(screen.getAllByText('1.500 fichas')).toHaveLength(2)
  })

  it('filtra por busqueda textual y muestra empty state', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'no-existe' }) }))

    expect(screen.getByText('Ningún usuario coincide')).toBeInTheDocument()
  })

  it('filtra posibles fraudes por huella compartida', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'fraud' }) }))

    expect(screen.getAllByText('Ana Mesa')).toHaveLength(2)
    expect(screen.getAllByText('Beto Bloqueado')).toHaveLength(2)
    expect(screen.queryByText('Admin Uno')).not.toBeInTheDocument()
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
    expect(screen.getByText('timeout')).toBeInTheDocument()
  })
})
