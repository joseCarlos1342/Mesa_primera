import { render, screen } from '@testing-library/react'
import IssueTicketPage from '../page'

jest.mock('@/app/actions/admin-issues', () => ({
  getAdminIssueMessages: jest.fn(),
  getAdminIssueTicket: jest.fn(),
}))

jest.mock('@/components/admin/IssueAdminActions', () => ({
  IssueAdminActions: () => null,
}))

jest.mock('@/components/IssueAttachmentList', () => ({
  IssueAttachmentList: () => null,
}))

const { getAdminIssueTicket, getAdminIssueMessages } = jest.requireMock(
  '@/app/actions/admin-issues'
) as {
  getAdminIssueTicket: jest.Mock
  getAdminIssueMessages: jest.Mock
}

describe('IssueTicketPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    getAdminIssueMessages.mockResolvedValue({ data: [] })
  })

  it.each(['open', 'investigating'])('identifica remitentes y referencias ausentes en un caso %s', async status => {
    getAdminIssueTicket.mockResolvedValue({ data: {
      id: 'inc-2', user_id: 'u-3', status, category: 'table_error',
      description: 'Se cerró la mesa', occurred_at: '2026-07-12T17:24:00Z',
    } })
    getAdminIssueMessages.mockResolvedValue({ data: [
      { id: 'm1', from_admin: false, message: 'Consulta del jugador' },
      { id: 'm2', from_admin: true, message: 'Respuesta de soporte' },
    ] })
    render(await IssueTicketPage({ params: Promise.resolve({ issueId: 'inc-2' }) }))
    expect(screen.getByRole('heading', { name: 'Consulta ' + status })).toBeVisible()
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(screen.getByText('Consulta del jugador')).toHaveTextContent('Jugador')
    expect(screen.getByText('Respuesta de soporte')).toHaveTextContent('Administración')
    expect(screen.queryByText('Aún no hay mensajes en el caso.')).not.toBeInTheDocument()
  })

  it('no muestra el enlace "Volver a consultas"', async () => {
    getAdminIssueTicket.mockResolvedValue({
      data: {
        id: 'issue-1',
        user_id: 'user-1',
        category: 'table_error',
        status: 'closed',
        description: 'desc',
        transaction_reference: 'tx-1',
        table_reference: 'tbl-1',
        occurred_at: '2026-07-12T17:24:00.000Z',
        created_at: '2026-07-12T17:24:00.000Z',
        updated_at: '2026-07-12T17:24:00.000Z',
      },
    })

    render(
      await IssueTicketPage({ params: Promise.resolve({ issueId: 'issue-1' }) })
    )

    expect(
      screen.queryByRole('link', { name: /volver a consultas/i })
    ).not.toBeInTheDocument()
  })

  it('una nota de beta se abre solo a petición del administrador desde el detalle', async () => {
    getAdminIssueTicket.mockResolvedValue({
      data: {
        id: 'voice-1', user_id: 'user-1', category: 'beta_bug', status: 'open',
        description: '[Voz beta · Mesa] Algo falló', occurred_at: '2026-12-14T10:00:00.000Z',
      },
    })
    render(await IssueTicketPage({ params: Promise.resolve({ issueId: 'voice-1' }) }))
    expect(screen.getByRole('button', { name: 'Escuchar nota de voz' })).toBeEnabled()
    expect(screen.queryByLabelText('Nota de voz del reporte')).toBeNull()
    expect(screen.getByText('Reporte de Beta 1')).toBeVisible()
  })

  it('muestra error si la consulta no existe', async () => {
    getAdminIssueTicket.mockResolvedValue({ error: 'no autorizado' })

    render(
      await IssueTicketPage({ params: Promise.resolve({ issueId: 'x' }) })
    )

    expect(screen.getByText('no autorizado')).toBeInTheDocument()
  })
})
