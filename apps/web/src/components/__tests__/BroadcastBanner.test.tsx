import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { gsap } from 'gsap'
import { BroadcastBanner } from '../BroadcastBanner'
import { createClient } from '@/utils/supabase/client'

jest.mock('gsap', () => ({
  gsap: {
    set: jest.fn(),
    to: jest.fn((_: unknown, config?: { onComplete?: () => void }) => config?.onComplete?.()),
    fromTo: jest.fn(),
  },
}))

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(),
}))

const limitMock = jest.fn()
const orderMock = jest.fn()
const isMock = jest.fn()
const gteMock = jest.fn()
const notMock = jest.fn()
const eqMock = jest.fn()
const selectMock = jest.fn()
const fromMock = jest.fn()
const updateMock = jest.fn()
const readEq = jest.fn()
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>

function setupSupabase(data: any[] = []) {
  eqMock.mockReturnValue({ not: notMock })
  notMock.mockReturnValue({ gte: gteMock })
  gteMock.mockReturnValue({ is: isMock })
  isMock.mockReturnValue({ order: orderMock })
  orderMock.mockReturnValue({ limit: limitMock })
  limitMock.mockResolvedValue({ data })
  selectMock.mockReturnValue({ eq: eqMock })
  readEq.mockReturnThis()
  updateMock.mockReturnValue({ eq: readEq, is: jest.fn().mockResolvedValue({ error: null }) })
  fromMock.mockReturnValue({ select: selectMock, update: updateMock })
  mockCreateClient.mockReturnValue({ from: fromMock } as never)
}

describe('BroadcastBanner', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    sessionStorage.clear()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    })
  })

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers()
    })
    jest.restoreAllMocks()
    jest.useRealTimers()
    Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: originalMatchMedia })
  })

  it('renderiza anuncio recuperado desde notifications y permite cerrarlo', async () => {
    setupSupabase([
      {
        broadcast_id: 'b1',
        type: 'system_announcement',
        title: 'Servidor activo',
        body: 'Mesa abierta para todos',
        created_at: '2025-01-01T10:00:00.000Z',
      },
    ])

    render(<BroadcastBanner userId="user-1" />)

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(/servidor activo/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cerrar anuncio/i }))
    expect(updateMock).toHaveBeenCalledWith({ read_at: expect.any(String) })
    expect(readEq).toHaveBeenCalledWith('user_id', 'user-1')
    expect(readEq).toHaveBeenCalledWith('broadcast_id', 'b1')

    await waitFor(() => {
      expect(sessionStorage.getItem('dismissed-broadcasts:user-1')).toContain('b1')
    })
  })

  it('agrega un broadcast por evento socket-notification', async () => {
    setupSupabase([])
    render(<BroadcastBanner userId="user-1" />)

    fireEvent(window, new CustomEvent('socket-notification', {
      detail: {
        broadcastId: 'b2',
        type: 'promo',
        title: 'Promo flash',
        body: 'Fichas extra hoy',
        createdAt: '2025-01-01T10:00:00.000Z',
      },
    }))

    expect(await screen.findByText(/promo flash/i)).toBeInTheDocument()
    expect(screen.getByText(/fichas extra hoy/i)).toBeInTheDocument()
  })

  it('ignora eventos inválidos y no duplica broadcasts existentes', async () => {
    setupSupabase([])
    render(<BroadcastBanner userId="user-1" />)

    fireEvent(window, new CustomEvent('socket-notification', { detail: { title: 'Sin id' } }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    const event = new CustomEvent('socket-notification', {
      detail: {
        broadcastId: 'dedupe-1',
        type: 'maintenance',
        title: 'Mantenimiento breve',
        body: 'Volvemos pronto',
        createdAt: '2025-01-01T10:00:00.000Z',
      },
    })
    fireEvent(window, event)
    fireEvent(window, event)

    expect(await screen.findByText(/mantenimiento breve/i)).toBeInTheDocument()
    expect(screen.getAllByText(/mantenimiento breve/i)).toHaveLength(1)
    expect(screen.getByText('Mantenimiento')).toBeInTheDocument()
  })

  it('respeta broadcasts ya descartados en sessionStorage aunque venga JSON inválido', async () => {
    sessionStorage.setItem('dismissed-broadcasts:user-1', 'not-json')
    setupSupabase([
      {
        broadcast_id: 'stored-1',
        type: 'security',
        title: 'Alerta de seguridad',
        body: 'Revisa tu sesión',
        created_at: '2025-01-01T10:00:00.000Z',
      },
    ])

    render(<BroadcastBanner userId="user-1" />)
    expect(await screen.findByText(/alerta de seguridad/i)).toBeInTheDocument()
    expect(screen.getByText('Seguridad')).toBeInTheDocument()

    sessionStorage.setItem('dismissed-broadcasts:user-2', JSON.stringify(['stored-2']))
    setupSupabase([
      {
        broadcast_id: 'stored-2',
        type: 'promo',
        title: 'No visible',
        body: 'Ya cerrado',
        created_at: '2025-01-01T10:00:00.000Z',
      },
    ])
    render(<BroadcastBanner userId="user-2" />)

    await waitFor(() => expect(limitMock).toHaveBeenCalled())
    expect(screen.queryByText(/no visible/i)).not.toBeInTheDocument()
  })

  it('usa config default para tipos desconocidos y auto-descarta', async () => {
    setupSupabase([])
    render(<BroadcastBanner userId="user-1" />)

    fireEvent(window, new CustomEvent('socket-notification', {
      detail: {
        broadcastId: 'unknown-type',
        type: 'unknown_type',
        title: 'Tipo desconocido',
        body: 'Debe renderizar igual',
        createdAt: '2025-01-01T10:00:00.000Z',
      },
    }))

    expect(await screen.findByText(/tipo desconocido/i)).toBeInTheDocument()
    expect(screen.getByText('Anuncio')).toBeInTheDocument()

    act(() => {
      jest.advanceTimersByTime(15_000)
    })

    await waitFor(() => {
      expect(sessionStorage.getItem('dismissed-broadcasts:user-1')).toContain('unknown-type')
    })
    expect(updateMock).not.toHaveBeenCalled()
  })

  const announcement = {
    broadcast_id: 'aviso', type: 'security', title: 'Cambio de cuenta',
    body: 'Verifica tu correo', created_at: '2026-01-01T00:00:00Z',
  }

  function receiveAnnouncement() {
    fireEvent(window, new CustomEvent('socket-notification', {
      detail: { ...announcement, broadcastId: 'aviso', title: 'Aviso en directo' },
    }))
  }

  it('un historial tardío de otra cuenta no aparece ni puede marcarse como leído', async () => {
    setupSupabase([])
    let resolveHistory!: (response: { data: typeof announcement[] }) => void
    limitMock.mockReturnValueOnce(new Promise(resolve => { resolveHistory = resolve }))
    const { rerender } = render(<BroadcastBanner userId="a" />)
    rerender(<BroadcastBanner userId="b" />)
    await act(async () => { resolveHistory({ data: [announcement] }) })
    expect(eqMock).toHaveBeenLastCalledWith('user_id', 'b')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('separa los descartes de dos cuentas que usan la misma pestaña', async () => {
    setupSupabase([announcement])
    const { rerender } = render(<BroadcastBanner userId="a" />)
    fireEvent.click(await screen.findByRole('button', { name: /cerrar anuncio/i }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    rerender(<BroadcastBanner userId="b" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Cambio de cuenta')
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(readEq).toHaveBeenCalledWith('user_id', 'a')
  })

  it('el historial no sustituye el aviso sobrevenido ni reinicia sus 15 segundos', async () => {
    setupSupabase([announcement])
    render(<BroadcastBanner userId="a" />)
    receiveAnnouncement()
    act(() => { jest.advanceTimersByTime(14_999) })
    await act(async () => { await limitMock.mock.results[0].value })
    expect(screen.getByRole('alert')).toHaveTextContent('Aviso en directo')
    act(() => { jest.advanceTimersByTime(1) })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('con movimiento reducido cierra sin animar aunque fallen la sesión y la red', async () => {
    setupSupabase([announcement])
    jest.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList)
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('Sin cuota') })
    updateMock.mockReturnValueOnce({ eq: readEq, is: jest.fn().mockRejectedValue(Error('Sin red')) })
    render(<BroadcastBanner userId="a" />)
    fireEvent.click(await screen.findByRole('button', { name: /cerrar anuncio/i }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(updateMock).toHaveBeenCalledTimes(1)
    expect(gsap.to).not.toHaveBeenCalled()
  })

  it('no consulta Supabase sin userId', () => {
    render(<BroadcastBanner userId="" />)

    receiveAnnouncement()
    fireEvent.click(screen.getByRole('button', { name: /cerrar anuncio/i }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockCreateClient).not.toHaveBeenCalled()
  })
})
