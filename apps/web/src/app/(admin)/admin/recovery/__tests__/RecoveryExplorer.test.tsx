import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { acknowledgeRecoveryIncident } from '@/app/actions/admin-recovery'
import { RecoveryExplorer } from '../RecoveryExplorer'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@/app/actions/admin-recovery', () => ({
  acknowledgeRecoveryIncident: jest.fn(),
}))

const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>
const mockAcknowledgeRecoveryIncident = acknowledgeRecoveryIncident as jest.MockedFunction<typeof acknowledgeRecoveryIncident>

const page = {
  incidents: [
    {
      gameId: '00000000-0000-4000-8000-000000000111',
      roomId: 'mesa-vip-01',
      cause: 'process_restart',
      detectedAt: '2026-07-17T15:00:00.000Z',
      resolvedAt: '2026-07-17T15:03:00.000Z',
      status: 'manual_review' as const,
      resolutionReason: 'requires_review',
      completedRefunds: 1,
      totalRefunds: 1,
      replayAvailable: true,
    },
    {
      gameId: '00000000-0000-4000-8000-000000000112',
      roomId: 'mesa-sin-replay',
      cause: 'process_restart',
      detectedAt: '2026-07-16T15:00:00.000Z',
      resolvedAt: '2026-07-16T15:03:00.000Z',
      status: 'cancelled_crash' as const,
      resolutionReason: 'recovery_deadline_expired',
      completedRefunds: 0,
      totalRefunds: 0,
      replayAvailable: false,
    },
  ],
  total: 2,
  nextCursor: {
    detectedAt: '2026-07-16T15:00:00.000Z',
    gameId: '00000000-0000-4000-8000-000000000112',
  },
}

describe('RecoveryExplorer', () => {
  const push = jest.fn()
  const refresh = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseRouter.mockReturnValue({ push, refresh } as unknown as ReturnType<typeof useRouter>)
  })

  it('omite filtros vacíos y no interpreta un estado desconocido como cierre', () => {
    const row = {
      ...page.incidents[0]!, status: 'en_revision_externa', resolutionReason: null, resolvedAt: null, display_reference: 'INC-17',
    }
    render(<RecoveryExplorer page={{ ...page, incidents: [row as unknown as typeof page.incidents[number]] }} filters={{}} />)
    expect(screen.getByText('Sin motivo registrado')).toBeVisible()
    expect(screen.getByText(/Sin resolución registrada/)).toBeVisible()
    expect(screen.getByText('en_revision_externa')).toBeVisible()
    expect(screen.getByText('INC-17 · Juego ' + row.gameId)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Marcar como revisado' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: /buscar sala o juego/i }), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: /aplicar filtros/i }))
    expect(push).toHaveBeenCalledWith('/admin/recovery')
  })

  it('exporta el intervalo y la causa aplicados sin incluir el cursor de paginación', () => {
    const filters = { cause: 'process_restart', from: '2026-07-01', to: '2026-07-31' }
    render(<RecoveryExplorer page={page} filters={filters} />)
    expect(screen.getByRole('link', { name: 'Exportar CSV' })).toHaveAttribute(
      'href', '/api/admin/recovery/export?cause=process_restart&from=2026-07-01&to=2026-07-31'
    )
  })

  it('envía todos los filtros de búsqueda a la URL sin cargar el historial en cliente', () => {
    render(<RecoveryExplorer page={page} filters={{}} />)

    fireEvent.change(screen.getByRole('searchbox', { name: /buscar sala o juego/i }), { target: { value: ' mesa-vip ' } })
    fireEvent.change(screen.getByRole('combobox', { name: /estado/i }), { target: { value: 'manual_review' } })
    fireEvent.change(screen.getByLabelText('Causa'), { target: { value: 'process_restart' } })
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-07-01' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-07-18' } })
    fireEvent.click(screen.getByRole('button', { name: /aplicar filtros/i }))

    expect(push).toHaveBeenCalledTimes(1)
    const target = new URL(push.mock.calls[0][0], 'http://localhost')
    expect(target.pathname).toBe('/admin/recovery')
    expect(Object.fromEntries(target.searchParams)).toEqual({
      status: 'manual_review',
      cause: 'process_restart',
      from: '2026-07-01',
      to: '2026-07-18',
      q: 'mesa-vip',
    })
  })

  it('ofrece replay solo cuando existe y conserva el cursor para la siguiente página', () => {
    render(<RecoveryExplorer page={page} filters={{ status: 'manual_review' }} />)

    expect(screen.getByRole('link', { name: /ver auditoría y replay/i })).toHaveAttribute(
      'href',
      '/admin/replays/00000000-0000-4000-8000-000000000111'
    )
    expect(screen.getByText('Replay no disponible')).toBeInTheDocument()
    const nextPageHref = screen.getByRole('link', { name: /siguiente página/i }).getAttribute('href')
    expect(nextPageHref).toContain('cursorDetectedAt=2026-07-16T15%3A00%3A00.000Z')
    expect(nextPageHref).toContain('cursorGameId=00000000-0000-4000-8000-000000000112')
  })

  it('sincroniza los campos cuando se limpian filtros desde la URL', () => {
    const { rerender } = render(<RecoveryExplorer page={page} filters={{ query: 'mesa-vip', status: 'manual_review' }} />)

    expect(screen.getByRole('searchbox', { name: /buscar sala o juego/i })).toHaveValue('mesa-vip')
    expect(screen.getByRole('combobox', { name: /estado/i })).toHaveValue('manual_review')

    rerender(<RecoveryExplorer page={page} filters={{}} />)

    expect(screen.getByRole('searchbox', { name: /buscar sala o juego/i })).toHaveValue('')
    expect(screen.getByRole('combobox', { name: /estado/i })).toHaveValue('')
  })

  it('limita la barra de refunds a un porcentaje accesible', () => {
    render(<RecoveryExplorer page={{ ...page, incidents: [{ ...page.incidents[0], completedRefunds: 7, totalRefunds: 2 }] }} filters={{}} />)

    expect(screen.getByRole('progressbar', { name: /refunds completados/i })).toHaveAttribute('aria-valuenow', '100')
  })

  it('muestra la acción de reconocimiento solo para manual_review pendiente', () => {
    render(<RecoveryExplorer page={{
      ...page,
      incidents: [{
        ...page.incidents[0],
        incidentId: '00000000-0000-4000-8000-000000000131',
        acknowledgedAt: null,
      }],
    }} filters={{}} />)

    expect(screen.getByRole('button', { name: /marcar como revisado/i })).toBeInTheDocument()
  })

  it('orienta al administrador tras la revisión sin ofrecer un cierre bloqueado por conciliación', () => {
    const incident = {
      ...page.incidents[0],
      incidentId: '00000000-0000-4000-8000-000000000131',
      display_reference: 'INC-00131',
      acknowledgedAt: '2026-07-17T15:05:00.000Z',
    }
    const { rerender } = render(<RecoveryExplorer page={{ ...page, incidents: [incident] }} filters={{}} />)

    expect(screen.queryAllByText(/cerrar incidente/i)).toHaveLength(0)
    expect(screen.queryByText(/motivo de cierre/i)).not.toBeInTheDocument()
    expect(screen.getByText(/conciliación financiera/i)).toBeInTheDocument()
    expect(screen.getByText('INC-00131')).toBeInTheDocument()
    expect(screen.getByText('Revisado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /marcar como revisado/i })).not.toBeInTheDocument()

    rerender(<RecoveryExplorer page={{ ...page, incidents: [{ ...incident, status: 'closed' }] }} filters={{}} />)
    expect(screen.queryByText(/conciliación financiera/i)).not.toBeInTheDocument()
  })

  it('refresca el historial después de reconocer un incidente', async () => {
    mockAcknowledgeRecoveryIncident.mockResolvedValue({
      data: {
        incidentId: '00000000-0000-4000-8000-000000000131',
        acknowledgedAt: '2026-07-18T03:00:00.000Z',
        alreadyAcknowledged: false,
      },
    })
    render(<RecoveryExplorer page={{
      ...page,
      incidents: [{
        ...page.incidents[0],
        incidentId: '00000000-0000-4000-8000-000000000131',
        acknowledgedAt: null,
      }],
    }} filters={{}} />)

    fireEvent.click(screen.getByRole('button', { name: /marcar como revisado/i }))

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(mockAcknowledgeRecoveryIncident).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000131')
  })

  it('muestra el error de dominio y no refresca si el reconocimiento falla', async () => {
    mockAcknowledgeRecoveryIncident.mockResolvedValue({ error: 'No fue posible reconocer el incidente' })
    render(<RecoveryExplorer page={{
      ...page,
      incidents: [{
        ...page.incidents[0],
        incidentId: '00000000-0000-4000-8000-000000000131',
        acknowledgedAt: null,
      }],
    }} filters={{}} />)

    fireEvent.click(screen.getByRole('button', { name: /marcar como revisado/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No fue posible reconocer el incidente')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('muestra un error genérico cuando el reconocimiento lanza una excepción', async () => {
    mockAcknowledgeRecoveryIncident.mockRejectedValue(new Error('internal failure'))
    render(<RecoveryExplorer page={{
      ...page,
      incidents: [{
        ...page.incidents[0],
        incidentId: '00000000-0000-4000-8000-000000000131',
        acknowledgedAt: null,
      }],
    }} filters={{}} />)

    fireEvent.click(screen.getByRole('button', { name: /marcar como revisado/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo registrar la revisión. Inténtalo de nuevo.')
    expect(refresh).not.toHaveBeenCalled()
    expect(mockAcknowledgeRecoveryIncident).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000131')
    expect(screen.getByRole('button', { name: /marcar como revisado/i })).not.toBeDisabled()
  })

  it('enlaza al detalle de refunds solo cuando hay refunds incompletos', () => {
    render(<RecoveryExplorer page={{
      ...page,
      incidents: [{ ...page.incidents[0], completedRefunds: 0, totalRefunds: 1 }],
    }} filters={{}} />)

    expect(screen.getByRole('link', { name: /ver refunds afectados/i })).toHaveAttribute(
      'href',
      '/admin/recovery/00000000-0000-4000-8000-000000000111/refunds'
    )
  })

  it('distingue estado cerrado, porcentaje cero y ausencia de incidentes filtrados', () => {
    const { rerender } = render(<RecoveryExplorer page={{
      incidents: [{
        ...page.incidents[1],
        status: 'closed' as const,
        completedRefunds: 0,
        totalRefunds: 0,
      }],
      total: 1,
      nextCursor: null,
    }} filters={{}} />)

    expect(screen.getByText('Cerrado', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: /refunds completados/i })).toHaveAttribute('aria-valuenow', '0')
    expect(screen.queryByRole('link', { name: /ver refunds afectados/i })).not.toBeInTheDocument()

    rerender(<RecoveryExplorer page={{ incidents: [], total: 0, nextCursor: null }} filters={{}} />)
    expect(screen.getByRole('heading', { name: /no hay incidentes terminales visibles/i })).toBeInTheDocument()

    rerender(<RecoveryExplorer page={{ incidents: [], total: 0, nextCursor: null }} filters={{ query: 'missing-game' }} />)
    expect(screen.getByRole('heading', { name: /no hay coincidencias/i })).toBeInTheDocument()
    expect(screen.getByText(/ajustar los filtros/i)).toBeInTheDocument()
  })
})
