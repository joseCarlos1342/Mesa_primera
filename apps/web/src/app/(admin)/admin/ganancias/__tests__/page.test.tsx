import { render, screen } from '@testing-library/react'
import GananciasPage from '../page'
import { getAdminRakeData, type RakeEntry } from '@/app/actions/admin-rake'

jest.mock('@/app/actions/admin-rake', () => ({
  getAdminRakeData: jest.fn(),
}))

jest.mock('@/app/actions/admin-dashboard-metrics', () => ({
  getAdminDashboardMetrics: jest.fn().mockResolvedValue({
    ok: true,
    metrics: { series: [{ day: '2026-05-24', rake: 100, volume: 0, games: 0, signups: 0 }, { day: '2026-05-25', rake: 300, volume: 0, games: 0, signups: 0 }] },
  }),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...props}>{children}</a>,
}))

jest.mock('@/components/admin/ResponsiveDataView', () => ({
  ResponsiveDataView: ({ columns, data, emptyMessage, header, footer, renderCard, keyExtractor }: {
    columns: Array<{ key: string; header: string; render?: (entry: RakeEntry) => React.ReactNode }>
    data: RakeEntry[]
    emptyMessage: string
    header: React.ReactNode
    footer?: React.ReactNode
    renderCard: (entry: RakeEntry) => React.ReactNode
    keyExtractor: (entry: RakeEntry) => string
  }) => (
    <div data-testid="rake-data-view">
      {header}
      {data.length === 0 ? <p>{emptyMessage}</p> : null}
      {data.map((entry) => (
        <article key={keyExtractor(entry)}>
          {columns.map((column) => (
            <section key={column.key} aria-label={column.header}>{column.render?.(entry)}</section>
          ))}
          <div data-testid={`rake-card-${entry.id}`}>{renderCard(entry)}</div>
        </article>
      ))}
      {footer}
    </div>
  ),
}))

const mockGetAdminRakeData = getAdminRakeData as jest.MockedFunction<typeof getAdminRakeData>

describe('GananciasPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('preserva el historial al fallar la serie diaria y usa la primera página por defecto', async () => {
    const { getAdminDashboardMetrics } = jest.requireMock('@/app/actions/admin-dashboard-metrics')
    getAdminDashboardMetrics.mockRejectedValueOnce(new Error('serie no disponible'))
    mockGetAdminRakeData.mockResolvedValueOnce({
      entries: [{
        id: 'rake-3', user_id: 'u1', game_id: 'game-1', table_id: 'table-1', amount_cents: 50,
        metadata: {}, created_at: '2026-05-25T10:00:00.000Z', winner_username: 'Ana', win_amount: 950,
      }],
      totalCount: 1, stats: { totalRake: 50, totalRake24h: 50, totalRake7d: 50, rakeCount: 1 },
    })
    render(await GananciasPage({ searchParams: Promise.resolve({}) }))
    expect(mockGetAdminRakeData).toHaveBeenCalledWith(1, 50)
    expect(screen.queryByText('Rake diario')).not.toBeInTheDocument()
    expect(screen.getByText('Partida game-1')).toBeVisible()
    expect(screen.getByTitle('game-1')).toHaveTextContent('game-1')
  })

  it('renderiza estadisticas, comisiones y paginacion', async () => {
    mockGetAdminRakeData.mockResolvedValue({
      entries: [
        { id: 'rake-1', user_id: 'u1', game_id: 'game-1', game_reference: 'MAN-1', table_id: 'table-1', amount_cents: 50000, metadata: {}, created_at: '2026-05-25T10:00:00.000Z', winner_username: 'Ana', win_amount: 950000 },
        { id: 'rake-2', user_id: 'u2', game_id: null, table_id: null, amount_cents: 25000, metadata: {}, created_at: '2026-05-25T11:00:00.000Z', winner_username: 'Beto', win_amount: 0 },
      ],
      totalCount: 75,
      stats: { totalRake: 75000, totalRake24h: 50000, totalRake7d: 75000, rakeCount: 75 },
    })

    render(await GananciasPage({ searchParams: Promise.resolve({ page: '2' }) }))

    expect(mockGetAdminRakeData).toHaveBeenCalledWith(2, 50)
    expect(screen.getByRole('heading', { level: 1, name: 'Ganancias' })).toBeInTheDocument()
    expect(screen.getByText('Total acumulado')).toBeInTheDocument()
    expect(screen.getByText('Historial de comisiones')).toBeInTheDocument()
    expect(screen.getAllByText('Ana')).toHaveLength(2)
    expect(screen.getByTitle('game-1')).toHaveTextContent('MAN-1')
    expect(screen.getByText('Partida MAN-1')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /rake diario: 2 puntos/i })).toBeInTheDocument()
    expect(screen.getAllByText((_, node) => node?.textContent === '500 fichas').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Página 2 de 2 (75 registros)')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /anterior/i })).toHaveAttribute('href', '/admin/ganancias?page=1')
    expect(screen.queryByRole('link', { name: /siguiente/i })).not.toBeInTheDocument()
  })

  it('normaliza pagina invalida y muestra empty state sin paginacion', async () => {
    mockGetAdminRakeData.mockResolvedValue({
      entries: [],
      totalCount: 0,
      stats: { totalRake: 0, totalRake24h: 0, totalRake7d: 0, rakeCount: 0 },
    })

    render(await GananciasPage({ searchParams: Promise.resolve({ page: 'nope' }) }))

    expect(mockGetAdminRakeData).toHaveBeenCalledWith(1, 50)
    expect(screen.getByText('No hay ganancias registradas aún.')).toBeInTheDocument()
    expect(screen.queryByText(/Página/)).not.toBeInTheDocument()
  })
})
