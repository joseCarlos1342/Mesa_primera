import { useParams } from 'next/navigation'

import { act } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import SpectatePage from '../page'
import { client } from '@/lib/colyseus'
import { generateSupervisionToken } from '@/app/actions/admin-supervision'

jest.mock('next/navigation', () => ({
  useParams: jest.fn(() => ({ roomId: 'room-123' })),
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...props}>{children}</a>,
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function MockVoiceChat(props: { roomName: string; username: string }) {
    return <div data-testid="voice-chat">Voice {props.roomName} {props.username}</div>
  },
}))

jest.mock('@/components/game/ManoIcon', () => ({
  ManoIcon: () => <span>MANO</span>,
}))

jest.mock('@/lib/colyseus', () => ({
  client: {
    joinById: jest.fn(),
  },
}))

jest.mock('@/app/actions/admin-supervision', () => ({
  generateSupervisionToken: jest.fn(),
}))

jest.mock('@/app/actions/admin-sanctions', () => ({
  createSanction: jest.fn(),
}))

const mockJoinById = client.joinById as jest.MockedFunction<typeof client.joinById>
const mockGenerateSupervisionToken = generateSupervisionToken as jest.MockedFunction<typeof generateSupervisionToken>
const { createSanction: mockCreateSanction } = jest.requireMock('@/app/actions/admin-sanctions') as { createSanction: jest.Mock }

let stateHandler: ((state: unknown) => void) | undefined
let errorHandler: ((code: number, message?: string) => void) | undefined
let leaveHandler: (() => void) | undefined
const messageHandlers = new Map<string, (data: unknown) => void>()
const send = jest.fn()
const leave = jest.fn()

function makeRoom() {
  return {
    send,
    leave,
    onError: jest.fn((handler) => {
      errorHandler = handler
    }),
    onLeave: jest.fn((handler) => {
      leaveHandler = handler
    }),
    onMessage: jest.fn((type: string, handler: (data: unknown) => void) => {
      if (type === 'admin:overview') stateHandler = handler
      messageHandlers.set(type, handler)
    }),
  }
}

function emitState(overrides: Record<string, unknown> = {}) {
  act(() => {
    stateHandler?.({
      phase: 'EN JUEGO',
      pot: 1000,
      piquePot: 250,
      players: [
        { id: 'player-1', nickname: 'Ana', connected: true },
        { id: 'player-2', nickname: 'Beto', connected: false },
      ],
      ...overrides,
    })
  })
}

describe('SpectatePage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useRealTimers()
    stateHandler = undefined
    errorHandler = undefined
    leaveHandler = undefined
    messageHandlers.clear()
    jest.spyOn(window, 'confirm').mockReturnValue(true)
    mockGenerateSupervisionToken.mockResolvedValue({ token: 'supervision-token' })
    mockJoinById.mockResolvedValue(makeRoom() as never)
    mockCreateSanction.mockResolvedValue({ id: 'sanction-1' } as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('no solicita credenciales sin sala y permite salir del error', async () => {
    jest.mocked(useParams).mockReturnValue({ roomId: '' })
    try {
      render(<SpectatePage />)
      expect(mockGenerateSupervisionToken).not.toHaveBeenCalled()
      expect(screen.getByRole('link', { name: /volver a alertas/i })).toHaveAttribute('href', '/admin/alerts')
    } finally {
      jest.mocked(useParams).mockReturnValue({ roomId: 'room-123' })
    }
  })

  it.each(['token', 'entrada', 'rechazo'])('abandona la supervisión si la respuesta de %s llega tras salir', async stage => {
    const token = Promise.withResolvers<{ token: string }>()
    const join = Promise.withResolvers<ReturnType<typeof makeRoom>>()
    if (stage === 'token') mockGenerateSupervisionToken.mockReturnValueOnce(token.promise)
    else mockJoinById.mockReturnValueOnce(join.promise as unknown as ReturnType<typeof client.joinById>)
    const page = render(<SpectatePage />)
    if (stage !== 'token') await waitFor(() => expect(mockJoinById).toHaveBeenCalledTimes(1))
    page.unmount()
    const room = makeRoom()
    await act(async () => {
      if (stage === 'token') token.resolve({ token: 'caducado' })
      else if (stage === 'entrada') join.resolve(room)
      else join.reject(new Error('Sala desconectada'))
    })
    if (stage === 'token') expect(mockJoinById).not.toHaveBeenCalled()
    if (stage === 'entrada') expect(leave).toHaveBeenCalledWith(true)
    expect(leave).toHaveBeenCalledTimes(stage === 'entrada' ? 1 : 0)
    expect(room.onMessage).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('reactiva solo al jugador silenciado y espera la confirmación del motor', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()
    act(() => messageHandlers.get('admin:moderation-state')!({ mutedPlayerIds: ['player-1'] }))
    const unmute = screen.getByRole('button', { name: 'Unmute' })
    expect(unmute).toHaveAttribute('title', 'Reactivar voz')
    fireEvent.click(unmute)
    expect(send).toHaveBeenCalledWith('admin:unmute', { playerId: 'player-1', reason: 'Moderación de voz' })
    act(() => messageHandlers.get('admin:unmute-failed')!({}))
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo confirmar la reactivación')
    expect(unmute).toHaveTextContent('Unmute')
    fireEvent.click(unmute)
    act(() => messageHandlers.get('admin:unmuted')!({ playerId: 'player-1' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Mute' })).toHaveLength(2)
    act(() => messageHandlers.get('admin:moderation-state')!({ mutedPlayerIds: ['player-2'] }))
    expect(screen.getByTitle('Reactivar voz')).toHaveTextContent('Unmute')
    act(() => messageHandlers.get('admin:moderation-state')!({}))
    expect(screen.queryByTitle('Reactivar voz')).toBeNull()
  })

  it('descarta los mensajes y errores antiguos al supervisar otra sala', async () => {
    const page = render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()
    const previous = new Map(messageHandlers)
    const oldError = errorHandler!
    const oldLeave = leaveHandler!
    jest.mocked(useParams).mockReturnValue({ roomId: 'room-456' })
    try {
      page.rerender(<SpectatePage />)
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
      expect(leave).toHaveBeenCalledTimes(1)
      emitState({ phase: 'LOBBY', players: [{ id: 'p3', nickname: 'Luz', connected: true }] })
      act(() => {
        oldError(4001, 'Error antiguo')
        oldLeave()
        previous.get('admin:overview')!({ phase: 'ANTERIOR', players: [] })
        previous.get('admin:moderation-state')!({ mutedPlayerIds: ['p3'] })
        previous.get('admin:moderation-blocked')!({ reason: 'active_hand_requires_manual_review' })
        previous.get('admin:mute-failed')!({})
        previous.get('admin:unmute-failed')!({})
      })
      expect(screen.getByText('Luz')).toBeVisible()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText(/no fue retirado/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Mute' })).toBeVisible()
      act(() => {
        messageHandlers.get('admin:moderation-state')!({ mutedPlayerIds: ['p3'] })
        previous.get('admin:unmuted')!({ playerId: 'p3' })
      })
      expect(screen.getByRole('button', { name: 'Unmute' })).toBeVisible()
    } finally {
      jest.mocked(useParams).mockReturnValue({ roomId: 'room-123' })
    }
  })

  it('genera token, entra como espectador y renderiza estado sin exponer cartas', async () => {
    render(<SpectatePage />)

    await waitFor(() => expect(mockGenerateSupervisionToken).toHaveBeenCalledWith('room-123'))
    expect(mockJoinById).toHaveBeenCalledWith('room-123', {
      spectator: true,
      supervisionToken: 'supervision-token',
    })

    expect(send).toHaveBeenCalledWith('admin:request-overview')
    emitState()

    expect(await screen.findByRole('heading', { name: /modo espectador/i })).toBeInTheDocument()
    expect(screen.getByText('EN JUEGO')).toBeInTheDocument()
    expect(screen.queryByText('$1250')).not.toBeInTheDocument()
    expect(screen.queryByText('Ana subió la apuesta')).not.toBeInTheDocument()
    expect(screen.getByText(/Admin Blindness activo/)).toBeInTheDocument()
    expect(screen.getByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('Beto')).toBeInTheDocument()
    expect(screen.queryByText('MANO')).not.toBeInTheDocument()
    expect(screen.queryByText('BOTADO')).not.toBeInTheDocument()
    expect(screen.getByTestId('voice-chat')).toHaveTextContent('Voice room-123 Soporte')
  })

  it('renderiza jugador desconectado con estilo atenuado', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()

    const betoCard = screen.getByText('Beto').closest('.rounded-xl')
    expect(betoCard).toHaveClass('bg-adm-danger/10', 'border-adm-danger/30')
    expect(betoCard).toHaveClass('opacity-40')
  })

  it('envia acciones de mute y kick confirmadas', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()

    fireEvent.click(screen.getAllByRole('button', { name: /mute/i })[0])
    expect(send).toHaveBeenCalledWith('admin:mute', { playerId: 'player-1', reason: 'Moderación de voz' })
    act(() => messageHandlers.get('admin:mute-failed')?.({ playerId: 'player-1' }))
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo silenciar')

    fireEvent.click(screen.getAllByRole('button', { name: /kick/i })[0])
    expect(window.confirm).toHaveBeenCalledWith('¿Retirar a este jugador? La mano en curso se cancelará y se devolverán los aportes.')
    expect(send).toHaveBeenCalledWith('admin:kick', { playerId: 'player-1' })
  })

  it('en el lobby pide confirmar el retiro sin mencionar la mano', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState({ phase: 'LOBBY' })

    fireEvent.click(screen.getAllByRole('button', { name: /kick/i })[0])
    expect(window.confirm).toHaveBeenCalledWith('¿Retirar a este jugador de la mesa?')
    expect(send).toHaveBeenCalledWith('admin:kick', { playerId: 'player-1' })
  })

  it('no expulsa al jugador si el admin cancela la confirmación', async () => {
    ;(window.confirm as jest.Mock).mockReturnValueOnce(false)
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()

    fireEvent.click(screen.getAllByRole('button', { name: /kick/i })[0])

    expect(send).not.toHaveBeenCalledWith('admin:kick', expect.anything())
  })

  it('usa valores por defecto cuando el estado no trae acción ni pique', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState({
      phase: 'LOBBY',
      piquePot: 0,
      players: [{ id: 'player-1', nickname: 'Ana', connected: true }],
    })

    expect(screen.getByText('LOBBY')).toBeInTheDocument()
    expect(screen.queryByText('$1000')).not.toBeInTheDocument()
    expect(screen.queryByText('Ana subió la apuesta')).not.toBeInTheDocument()
    expect(screen.queryByText('MANO')).not.toBeInTheDocument()
  })

  it('mantiene deshabilitada la sanción desde la sala y explica dónde aplicarla', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()

    const buttons = screen.getAllByRole('button', { name: /sancionar/i })
    expect(buttons).toHaveLength(2)
    buttons.forEach(button => expect(button).toBeDisabled())
    fireEvent.click(buttons[0])
    expect(screen.queryByRole('heading', { name: /aplicar sanción/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Las sanciones desde esta sala están deshabilitadas/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Usuarios' })).toHaveAttribute('href', '/admin/users')
    expect(mockCreateSanction).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalledWith('admin:kick', expect.anything())
  })

  it('avisa si no se pudo confirmar el cierre de la sala', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()
    act(() => { messageHandlers.get('admin:moderation-blocked')?.({ reason: 'voice_not_confirmed' }) })
    expect(screen.getByText(/no se confirmó la desconexión de voz/i)).toBeInTheDocument()
    act(() => { messageHandlers.get('admin:moderation-blocked')?.({ reason: 'close_not_confirmed' }) })
    expect(screen.getByText(/No se confirmó el cierre/)).toBeInTheDocument()
  })

  it('avisa que el jugador sigue en la mesa si el servidor bloquea la retirada en mano activa', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(stateHandler).toBeDefined())
    emitState()
    expect(screen.queryByText(/no fue retirado/)).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: /kick/i })[0])
    act(() => { messageHandlers.get('admin:moderation-blocked')?.({ reason: 'otro_motivo' }) })
    expect(screen.queryByText(/no fue retirado/)).not.toBeInTheDocument()
    act(() => { messageHandlers.get('admin:moderation-blocked')?.({ reason: 'active_hand_requires_manual_review' }) })

    expect(await screen.findByText(/El jugador no fue retirado/)).toBeInTheDocument()
    expect(screen.getByText(/bloqueada para revisión manual/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cerrar aviso/i }))
    expect(screen.queryByText(/no fue retirado/)).not.toBeInTheDocument()
  })

  it('muestra el resumen tardío y conserva una desconexión real', async () => {
    jest.useFakeTimers()
    try {
      render(<SpectatePage />)
      await waitFor(() => expect(stateHandler).toBeDefined())
      act(() => { jest.advanceTimersByTime(10_000) })
      expect(screen.getByText(/No se recibió el resumen/)).toBeVisible()
      emitState()
      expect(screen.getByText('Ana')).toBeVisible()
      act(() => { leaveHandler?.() })
      emitState()
      expect(screen.getByText('Desconectado de la sala')).toBeVisible()
    } finally {
      jest.useRealTimers()
    }
  })

  it('muestra errores de conexion y desconexion', async () => {
    const { rerender } = render(<SpectatePage />)
    await waitFor(() => expect(errorHandler).toBeDefined())

    act(() => {
      errorHandler?.(4001, 'Sala cerrada')
    })
    expect(await screen.findByText('Sala cerrada')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /volver a alertas/i })).toHaveAttribute('href', '/admin/alerts')

    mockJoinById.mockResolvedValue(makeRoom() as never)
    rerender(<SpectatePage />)
    act(() => {
      leaveHandler?.()
    })
    expect(await screen.findByText('Desconectado de la sala')).toBeInTheDocument()
  })

  it('usa mensajes de fallback para errores sin detalle', async () => {
    render(<SpectatePage />)
    await waitFor(() => expect(errorHandler).toBeDefined())

    act(() => {
      errorHandler?.(4001)
    })

    expect(await screen.findByText('Error de conexión')).toBeInTheDocument()
  })

  it('muestra error si no puede conectarse', async () => {
    mockJoinById.mockRejectedValue(new Error('token inválido'))

    render(<SpectatePage />)

    expect(await screen.findByText('token inválido')).toBeInTheDocument()
  })

  it('usa mensaje de fallback si la conexión rechaza sin error', async () => {
    mockJoinById.mockRejectedValue({})

    render(<SpectatePage />)

    expect(await screen.findByText('No se pudo conectar a la sala')).toBeInTheDocument()
  })

  it('abandona la sala al desmontar', async () => {
    const { unmount } = render(<SpectatePage />)
    await waitFor(() => expect(mockJoinById).toHaveBeenCalled())

    unmount()

    expect(leave).toHaveBeenCalledWith(true)
  })
})
