import { render, screen, waitFor } from '@testing-library/react'
import BroadcastHistoryPage from '../page'
import { getBroadcastHistory } from '@/app/actions/admin-broadcast'

jest.mock('@/app/actions/admin-broadcast', () => ({
  getBroadcastHistory: jest.fn(),
}))

const mockGetBroadcastHistory = getBroadcastHistory as jest.MockedFunction<typeof getBroadcastHistory>

describe('BroadcastHistoryPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-05-25T12:00:00.000Z').getTime())
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    ['2026-05-25T11:59:01Z', 'hace un momento'],
    ['2026-05-25T11:59:00Z', 'hace 1m'],
    ['2026-05-24T12:00:01Z', 'hace 23h'],
    ['2026-05-24T12:00:00Z', 'hace 1d'],
  ])('muestra la antigüedad correcta del envío de %s', async (created_at, expected) => {
    mockGetBroadcastHistory.mockResolvedValue([{
      id: 'envio-1', type: 'promo', created_at, title: 'Bono', body: 'Ver reglas',
      audience_count: 1, read_count: 1, push_sent_count: 1, push_failed_count: 0,
    }])
    render(<BroadcastHistoryPage />)
    expect(await screen.findByText(expected)).toBeVisible()
  })

  it('abre únicamente el envío solicitado por URL con su código visible', async () => {
    const original = window.location.href
    try {
      window.history.replaceState(null, '', '?id=aviso%2F1')
      mockGetBroadcastHistory.mockResolvedValue([{
        id: 'aviso/1', type: 'promo', display_reference: 'AV-5', title: 'Bono', body: 'Ver reglas',
        created_at: '2026-05-25T11:30:00Z', audience_count: 2, read_count: 0, push_sent_count: 2, push_failed_count: 0,
      }])
      render(<BroadcastHistoryPage />)
      expect(await screen.findByText('AV-5 · Bono')).toBeVisible()
      expect(mockGetBroadcastHistory).toHaveBeenCalledWith(1, 'aviso/1')
    } finally {
      window.history.replaceState(null, '', original)
    }
  })

  it('muestra loading y luego historial con estadisticas de envio', async () => {
    mockGetBroadcastHistory.mockResolvedValue([
      {
        id: 'broadcast-1',
        type: 'maintenance',
        title: 'Mantenimiento programado',
        body: 'El sistema se pausara esta noche.',
        created_at: '2026-05-25T11:30:00.000Z',
        audience_count: 20,
        read_count: 12,
        push_sent_count: 18,
        push_failed_count: 2,
      },
      {
        id: 'broadcast-2',
        type: 'unknown',
        title: 'Aviso general',
        body: 'Mensaje para todos.',
        created_at: '2026-05-25T10:00:00.000Z',
        audience_count: 5,
        read_count: 5,
        push_sent_count: 5,
        push_failed_count: 0,
      },
    ])

    render(<BroadcastHistoryPage />)

    expect(screen.getByRole('heading', { name: /historial de broadcasts/i })).toBeInTheDocument()
    await waitFor(() => expect(mockGetBroadcastHistory).toHaveBeenCalledWith(50))
    expect(await screen.findByText('Mantenimiento programado')).toBeInTheDocument()
    expect(screen.getByText('hace 30m')).toBeInTheDocument()
    expect(screen.getByText('20')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('18')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('Aviso general')).toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('muestra empty state cuando no hay broadcasts', async () => {
    mockGetBroadcastHistory.mockResolvedValue([])

    render(<BroadcastHistoryPage />)

    expect(await screen.findByText('No hay broadcasts enviados todavía.')).toBeInTheDocument()
  })

  it('distingue el error de un historial vacío', async () => {
    mockGetBroadcastHistory.mockRejectedValue(new Error('fallo historial'))
    render(<BroadcastHistoryPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar')
    expect(screen.queryByText('No hay broadcasts enviados todavía.')).not.toBeInTheDocument()
  })
})
