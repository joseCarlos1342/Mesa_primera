import { act } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import ServerLogPage from '../page'
import { getServerAlerts, resolveAlert, reviewCollusion, type AlertPage, type ServerAlert } from '@/app/actions/admin-server-alerts'
import { createClient } from '@/utils/supabase/client'

jest.mock('@/app/actions/admin-server-alerts', () => ({
  getServerAlerts: jest.fn(),
  resolveAlert: jest.fn(),
  reviewCollusion: jest.fn(),
}))

let mockParams: URLSearchParams | null
jest.mock('next/navigation', () => ({ useSearchParams: () => mockParams }))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(),
}))

const mockGetServerAlerts = getServerAlerts as jest.MockedFunction<typeof getServerAlerts>
const mockReview = jest.mocked(reviewCollusion)
const mockResolveAlert = resolveAlert as jest.MockedFunction<typeof resolveAlert>
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>

const removeChannel = jest.fn()
let realtimeHandler: ((payload: { new: ServerAlert }) => void) | undefined

const alerts: ServerAlert[] = [
  {
    id: 'alert-critical',
    severity: 'critical',
    category: 'collusion',
    title: 'Patron sospechoso',
    message: 'Dos jugadores comparten dispositivo.',
    metadata: {},
    room_id: 'room-1',
    game_id: 'game-abcdefgh1234',
    player_id: 'player-1',
    resolved: false,
    resolved_at: null,
    resolved_by: null,
    created_at: '2026-05-25T10:00:00.000Z',
  },
  {
    id: 'alert-warning',
    severity: 'warning',
    category: 'identity',
    title: 'Documento pendiente',
    message: null,
    metadata: {},
    room_id: null,
    game_id: null,
    player_id: null,
    resolved: false,
    resolved_at: null,
    resolved_by: null,
    created_at: '2026-05-25T09:00:00.000Z',
  },
  {
    id: 'alert-resolved',
    severity: 'info',
    category: 'system',
    title: 'Heartbeat recuperado',
    message: 'El servicio volvio a responder.',
    metadata: {},
    room_id: null,
    game_id: null,
    player_id: null,
    resolved: true,
    resolved_at: '2026-05-25T09:10:00.000Z',
    resolved_by: 'admin-1',
    created_at: '2026-05-25T08:00:00.000Z',
  },
]

let rows: ServerAlert[]
let subscribed: (status: string) => void

function result(items: ServerAlert[], more = false): AlertPage {
  return { items, more, categories: [...new Set(rows.map(row => row.category))] }
}

function setupRealtimeClient() {
  mockCreateClient.mockReturnValue({
    channel: jest.fn(() => ({
      on: jest.fn((_event, config, handler) => {
        expect(config.event).toBe('*')
        realtimeHandler = handler
        return { subscribe: jest.fn(callback => {
          subscribed = callback
          return 'server-alerts-channel'
        }) }
      }),
    })),
    removeChannel,
  } as unknown as ReturnType<typeof createClient>)
}

describe('ServerLogPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockParams = null
    realtimeHandler = undefined
    setupRealtimeClient()
    rows = [...alerts]
    mockGetServerAlerts.mockImplementation(async (f = {}) => {
      const term = f.query?.toLowerCase()
      return result(rows.filter(row =>
        (!f.focusId || row.id === f.focusId) &&
        (f.showResolved || !row.resolved) &&
        (f.severity === 'all' || f.severity === row.severity) &&
        (f.category === 'all' || f.category === row.category) &&
        (!term || [row.title, row.message, row.category, row.id, row.game_id, row.player_id]
          .some(field => field?.toLowerCase().includes(term)))))
    })
    mockResolveAlert.mockImplementation(async id => {
      rows = rows.map(row => row.id === id ? { ...row, resolved: true } : row)
      return '2026-12-15T02:15:18Z'
    })
  })

  it('abre solo la referencia indicada, la cambia sin recargar y conserva los códigos de Beta 1', async () => {
    const old = '31000000-0000-4000-8000-000000000001'
    const next = '31000000-0000-4000-8000-000000000002'
    rows = [
      { ...alerts[0]!, id: old, title: 'Primera', display_reference: 'ALE-1', room_reference: 'SAL-4', game_reference: 'MAN-9' },
      { ...alerts[2]!, id: next, title: 'Revisada', display_reference: 'ALE-2', game_id: 'historia' },
      { ...alerts[1]!, title: 'Enlace ' + next },
    ]
    mockParams = new URLSearchParams({ id: old, q: 'otro' })
    const rendered = render(<ServerLogPage />)
    expect(await screen.findByText('ALE-1')).toBeVisible()
    expect(screen.getByText(/Sala: SAL-4/)).toHaveTextContent('MAN-9')
    expect(mockGetServerAlerts).toHaveBeenLastCalledWith(expect.objectContaining({ focusId: old, showResolved: true }))
    mockParams = new URLSearchParams({ id: next })
    rendered.rerender(<ServerLogPage />)
    expect(await screen.findByText('ALE-2')).toBeVisible()
    expect(screen.getByText('historia')).toBeVisible()
    expect(screen.queryByText('ALE-1')).toBeNull()
    expect(screen.queryByText(/Enlace /)).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Primera' } })
    expect(await screen.findByText('ALE-1')).toBeVisible()
    expect(mockGetServerAlerts.mock.lastCall![0]?.focusId).toBeUndefined()
  })

  it('abre los dos historiales en una alerta de integridad sin mostrar datos internos', async () => {
    const first = 'ab123456-42b9-41e7-9728-680583a02acc'
    const second = 'cd654321-42b9-41e7-9728-680583a02acc'
    const metadata = { player_1: first, player_2: second, device_id: 'identificador-privado' }
    rows = [
      { ...alerts[0]!, metadata },
      { ...alerts[1]!, metadata },
      { ...alerts[0]!, id: 'malformada', metadata: { ...metadata, player_2: '../config' } },
      { ...alerts[0]!, id: 'repetida', metadata: { ...metadata, player_2: first } },
    ]
    render(<ServerLogPage />)
    const links = await screen.findAllByRole('link')
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAccessibleName('Movimientos de cuenta 1 · ab123456')
    expect(links[0]).toHaveAttribute('href', '/admin/ledger/' + first)
    expect(links[1]).toHaveAccessibleName('Movimientos de cuenta 2 · cd654321')
    expect(links[1]).toHaveAttribute('href', '/admin/ledger/' + second)
    expect(screen.queryByText(/identificador-privado/)).not.toBeInTheDocument()
  })

  it('abre la tercera cuenta solo si los tres identificadores son válidos y distintos', async () => {
    const metadata = {
      player_1: 'ab123456-42b9-41e7-9728-680583a02acc',
      player_2: 'cd654321-42b9-41e7-9728-680583a02acc',
      player_3: 'ef567890-42b9-41e7-9728-680583a02acc',
    }
    rows = [
      { ...alerts[0]!, metadata },
      { ...alerts[0]!, id: 'duplicada', metadata: { ...metadata, player_3: metadata.player_1.toUpperCase() } },
      { ...alerts[0]!, id: 'invalida', metadata: { ...metadata, player_3: '../users' } },
    ]
    render(<ServerLogPage />)
    const links = await screen.findAllByRole('link')
    expect(links).toHaveLength(3)
    expect(links[2]).toHaveAccessibleName('Movimientos de cuenta 3 · ef567890')
    expect(links[2]).toHaveAttribute('href', '/admin/ledger/' + metadata.player_3)
  })

  it('muestra la sala sin inventar un juego y diferencia el historial vacío', async () => {
    rows = [{
      ...alerts[0]!, room_id: 'sala-sin-partida', game_id: null,
    }]
    render(<ServerLogPage />)
    expect(await screen.findByText(/Sala: sala-sin-partida/)).toBeVisible()
    expect(screen.queryByText(/Juego:/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /mostrar resueltas/i }))
    fireEvent.change(screen.getByPlaceholderText('Buscar en alertas...'), { target: { value: 'inexistente' } })
    expect(await screen.findByText('Sin alertas')).toBeVisible()
  })

  it('agrupa los eventos durante una consulta lenta y confirma el último lote sin solapar peticiones', async () => {
    const request = Promise.withResolvers<AlertPage>()
    mockGetServerAlerts.mockReturnValueOnce(request.promise)
    const live = { ...alerts[1]!, title: 'Nuevo aviso' }
    const page = render(<ServerLogPage />)
    rows = [live, alerts[0]!]
    jest.useFakeTimers()
    try {
      for (let batch = 0; batch < 3; batch++) {
        act(() => {
          for (let i = 0; i < 250; i++) realtimeHandler!({ new: live })
          jest.advanceTimersByTime(300)
        })
      }
      expect(mockGetServerAlerts).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
    await act(async () => request.resolve(result([alerts[0]!])))
    expect(await screen.findByText('Nuevo aviso')).toBeVisible()
    expect(screen.getAllByText('Nuevo aviso')).toHaveLength(1)
    expect(screen.getByText('Patron sospechoso')).toBeVisible()
    expect(mockGetServerAlerts).toHaveBeenCalledTimes(2)
    page.unmount()
    act(() => realtimeHandler!({ new: alerts[2]! }))
    expect(mockGetServerAlerts).toHaveBeenCalledTimes(2)
  })

  it('permite regresar si ya no quedan avisos al consultar la página siguiente', async () => {
    mockGetServerAlerts.mockResolvedValueOnce(result([alerts[0]!], true)).mockResolvedValueOnce(result([]))
    render(<ServerLogPage />)
    await screen.findByText(alerts[0]!.title)
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    expect(await screen.findByText('No quedan alertas en esta página')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    expect(await screen.findByText(alerts[0]!.title)).toBeVisible()
  })

  it('conserva los microsegundos al pasar de página y vuelve al inicio al cambiar un filtro', async () => {
    const old = { ...alerts[1]!, id: 'aviso-anterior', title: 'Otra página' }
    const edge = { ...alerts[0]!, created_at: '2026-12-21T23:00:00.000123+00:00' }
    mockGetServerAlerts.mockResolvedValueOnce(result([edge], true)).mockResolvedValueOnce(result([old]))
    render(<ServerLogPage />)
    await screen.findByText(edge.title)
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    expect(await screen.findByText(old.title)).toBeVisible()
    expect(mockGetServerAlerts).toHaveBeenLastCalledWith(expect.objectContaining({
      before: { created_at: edge.created_at, id: edge.id },
    }))
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    await screen.findByText(edge.title)
    expect(mockGetServerAlerts.mock.lastCall![0]?.before).toBeUndefined()
    mockGetServerAlerts.mockResolvedValueOnce(result([edge], true))
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await screen.findByText(/Página 2/)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'collusion' } })
    await screen.findByText(/Página 1/)
    expect(mockGetServerAlerts.mock.lastCall![0]).toMatchObject({ category: 'collusion' })
    expect(mockGetServerAlerts.mock.lastCall![0]?.before).toBeUndefined()
  })

  it('descarta la primera consulta si falla después de cambiar el filtro', async () => {
    const request = Promise.withResolvers<AlertPage>()
    mockGetServerAlerts.mockReturnValueOnce(request.promise)
    render(<ServerLogPage />)
    fireEvent.click(screen.getByRole('button', { name: 'CRÍTICO' }))
    await screen.findByText('Patron sospechoso')
    await act(async () => request.reject(new Error('anterior')))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Documento pendiente')).not.toBeInTheDocument()
  })

  it('filtra con el término de la dirección al abrir el registro', async () => {
    mockParams = new URLSearchParams('q=Documento')
    render(<ServerLogPage />)
    expect(await screen.findByText('Documento pendiente')).toBeVisible()
    expect(mockGetServerAlerts).toHaveBeenCalledWith(expect.objectContaining({ query: 'Documento', showResolved: true }))
    expect(screen.queryByText('Patron sospechoso')).toBeNull()
  })

  it('carga alertas no resueltas con categorias, contador y sala/juego', async () => {
    render(<ServerLogPage />)

    expect(screen.getByText('Cargando alertas del servidor...')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: /log del servidor/i })).toBeInTheDocument()
    expect(mockGetServerAlerts).toHaveBeenCalledWith(expect.objectContaining({ showResolved: false, severity: 'all' }))
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    expect(await screen.findByText('Documento pendiente')).toBeInTheDocument()
    expect(screen.queryByText('Heartbeat recuperado')).not.toBeInTheDocument()
    expect(screen.getAllByText('CRÍTICO').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('Identidad').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText(/Sala: room-1/)).toHaveTextContent('game-abc')
    expect(screen.getByText(/Página 1 · 2 alertas/)).toBeInTheDocument()
  })

  it('filtra por severidad, categoria, busqueda y muestra resueltas', async () => {
    render(<ServerLogPage />)
    await screen.findByText('Patron sospechoso')

    fireEvent.click(screen.getByRole('button', { name: 'CRÍTICO' }))
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    expect(screen.queryByText('Documento pendiente')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Todos' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'identity' } })
    expect(await screen.findByText('Documento pendiente')).toBeInTheDocument()
    expect(screen.queryByText('Patron sospechoso')).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'all' } })
    fireEvent.change(screen.getByPlaceholderText('Buscar en alertas...'), { target: { value: 'dispositivo' } })
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    expect(screen.queryByText('Documento pendiente')).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Buscar en alertas...'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /mostrar resueltas/i }))
    expect(await screen.findByText('Heartbeat recuperado')).toBeInTheDocument()
    expect(screen.getByText(/Página 1 · 3 alertas/)).toBeInTheDocument()
  })

  it('busca por id, juego, jugador y categoría', async () => {
    render(<ServerLogPage />)
    await screen.findByText('Patron sospechoso')
    const search = screen.getByPlaceholderText('Buscar en alertas...')

    fireEvent.change(search, { target: { value: 'alert-critical' } })
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'game-abcdefgh1234' } })
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'player-1' } })
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'collusion' } })
    expect(await screen.findByText('Patron sospechoso')).toBeInTheDocument()
  })

  it('usa fallbacks para severidad y categoría desconocidas', async () => {
    const unknownAlert = {
      ...alerts[0],
      id: 'alert-unknown',
      severity: 'notice',
      category: 'new-category',
      title: 'Alerta futura',
    } as unknown as ServerAlert
    rows = [unknownAlert]

    render(<ServerLogPage />)

    expect(await screen.findByText('Alerta futura')).toBeInTheDocument()
    expect(screen.getAllByText('INFO').length).toBeGreaterThan(1)
    expect(screen.getAllByText('new-category').length).toBeGreaterThan(1)
  })

  it('pide elegir y confirmar, permite cancelar y conserva la selección si falla la revisión', async () => {
    rows = [alerts[0]!]
    const retry = Promise.withResolvers<void>()
    mockReview.mockRejectedValueOnce(new Error('dato interno')).mockImplementationOnce(async (_id, outcome) => {
      await retry.promise
      rows = [{ ...alerts[0]!, resolved: true, review_outcome: outcome }]
      return { outcome, case_id: null, resolved_at: '2026-12-29T00:01:00Z' }
    })
    render(<ServerLogPage />)
    const open = () => screen.getByRole('button', { name: 'Revisar aviso' })
    const confirm = () => screen.getByRole('button', { name: 'Confirmar cierre' })
    await screen.findByText('Patron sospechoso')
    expect(screen.queryByRole('button', { name: 'Resolver' })).toBeNull()
    fireEvent.click(open())
    expect(confirm()).toBeDisabled()
    expect(screen.queryByRole('radio', { name: 'Abrir investigación' })).toBeNull()
    fireEvent.click(screen.getByLabelText('Sin indicios'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(mockReview).not.toHaveBeenCalled()
    fireEvent.click(open())
    expect(confirm()).toBeDisabled()
    const choice = screen.getByLabelText('Información insuficiente')
    fireEvent.click(choice)
    fireEvent.click(confirm())
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirmar/)
    expect(screen.queryByText(/dato interno/)).toBeNull()
    expect(choice).toBeChecked()
    await waitFor(() => expect(confirm()).toBeEnabled())
    fireEvent.click(confirm())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Revisión guardada.')).toBeNull()
    expect(screen.getByText('Patron sospechoso')).toBeVisible()

    await act(async () => retry.resolve())
    expect(await screen.findByText('Revisión guardada.')).toBeVisible()
    await screen.findByText('Sin alertas pendientes')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(mockReview.mock.calls).toEqual([['alert-critical', 'insufficient'], ['alert-critical', 'insufficient']])
    expect(mockResolveAlert).not.toHaveBeenCalled()
  })

  it('abre la investigación solo al confirmar y permite volver a ella tras el cierre', async () => {
    const metadata = { player_1: 'ab123456-42b9-41e7-9728-680583a02acc', player_2: 'cd654321-42b9-41e7-9728-680583a02acc' }
    const id = 'ff123456-42b9-41e7-9728-680583a02acc'
    rows = [{ ...alerts[0]!, metadata }]
    mockReview.mockImplementationOnce(async (_id, outcome) => {
      rows = [{ ...alerts[0]!, metadata, resolved: true, review_outcome: outcome, review_case_id: id }]
      return { outcome, case_id: id, resolved_at: '2026-12-29T02:15:18Z' }
    })
    render(<ServerLogPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar aviso' }))
    fireEvent.click(screen.getByLabelText('Abrir investigación'))
    expect(mockReview).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar y abrir expediente' }))
    await screen.findByText('Sin alertas pendientes')
    expect(mockReview.mock.calls).toEqual([['alert-critical', 'investigation']])
    expect(screen.getByRole('link', { name: 'Ver investigación' })).toHaveAttribute('href', '/admin/disputes/' + id)
    fireEvent.click(screen.getByRole('button', { name: /mostrar resueltas/i }))
    const row = (await screen.findByText('Patron sospechoso')).closest('article')!
    expect(within(row).getByText('Se abrió investigación')).toBeVisible()
    expect(within(row).getByRole('link', { name: 'Ver investigación' })).toHaveAttribute('href', '/admin/disputes/' + id)
  })

  it('refresca una decisión concurrente y conserva el cierre histórico sin clasificar', async () => {
    mockParams = new URLSearchParams('q=alert-critical')
    mockReview.mockImplementationOnce(async () => {
      rows = [{ ...alerts[0]!, resolved: true }]
      return null
    })
    render(<ServerLogPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar aviso' }))
    fireEvent.click(screen.getByLabelText('Sin indicios'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre' }))
    expect(await screen.findByText(/ya se había revisado/i)).toBeVisible()
    expect(await screen.findByText('Sin clasificar')).toBeVisible()
    expect(screen.queryByText('Sin indicios')).toBeNull()
  })

  it('distingue el total de avisos de la coincidencia en mesas completas', async () => {
    const all = { pending: 7, no_evidence: 4, insufficient: 2, investigation: 1, unclassified: 3 }
    const full = { ...all, pending: 2, no_evidence: 1 }
    mockGetServerAlerts.mockResolvedValueOnce({ ...result([]), review_summary: {
      all, frequent: all, device: all, one_way: all, direct: all, indirect: all, full_table: full,
    } })
    render(<ServerLogPage />)
    fireEvent.click(await screen.findByText(/Revisión de colusión/))
    const group = screen.getByRole('group', { name: 'Avisos de los últimos 30 días' })
    expect(within(group).getByText('7')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Desglosar por señal'), { target: { value: 'full_table' } })
    expect(within(group).queryByText('7')).toBeNull()
    expect(within(group).getByText('Sin clasificar')).toBeVisible()
  })

  it('resuelve una alerta y la oculta del listado pendiente', async () => {
    render(<ServerLogPage />)
    await screen.findByText('Documento pendiente')

    fireEvent.click(screen.getAllByRole('button', { name: /resolver/i })[0])

    await waitFor(() => expect(mockResolveAlert).toHaveBeenCalledWith('alert-warning'))
    await waitFor(() => expect(screen.queryByText('Documento pendiente')).not.toBeInTheDocument())
    expect(await screen.findByText(/Página 1 · 1 alerta/)).toBeInTheDocument()
  })

  it('conserva la alerta y permite reintentar si falla su resolución', async () => {
    mockResolveAlert.mockRejectedValueOnce(new Error('Sin confirmar'))
    render(<ServerLogPage />)
    const row = (await screen.findByText('Documento pendiente')).closest('article')
    if (!row) throw new Error('Falta la fila de la alerta pendiente')
    const resolve = () => within(row).getByRole('button', { name: /resolver/i })
    fireEvent.click(resolve())
    expect(await screen.findByRole('alert')).toHaveTextContent(/confirmar/)
    expect(mockResolveAlert).toHaveBeenCalledTimes(1)
    expect(row).toBeInTheDocument()
    // El error puede renderizarse antes de que React termine la transición.
    await waitFor(() => expect(resolve()).toBeEnabled())
    fireEvent.click(resolve())
    await waitFor(() => {
      expect(row).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText('Documento pendiente')).not.toBeInTheDocument()
    })
    expect(mockResolveAlert.mock.calls).toEqual([['alert-warning'], ['alert-warning']])
  })

  it('al reconectar sincroniza las resoluciones de otro operador y limpia el canal al desmontar', async () => {
    const { unmount } = render(<ServerLogPage />)
    await screen.findByText('Patron sospechoso')
    rows = [{ ...alerts[1]!, category: 'refund', title: 'Reembolso generado' }]
    act(() => { subscribed('CHANNEL_ERROR'); subscribed('SUBSCRIBED') })
    expect(await screen.findByText('Reembolso generado')).toBeVisible()
    expect(screen.queryByText('Patron sospechoso')).not.toBeInTheDocument()
    expect(screen.getAllByText('Reembolso').length).toBeGreaterThanOrEqual(2)
    act(() => realtimeHandler!({ new: alerts[2]! }))
    unmount()
    expect(removeChannel).toHaveBeenCalledWith('server-alerts-channel')
  })

  it('confirma en el servidor los eventos antes de mostrarlos y admite consultar resueltas', async () => {
    render(<ServerLogPage />)
    await screen.findByText('Patron sospechoso')
    rows = [{ ...alerts[2]!, title: 'Alerta ya resuelta' }]
    act(() => realtimeHandler!({ new: { ...alerts[1]!, title: 'Carga no verificada' } }))
    await screen.findByText('Sin alertas pendientes')
    expect(screen.queryByText('Carga no verificada')).toBeNull()
    expect(screen.queryByText('Alerta ya resuelta')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /mostrar resueltas/i }))
    expect(await screen.findByText('Alerta ya resuelta')).toBeVisible()
  })

  it('distingue la denegación de acceso de una lista vacía y permite reintentar', async () => {
    mockGetServerAlerts.mockRejectedValueOnce(new Error('denegación interna'))
    render(<ServerLogPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar el registro')
    expect(screen.queryByText('Sin alertas pendientes')).toBeNull()
    expect(screen.queryByText(/denegación interna/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }))
    expect(await screen.findByText('Documento pendiente')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('presenta el estado vacío cuando el servidor confirma que no hay alertas', async () => {
    rows = []
    render(<ServerLogPage />)
    expect(await screen.findByText('Sin alertas pendientes')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
