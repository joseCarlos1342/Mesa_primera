import { render, screen } from '@testing-library/react'
import { listAllTickets } from '@/app/actions/support'
import AdminSupportPage from '../page'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/app/actions/support', () => ({ listAllTickets: jest.fn() }))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/components/admin/SupportConversationList', () => ({
  SupportConversationList: ({ initialTickets, adminId, initialTicketId }: { initialTickets: { id: string }[]; adminId: string; initialTicketId?: string }) => (
    <div data-testid="support-conversation-list" data-tickets={initialTickets.map(ticket => ticket.id).join()} data-selected={initialTicketId}>Tickets: {initialTickets.length} Admin: {adminId}</div>
  ),
}))

const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>

function createSupabaseMock({
  tickets = [{ id: 'ticket-1' }],
  error = null,
  userId = 'admin-1',
}: {
  tickets?: Array<{ id: string }> | null
  error?: { message: string } | null
  userId?: string | null
} = {}) {
  return {
    from: jest.fn(() => ({
      select: jest.fn(() => ({
        order: jest.fn().mockResolvedValue({ data: tickets, error }),
      })),
    })),
    auth: {
      getUser: jest.fn().mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
  }
}

describe('AdminSupportPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each([
    [{ data: [{ id: 'ticket-2' }] }, 'ticket-2,ticket-1'],
    [{ data: [] }, 'ticket-1'],
    [{ error: 'No disponible' }, 'ticket-1'],
  ] as const)('resuelve un enlace fuera de la página inicial %j', async (result, expected) => {
    mockCreateClient.mockResolvedValue(createSupabaseMock() as unknown as Awaited<ReturnType<typeof createClient>>)
    jest.mocked(listAllTickets).mockResolvedValueOnce(result as never)
    render(await AdminSupportPage({ searchParams: Promise.resolve({ ticket: 'ticket-2' }) }))
    expect(listAllTickets).toHaveBeenCalledWith(undefined, 'ticket-2')
    expect(screen.getByTestId('support-conversation-list')).toHaveAttribute('data-tickets', expected)
  })

  it('mantiene la selección por enlace sin duplicar el ticket presente', async () => {
    const supabase = createSupabaseMock()
    mockCreateClient.mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>)
    render(await AdminSupportPage({ searchParams: Promise.resolve({ ticket: 'ticket-1' }) }))
    const list = screen.getByTestId('support-conversation-list')
    expect(list).toHaveAttribute('data-tickets', 'ticket-1')
    expect(list).toHaveAttribute('data-selected', 'ticket-1')
  })

  it('tolera una página sin filas sin crear conversaciones', async () => {
    const supabase = createSupabaseMock({ tickets: null })
    mockCreateClient.mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>)
    render(await AdminSupportPage({}))
    expect(screen.getByTestId('support-conversation-list')).toHaveTextContent('Tickets: 0 Admin: admin-1')
  })

  it('carga tickets con perfil y renderiza el centro de soporte', async () => {
    const supabase = createSupabaseMock({ tickets: [{ id: 'ticket-1' }, { id: 'ticket-2' }], userId: 'admin-42' })
    mockCreateClient.mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>)

    render(await AdminSupportPage({}))

    expect(supabase.from).toHaveBeenCalledWith('support_tickets')
    expect(supabase.auth.getUser).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Soporte' })).toBeInTheDocument()
    expect(screen.getByText(/Responde en tiempo real/)).toBeInTheDocument()
    expect(screen.getByText('Servicio en línea')).toBeInTheDocument()
    expect(screen.getByTestId('support-conversation-list')).toHaveTextContent('Tickets: 2 Admin: admin-42')
  })

  it('muestra error si falla la consulta de soporte', async () => {
    const supabase = createSupabaseMock({ tickets: null, error: { message: 'Permiso denegado' }, userId: 'admin-1' })
    mockCreateClient.mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>)

    render(await AdminSupportPage({}))

    expect(screen.getByText('Error al cargar soporte: Permiso denegado')).toBeInTheDocument()
    expect(supabase.auth.getUser).not.toHaveBeenCalled()
  })

  it('usa string vacio como adminId cuando getUser no devuelve usuario', async () => {
    const supabase = createSupabaseMock({ tickets: [{ id: 'ticket-1' }], userId: null })
    mockCreateClient.mockResolvedValue(supabase as unknown as Awaited<ReturnType<typeof createClient>>)

    render(await AdminSupportPage({}))

    expect(screen.getByTestId('support-conversation-list')).toHaveTextContent('Tickets: 1 Admin:')
  })
})
