import { render, screen } from '@testing-library/react'
import AdminReplayDetailPage from '../page'
import { getAdminReplayDetail } from '@/app/actions/replays'
import type { ReplayDetail, ReplayLedgerEntry } from '@/app/actions/replays'

jest.mock('@/app/actions/replays', () => ({
  getAdminReplayDetail: jest.fn(),
}))

jest.mock('@/components/replay/ReplayController', () => ({
  ReplayController: ({ frames }: { frames: unknown[] }) => <div data-testid="replay-controller">frames={frames.length}</div>,
}))

jest.mock('@/components/admin/ResponsiveDataView', () => ({
  ResponsiveDataView: ({ columns, data, emptyMessage, header, keyExtractor, renderCard }: {
    columns: Array<{ key: string; header: string; render?: (entry: ReplayLedgerEntry) => React.ReactNode }>
    data: ReplayLedgerEntry[]
    emptyMessage: string
    header: React.ReactNode
    keyExtractor: (entry: ReplayLedgerEntry) => string
    renderCard: (entry: ReplayLedgerEntry) => React.ReactNode
  }) => (
    <div data-testid="replay-ledger-view">
      {header}
      {data.length === 0 ? <p>{emptyMessage}</p> : null}
      {data.map((entry) => (
        <article key={keyExtractor(entry)}>
          {columns.map((column) => (
            <section key={column.key} aria-label={column.header}>{column.render?.(entry)}</section>
          ))}
          <div data-testid={`ledger-card-${entry.id}`}>{renderCard(entry)}</div>
        </article>
      ))}
    </div>
  ),
}))

const mockGetAdminReplayDetail = getAdminReplayDetail as jest.MockedFunction<typeof getAdminReplayDetail>

const replay: ReplayDetail = {
  id: 'row-1',
  game_id: 'game-1234567890abcdef',
  created_at: '2026-05-25T10:00:00.000Z',
  players: [{ userId: 'u1', nickname: 'Ana' }, { userId: 'u2', nickname: 'Beto' }],
  timeline: [{ type: 'start' }],
  admin_timeline: [{ type: 'admin-start' }, { type: 'admin-end' }],
  pot_breakdown: { totalPot: 1500000, mainPot: 1000000, piquePot: 500000, rake: 50000, potRake: 30000, piqueRake: 20000 },
  final_hands: {
    u1: { nickname: 'Ana', handType: 'Primera', cards: '1O,7C' },
    u2: { nickname: 'Beto', handType: 'Pares', cards: '2O,' },
  },
  rng_seed: 'abcdef1234567890abcdef1234567890',
  version: 2,
  frames: [{ frame: 1 }, { frame: 2 }],
}

const ledger: ReplayLedgerEntry[] = [
  { id: 'entry-1', user_id: 'u1', type: 'win', direction: 'credit', amount_cents: 200000, balance_after_cents: 6000000, description: null, metadata: {}, created_at: '2026-05-25T10:01:00.000Z' },
  { id: 'entry-2', user_id: 'u2', type: 'bet', direction: 'debit', amount_cents: 100000, balance_after_cents: 4900000, description: null, metadata: {}, created_at: '2026-05-25T10:02:00.000Z' },
  { id: 'entry-3', display_reference: 'MAN-2/3', user_id: 'vault', type: 'rake', direction: 'credit', amount_cents: 50000, balance_after_cents: 50000, description: null, metadata: {}, created_at: '2026-05-25T10:03:00.000Z' },
  { id: 'entry-4', user_id: 'unknown-user-123456', type: 'refund', direction: 'debit', amount_cents: 25000, balance_after_cents: 25000, description: null, metadata: {}, created_at: '2026-05-25T10:04:00.000Z' },
]

describe('AdminReplayDetailPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('renderiza replay v2 con resumen, manos finales, controlador y ledger', async () => {
    mockGetAdminReplayDetail.mockResolvedValue({ replay, ledger })

    render(await AdminReplayDetailPage({ params: Promise.resolve({ gameId: replay.game_id }) }))

    expect(mockGetAdminReplayDetail).toHaveBeenCalledWith(replay.game_id)
    expect(screen.getByRole('heading', { name: /auditoría de partida/i })).toBeInTheDocument()
    // El enlace "Volver a Repeticiones" del header se ha eliminado; solo debe aparecer
    // en el fallback de "Repetición no encontrada".
    expect(screen.queryByRole('link', { name: /volver a repeticiones/i })).not.toBeInTheDocument()
    expect(screen.getByText('MODO ADMIN')).toBeInTheDocument()
    expect(screen.getByText((text) => text.includes('ID:') && text.includes('game-1234567'))).toBeInTheDocument()
    expect(screen.getByText('Jugadores')).toBeInTheDocument()
    expect(screen.getAllByText('Ana').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Primera')).toBeInTheDocument()
    expect(screen.getByText('1O')).toBeInTheDocument()
    expect(screen.getByTestId('replay-controller')).toHaveTextContent('frames=2')
    expect(screen.getByText('Registros del Ledger (4)')).toBeInTheDocument()
    expect(screen.getAllByText('win')).toHaveLength(2)
    expect(screen.getAllByText('bet')).toHaveLength(2)
    expect(screen.getAllByText('rake')).toHaveLength(2)
    expect(screen.getAllByText('refund')).toHaveLength(2)
    expect(screen.getAllByText('MAN-2/3 · vault')).toHaveLength(2)
    expect(screen.getAllByText('unknown-')).toHaveLength(2)
  })

  it.each([
    [1, 'grid-cols-1'],
    [3, 'grid-cols-1 sm:grid-cols-3'],
    [4, 'grid-cols-2 lg:grid-cols-4'],
    [6, 'grid-cols-2 sm:grid-cols-3'],
    [7, 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'],
  ])('ajusta la grilla de manos finales para %i jugadores', async (count, expectedClass) => {
    const finalHands = Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `u${index + 1}`,
        { nickname: `Jugador ${index + 1}`, handType: 'Alta', cards: '1O' },
      ]),
    )

    mockGetAdminReplayDetail.mockResolvedValue({
      replay: { ...replay, final_hands: finalHands },
      ledger: [],
    })

    render(await AdminReplayDetailPage({ params: Promise.resolve({ gameId: replay.game_id }) }))

    const grid = screen.getByText('Manos Finales').closest('.rounded-xl')?.querySelector('.grid')
    expect(grid).toHaveClass(...expectedClass.split(' '))
  })

  it('recupera movimientos de una partida antigua sin reconstruir manos o eventos inexistentes', async () => {
    const legacy = { ...replay, version: 1, frames: [], admin_timeline: null,
      players: null, timeline: null, final_hands: null, pot_breakdown: null }
    mockGetAdminReplayDetail.mockResolvedValue({
      replay: legacy as unknown as ReplayDetail,
      ledger: [{ ...ledger[0]!, user_id: 'jugador-123456' }],
    })
    render(await AdminReplayDetailPage({ params: Promise.resolve({ gameId: replay.game_id }) }))
    expect(screen.getAllByText('jugador-')).toHaveLength(2)
    expect(screen.getByText('Eventos').parentElement?.nextElementSibling?.querySelector('p')).toHaveTextContent(/^0$/)
    expect(screen.queryByText('Manos Finales')).not.toBeInTheDocument()
    expect(screen.queryByTestId('replay-controller')).not.toBeInTheDocument()
  })

  it('muestra legacy y empty state de ledger cuando no hay frames ni movimientos', async () => {
    mockGetAdminReplayDetail.mockResolvedValue({
      replay: { ...replay, version: 1, frames: [], admin_timeline: null, final_hands: {}, pot_breakdown: {}, players: [], timeline: [] },
      ledger: [],
    })

    render(await AdminReplayDetailPage({ params: Promise.resolve({ gameId: replay.game_id }) }))

    expect(screen.getByText(/versión 1 \(legacy\)/i)).toBeInTheDocument()
    expect(screen.getByText('Sin registros financieros para esta partida.')).toBeInTheDocument()
    expect(screen.queryByTestId('replay-controller')).not.toBeInTheDocument()
  })

  it('muestra estado no encontrado si no existe replay', async () => {
    mockGetAdminReplayDetail.mockResolvedValue({ replay: null, ledger: [] })

    render(await AdminReplayDetailPage({ params: Promise.resolve({ gameId: 'missing' }) }))

    expect(screen.getByText('Repetición no encontrada')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Volver a Repeticiones' })).toHaveAttribute('href', '/admin/replays')
  })
})
