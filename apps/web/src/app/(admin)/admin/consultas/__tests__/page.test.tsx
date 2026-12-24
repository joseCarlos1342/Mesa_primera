import { render, screen } from '@testing-library/react'
import ConsultasPage from '../page'
import { globalSearch } from '@/app/actions/admin-search'
import {
  listAdminIssueTickets,
  countAdminArchivedIssueTickets,
} from '@/app/actions/admin-issues'

jest.mock('@/app/actions/admin-search', () => ({
  globalSearch: jest.fn(),
}))
jest.mock('@/app/actions/admin-issues', () => ({
  listAdminIssueTickets: jest.fn(),
  countAdminArchivedIssueTickets: jest.fn(),
}))

const mockGlobalSearch = globalSearch as jest.MockedFunction<typeof globalSearch>
const mockListAdminIssueTickets = listAdminIssueTickets as jest.MockedFunction<typeof listAdminIssueTickets>
const mockCountArchived = countAdminArchivedIssueTickets as jest.MockedFunction<
  typeof countAdminArchivedIssueTickets
>

function makeTicket(overrides: Partial<{ id: string; status: 'open' | 'closed' | 'investigating' | 'resolved'; description: string }> = {}) {
  return {
    id: 'issue-1',
    user_id: 'user-1',
    category: 'table_error',
    status: 'open' as const,
    description: 'desc',
    transaction_reference: null,
    table_reference: null,
    occurred_at: '2026-07-12T10:00:00.000Z',
    resolution_notes: null,
    created_at: '2026-07-12T10:00:00.000Z',
    updated_at: '2026-07-12T10:00:00.000Z',
    ...overrides,
  }
}

describe('ConsultasPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockListAdminIssueTickets.mockResolvedValue({ data: [] })
    mockCountArchived.mockResolvedValue({ data: 0 })
  })

  it('distingue una denegación de lectura de una bandeja realmente vacía', async () => {
    mockListAdminIssueTickets.mockResolvedValueOnce({ error: 'Lectura denegada' })
    render(await ConsultasPage({ searchParams: Promise.resolve({ q: '' }) }))
    expect(screen.getByRole('alert')).toHaveTextContent('Lectura denegada')
    expect(screen.queryByText('No hay reclamos formales pendientes.')).not.toBeInTheDocument()
  })

  it('enlaza los resultados codificando la referencia completa del recurso', async () => {
    const rows = [
      ['dispute', 'disputes/abc%2F1'],
      ['replay', 'replays/abc%2F1'],
      ['game', 'ledger?q=abc%2F1'],
      ['incident', 'recovery?q=abc%2F1'],
      ['issue', 'consultas/abc%2F1'],
      ['help', 'alerts?request=abc%2F1'],
      ['table', 'tables#table-abc%2F1'],
      ['room', 'tables#table-ref%232', 'ref#2'],
      ['audit', 'audit?id=abc%2F1'],
      ['broadcast', 'broadcast/history?id=abc%2F1'],
      ['sanction', 'users?q=abc%2F1'],
      ['sanction', 'users?q=ref%232', 'ref#2'],
      ['incident', 'recovery?q=ref%232', 'ref#2'],
    ] as const
    mockGlobalSearch.mockResolvedValueOnce({ data: {
      query: 'abc', detected: { raw: 'abc', type: 'uuid', normalized: 'abc' },
      searched_at: '2026-05-25T10:00:00.000Z',
      matches: rows.map(([entity, , target_id], i) => ({
        entity, id: 'abc/1', target_id, label: 'Resultado ' + i, detail: '2026-99-99T00:00:00Z',
      })),
    } })
    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'abc' }) }))
    rows.forEach(([, path], i) => {
      expect(screen.getByText('Resultado ' + i).closest('a')).toHaveAttribute('href', '/admin/' + path)
    })
    expect(screen.getAllByText('2026-99-99T00:00:00Z')).toHaveLength(rows.length)
  })

  it('identifica el reporte de Beta 1 y conserva el enlace a su caso', async () => {
    mockListAdminIssueTickets.mockResolvedValueOnce({ data: [{ ...makeTicket(), category: 'beta_bug', id: 'caso-1' }] })
    render(await ConsultasPage({ searchParams: Promise.resolve({ q: '', beta: '1' }) }))
    expect(screen.getByText('Reporte de Beta 1').closest('a')).toHaveAttribute('href', '/admin/consultas/caso-1')
  })

  it('muestra guia de consulta cuando no hay query', async () => {
    render(await ConsultasPage({ searchParams: Promise.resolve({ q: '   ' }) }))

    expect(screen.getByRole('heading', { level: 1, name: 'Consultas e incidencias' })).toBeInTheDocument()
    expect(screen.getByText('Bandeja de reclamos')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Solo reportes de beta' })).toHaveAttribute('href', '/admin/consultas?beta=1')
    expect(screen.getByRole('searchbox', { name: 'Buscar en consultas globales' })).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: /buscar/i })
    expect(submit).toHaveAttribute('type', 'submit')
    expect(submit).toHaveAttribute('aria-label', 'Buscar')
    // El icono de lupa va dentro del botón
    expect(submit.querySelector('svg')).not.toBeNull()
    // El label visible "Buscar" está oculto en mobile y se muestra en >=sm
    const visibleLabel = submit.querySelector('span')
    expect(visibleLabel).not.toBeNull()
    expect(visibleLabel?.className ?? '').toMatch(/hidden/)
    expect(visibleLabel?.className ?? '').toMatch(/sm:inline/)
    expect(screen.getByText(/Busca por referencia/)).toBeInTheDocument()
    expect(screen.getByText('ledger')).toBeInTheDocument()
    expect(screen.getByText('replay')).toBeInTheDocument()
    expect(screen.getByText('user')).toBeInTheDocument()
    expect(mockGlobalSearch).not.toHaveBeenCalled()
  })

  it('consulta solo reportes de beta y permite volver a todos', async () => {
    render(await ConsultasPage({ searchParams: Promise.resolve({ beta: '1' }) }))
    expect(mockListAdminIssueTickets).toHaveBeenCalledWith(true)
    expect(screen.getByRole('link', { name: 'Todos los reclamos' })).toHaveAttribute('href', '/admin/consultas')
  })

  it('lista resultados, enlaces por entidad y CTA de disputa con evidencia', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'abc-123',
        detected: { raw: 'abc-123', type: 'uuid', normalized: 'abc-123' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [
          { entity: 'ledger', id: 'ledger-1', label: 'Movimiento inicial', detail: 'credit' },
          { entity: 'replay', id: 'replay-1', target_id: 'game-1', label: 'Partida auditada', detail: 'seed' },
          { entity: 'alert', id: 'alert-1', label: 'Alerta activa', detail: 'critical' },
        ],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: '  abc-123  ' }) }))

    expect(mockGlobalSearch).toHaveBeenCalledWith('abc-123')
    expect(screen.getByText('uuid')).toBeInTheDocument()
    expect(screen.getByText('3 coincidencias encontradas')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /ledger movimiento inicial credit ledger-1/i })).toHaveAttribute('href', '/admin/ledger?q=ledger-1')
    expect(screen.getByRole('link', { name: /replay partida auditada seed replay-1/i })).toHaveAttribute('href', '/admin/replays/game-1')
    expect(screen.getByRole('link', { name: /alert alerta activa critical alert-1/i })).toHaveAttribute('href', '/admin/server-log?id=alert-1')
    expect(screen.getByRole('link', { name: /abrir investigación/i })).toHaveAttribute('href', expect.stringContaining('/admin/disputes/new?q=abc-123'))
  })

  it('distingue los dos movimientos de TRF-1 y muestra la hora de Colombia', async () => {
    const detail = '2026-12-16T03:37:49.167679+00:00'
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'trf1',
        detected: { raw: 'trf1', type: 'reference', normalized: 'TRF-1' },
        searched_at: detail,
        matches: [
          { entity: 'ledger', id: 'debit', label: 'Transferencia enviada', display_reference: 'TRF-1', detail },
          { entity: 'ledger', id: 'credit', label: 'Transferencia recibida', display_reference: 'TRF-1', detail },
        ],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'trf1' }) }))

    expect(screen.getByRole('link', { name: /enviada .*22:37.*TRF-1/ })).toHaveAttribute('href', '/admin/ledger?q=debit')
    expect(screen.getByRole('link', { name: /recibida .*22:37.*TRF-1/ })).toHaveAttribute('href', '/admin/ledger?q=credit')
    expect(screen.queryByText(detail)).not.toBeInTheDocument()
  })

  it('muestra empty state cuando la busqueda no tiene coincidencias', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: { query: 'nadie', detected: { raw: 'nadie', type: 'unknown', normalized: 'nadie' }, searched_at: '2026-05-25T10:00:00.000Z', matches: [] },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'nadie' }) }))

    expect(screen.getByText('No se encontraron coincidencias para esta consulta.')).toBeInTheDocument()
  })

  it('muestra error de busqueda global', async () => {
    mockGlobalSearch.mockResolvedValue({ error: 'Indice no disponible' })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'abc' }) }))

    expect(screen.getByText('Indice no disponible')).toBeInTheDocument()
  })

  it('enlaza al ledger cuando el match es de tipo deposit', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'dep-1',
        detected: { raw: 'dep-1', type: 'uuid', normalized: 'dep-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'deposit', id: 'dep-1', label: 'Depósito', detail: 'pending' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'dep-1' }) }))

    expect(
      screen.getByRole('link', { name: /deposit.*dep-1/i }),
    ).toHaveAttribute('href', '/admin/ledger?q=dep-1')
  })

  it('enlaza al ledger cuando el match es de tipo withdrawal', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'wit-1',
        detected: { raw: 'wit-1', type: 'uuid', normalized: 'wit-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'withdrawal', id: 'wit-1', label: 'Retiro', detail: 'completed' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'wit-1' }) }))

    expect(
      screen.getByRole('link', { name: /withdrawal.*wit-1/i }),
    ).toHaveAttribute('href', '/admin/ledger?q=wit-1')
  })

  it('enlaza al usuario filtrado cuando el match es de tipo user', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'user-1',
        detected: { raw: 'user-1', type: 'uuid', normalized: 'user-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'user', id: 'user-1', label: 'Ana', detail: '@ana' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'user-1' }) }))

    expect(
      screen.getByRole('link', { name: /user.*user-1/i }),
    ).toHaveAttribute('href', '/admin/users?q=user-1')
  })

  it('enlaza al ticket seleccionado cuando el match es de tipo ticket', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'tick-1',
        detected: { raw: 'tick-1', type: 'uuid', normalized: 'tick-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'ticket', id: 'tick-1', label: 'Ticket', detail: 'open' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'tick-1' }) }))

    expect(
      screen.getByRole('link', { name: /ticket.*tick-1/i }),
    ).toHaveAttribute('href', '/admin/support?ticket=tick-1')
  })

  it('renderiza el fallback "#" con color gris cuando el match es de una entidad desconocida', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'x-1',
        detected: { raw: 'x-1', type: 'uuid', normalized: 'x-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'unknown_entity' as never, id: 'x-1', label: 'X', detail: 'y' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'x-1' }) }))

    const link = screen.getByRole('link', { name: /unknown_entity/i })
    expect(link).toHaveAttribute('href', '#')
  })

  it('muestra "1 coincidencia encontrada" en singular cuando hay exactamente un match', async () => {
    mockGlobalSearch.mockResolvedValue({
      data: {
        query: 'one-1',
        detected: { raw: 'one-1', type: 'uuid', normalized: 'one-1' },
        searched_at: '2026-05-25T10:00:00.000Z',
        matches: [{ entity: 'ledger', id: 'one-1', label: 'Solo', detail: 'x' }],
      },
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({ q: 'one-1' }) }))

    expect(screen.getByText('1 coincidencia encontrada')).toBeInTheDocument()
  })

  it('la bandeja principal solo lista tickets con status "open"', async () => {
    mockListAdminIssueTickets.mockResolvedValue({
      data: [
        makeTicket({ id: 'open-1', status: 'open', description: 'pendiente uno' }),
        makeTicket({ id: 'closed-1', status: 'closed', description: 'cerrado no debe verse' }),
        makeTicket({ id: 'resolved-1', status: 'resolved', description: 'resuelto no debe verse' }),
        makeTicket({ id: 'investigating-1', status: 'investigating', description: 'investigando no debe verse' }),
        makeTicket({ id: 'open-2', status: 'open', description: 'pendiente dos' }),
      ],
    })

    render(await ConsultasPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByText('pendiente uno')).toBeInTheDocument()
    expect(screen.getByText('pendiente dos')).toBeInTheDocument()
    expect(screen.queryByText('cerrado no debe verse')).not.toBeInTheDocument()
    expect(screen.queryByText('resuelto no debe verse')).not.toBeInTheDocument()
    expect(screen.queryByText('investigando no debe verse')).not.toBeInTheDocument()
  })

  it('muestra el acceso "Archivo (N)" con el contador de archivadas', async () => {
    mockCountArchived.mockResolvedValue({ data: 3 })

    render(await ConsultasPage({ searchParams: Promise.resolve({}) }))

    // Un único acceso al archivo junto al título de la bandeja, visible en todos los tamaños.
    const links = screen.getAllByRole('link', { name: /archivo \(3\)/i })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/admin/consultas/archive')
  })

  it('oculta el link al archivo cuando no hay consultas archivadas', async () => {
    mockCountArchived.mockResolvedValue({ data: 0 })

    render(await ConsultasPage({ searchParams: Promise.resolve({}) }))

    expect(screen.queryByRole('link', { name: /ver archivo/i })).not.toBeInTheDocument()
  })

  it('muestra error del contador de archivadas de forma resiliente', async () => {
    mockCountArchived.mockResolvedValue({ error: 'fallo' })

    render(await ConsultasPage({ searchParams: Promise.resolve({}) }))

    expect(screen.queryByRole('link', { name: /ver archivo/i })).not.toBeInTheDocument()
  })
})
