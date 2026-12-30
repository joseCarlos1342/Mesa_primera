import { render, screen } from '@testing-library/react'
import AdminAuditPage, { dynamic, revalidate } from '../page'
import { getAuditLog } from '@/app/actions/admin-audit'

jest.mock('@/components/admin/AuditFilters', () => ({ AuditFilters: () => <div>Filtros</div> }))

jest.mock('@/app/actions/admin-audit', () => ({
  getAuditLog: jest.fn(),
}))

type AuditEntry = {
  display_reference?: string
  id: string
  created_at: string
  admin_id: string | null
  admin?: { display_name: string } | null
  actor_kind?: string | null
  actor_label?: string | null
  action: string
  target_type?: string | null
  target_id?: string | null
  details?: Record<string, unknown> | null
}

jest.mock('@/components/admin/ResponsiveDataView', () => ({
  ResponsiveDataView: ({ columns, data, emptyMessage, keyExtractor, renderCard }: {
    columns: Array<{ key: string; header: string; render?: (entry: AuditEntry) => React.ReactNode }>
    data: AuditEntry[]
    emptyMessage: string
    keyExtractor: (entry: AuditEntry) => string
    renderCard: (entry: AuditEntry) => React.ReactNode
  }) => (
    <div data-testid="audit-data-view">
      {data.length === 0 ? <p>{emptyMessage}</p> : null}
      {data.map((entry) => (
        <article key={keyExtractor(entry)}>
          {columns.map((column) => (
            <section key={column.key} aria-label={column.header}>{column.render?.(entry)}</section>
          ))}
          <div data-testid={`audit-card-${entry.id}`}>{renderCard(entry)}</div>
        </article>
      ))}
    </div>
  ),
}))

const mockGetAuditLog = getAuditLog as jest.MockedFunction<typeof getAuditLog>

describe('AdminAuditPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('fuerza render dinamico sin cache', () => {
    expect(dynamic).toBe('force-dynamic')
    expect(revalidate).toBe(0)
  })

  it('distingue una cancelación confirmada de una orden rechazada', async () => {
    mockGetAuditLog.mockResolvedValue([{
      id: 'partial', display_reference: 'AUD-2', created_at: '2026-12-15T12:00:00Z', admin_id: 'actor', actor_kind: 'admin',
      actor_label: null, action: 'room_command_unconfirmed', target_type: 'room', target_id: 'mesa',
      details: { action: 'close', gameId: 'mano', roomId: 'mesa', commandId: 'orden-2', outcome: 'hand_cancelled' },
      context: 'tables', before_state: null, after_state: null, ip_address: null,
    }])
    render(await AdminAuditPage({ searchParams: Promise.resolve({ id: 'partial' }) }))
    expect(mockGetAuditLog).toHaveBeenCalledWith(expect.objectContaining({ id: 'partial', limit: 1 }))
    expect(screen.getAllByText(/AUD-2 ·/)).toHaveLength(2)
    expect(screen.getByTestId('audit-card-partial')).toHaveTextContent('Mano cancelada')
    expect(screen.queryByText('Orden rechazada')).not.toBeInTheDocument()
  })

  it('permite enlazar una expulsión parcial con su orden incluso en la tarjeta móvil', async () => {
    mockGetAuditLog.mockResolvedValue([{
      id: 'receipt', created_at: '2026-12-15T12:00:00Z', admin_id: 'actor', actor_kind: 'admin',
      actor_label: null, action: 'player_kicked', target_type: 'room', target_id: 'mesa',
      details: { action: 'kick', gameId: 'mano', roomId: 'mesa', playerId: 'jugador', commandId: 'orden-1', outcome: 'voice_pending' },
      context: 'tables', before_state: null, after_state: null, ip_address: null,
    }])
    render(await AdminAuditPage({}))
    expect(screen.getAllByText('Jugador retirado').length).toBeGreaterThan(0)
    const card = screen.getByTestId('audit-card-receipt')
    expect(card).toHaveTextContent('orden-1')
    expect(card).toHaveTextContent('Voz sin confirmar')
  })

  it('lista auditoria con acciones conocidas, sistema, objetivo y detalles truncados', async () => {
    mockGetAuditLog.mockResolvedValue([
      {
        id: 'audit-1',
        created_at: '2026-05-25T10:15:30.000Z',
        admin_id: 'admin-1234567890',
        admin: { display_name: 'Operador Mesa' },
        actor_kind: 'admin',
        actor_label: null,
        action: 'deposit_approved',
        target_type: 'deposit',
        target_id: 'dep-1234567890',
        details: { amount: 5000, method: 'bank', nested: { ok: true }, ref: 'abc', extra: 'hidden' },
        context: null,
        before_state: null,
        after_state: null,
        ip_address: null,
      },
      {
        id: 'audit-2',
        created_at: '2026-05-25T11:00:00.000Z',
        admin_id: null,
        actor_kind: 'system',
        actor_label: 'job:daily',
        action: 'custom_event',
        target_type: null,
        target_id: null,
        details: {},
        context: null,
        before_state: null,
        after_state: null,
        ip_address: null,
      },
    ])

    render(await AdminAuditPage({}))

    expect(mockGetAuditLog).toHaveBeenCalledWith({ limit: 200 })
    expect(screen.getByText('Filtros')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: /registro de auditoría/i })).toBeInTheDocument()
    expect(screen.getByText('2 Registros')).toBeInTheDocument()
    expect(screen.getAllByText('Depósito Aprobado')).toHaveLength(2)
    expect(screen.getAllByText('Operador Mesa')).toHaveLength(2)
    expect(screen.getAllByText('Sistema')).toHaveLength(2)
    expect(screen.getAllByText('job:daily')).toHaveLength(2)
    expect(screen.getAllByText('CUSTOM EVENT')).toHaveLength(2)
    expect(screen.getAllByText('+1 más...')).toHaveLength(2)
    expect(screen.getByText('Sin detalles')).toBeInTheDocument()
  })

  it('muestra empty state sin registros de auditoria', async () => {
    mockGetAuditLog.mockResolvedValue([])

    render(await AdminAuditPage({}))

    expect(screen.getByText('0 Registros')).toBeInTheDocument()
    expect(screen.getByText('No hay registros de auditoría.')).toBeInTheDocument()
  })

  it('muestra fallbacks para actores sin nombre, sistema sin etiqueta y detalles nulos', async () => {
    const rawEntries = [
      {
        id: 'audit-admin-fallback',
        created_at: '2026-05-25T10:15:30.000Z',
        admin_id: null,
        admin: null,
        actor_kind: 'admin',
        actor_label: null,
        action: 'settings_changed',
        target_type: 'config',
        target_id: 'rules-1234567890',
        details: null,
        context: null,
        before_state: null,
        after_state: null,
        ip_address: null,
      },
      {
        id: 'audit-system-fallback',
        created_at: '2026-05-25T11:00:00.000Z',
        admin_id: null,
        admin: null,
        actor_kind: 'system',
        actor_label: null,
        action: 'custom_event',
        target_type: null,
        target_id: null,
        details: null,
        context: null,
        before_state: null,
        after_state: null,
        ip_address: null,
      },
    ]
    mockGetAuditLog.mockResolvedValue(rawEntries as unknown as Awaited<ReturnType<typeof getAuditLog>>)

    render(await AdminAuditPage({}))

    expect(screen.getAllByText('Configuración Cambiada')).toHaveLength(2)
    expect(screen.getAllByText('Admin').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('system').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sin detalles')).toHaveLength(2)
  })

  it('muestra error de carga de auditoria', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetAuditLog.mockRejectedValue(new Error('audit offline'))

    render(await AdminAuditPage({}))

    expect(screen.getByRole('heading', { name: /error al cargar auditoría/i })).toBeInTheDocument()
    expect(screen.getByText('audit offline')).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith('[AdminAuditPage] Error cargando audit log:', expect.any(Error))
    consoleError.mockRestore()
  })

  it('muestra error desconocido cuando la carga rechaza sin Error', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetAuditLog.mockRejectedValue('offline')

    render(await AdminAuditPage({}))

    expect(screen.getByRole('heading', { name: /error al cargar auditoría/i })).toBeInTheDocument()
    expect(screen.getByText('Error desconocido al cargar el registro de auditoría')).toBeInTheDocument()
    expect(consoleError).toHaveBeenCalledWith('[AdminAuditPage] Error cargando audit log:', 'offline')
    consoleError.mockRestore()
  })
})
