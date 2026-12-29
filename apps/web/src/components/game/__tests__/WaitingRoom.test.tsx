import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { Room } from '@colyseus/sdk'
import { WaitingRoom, type WaitingPlayer } from '../WaitingRoom'

jest.mock('@/hooks/use-community', () => ({
  useCommunity: () => ({ presence: { available: [] }, send: jest.fn(), offline: false }),
}))

function makeRoom(sessionId = 'p1'): Room {
  return {
    sessionId,
    send: jest.fn(),
  } as unknown as Room
}

function makePlayers(overrides: Partial<WaitingPlayer>[] = []): WaitingPlayer[] {
  const base: WaitingPlayer[] = [
    { id: 'p1', nickname: 'Ana', chips: 6_000_000, isReady: false },
    { id: 'p2', nickname: 'Beto', chips: 5_000_000, isReady: true },
  ]
  return base.map((p, i) => ({ ...p, ...(overrides[i] ?? {}) }))
}

const baseProps = {
  maxPlayers: 7,
  requiredPlayers: 3,
  countdown: -1,
  minPique: 500_000,
  proposedPique: 0,
  proposedPiqueBy: '',
  piqueVotesFor: 0,
  piqueVotesAgainst: 0,
  piqueVotersTotal: 0,
  hasVotedPique: false,
  onVoted: jest.fn(),
  showPiqueOptions: false,
  onTogglePiqueOptions: jest.fn(),
  insufficientBalance: null,
}

describe('WaitingRoom', () => {
  it('agrupa el aforo y la invitación en el encabezado de jugadores', () => {
    const room = Object.assign(makeRoom(), { roomId: 'mesa-azul' })
    const props = { ...baseProps, communityUserId: 'me', room, players: makePlayers() }
    const { rerender } = render(<WaitingRoom {...props} />)
    const group = screen.getByRole('group', { name: /Jugadores/ })
    expect(within(group).getByRole('heading')).toHaveTextContent('Jugadores 2/7')
    expect(within(group).getByRole('button', { name: 'Invitar' })).toHaveAttribute('aria-haspopup', 'dialog')
    for (const override of [{ countdown: 3 }, { maxPlayers: 2 }, { players: makePlayers([{ connected: false }]) },
      { players: makePlayers([{ isWaiting: true }]) }, { players: makePlayers().slice(1) }]) {
      rerender(<WaitingRoom {...props} {...override} />)
      expect(screen.queryByRole('button', { name: 'Invitar' })).toBeNull()
    }
  })

  it('muestra el título, el pique mínimo y la lista de jugadores', () => {
    render(<WaitingRoom {...baseProps} room={makeRoom()} players={makePlayers()} />)

    expect(screen.getByText('Sala de espera')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Sala de espera' })).toBeInTheDocument()
    // Pique mínimo 500.000 centavos → 5.000 fichas; banda 200.000 centavos → 2.000 fichas (minPique < 1M).
    const room = screen.getByTestId('waiting-room')
    expect(room).toHaveTextContent(/100.000 fichas por jugador y mano/i)
    expect(room.textContent).toContain('5.000 fichas')
    expect(room.textContent).toContain('2.000 fichas')

    const p1 = screen.getByTestId('waiting-player-p1')
    expect(within(p1).getByText('Ana')).toBeInTheDocument()
    expect(within(p1).getByText('No listo')).toBeInTheDocument()
    expect(within(p1).getByText('(tú)')).toBeInTheDocument()
    expect(p1).toHaveAttribute('data-ready', 'false')

    const p2 = screen.getByTestId('waiting-player-p2')
    expect(within(p2).getByText('Listo')).toBeInTheDocument()
    expect(p2).toHaveAttribute('data-ready', 'true')
  })

  it('usa la banda de 500.000 cuando el pique mínimo es alto', () => {
    render(<WaitingRoom {...baseProps} room={makeRoom()} players={makePlayers()} minPique={1_000_000} />)
    // Pique mínimo 1.000.000 centavos → 10.000 fichas; banda 500.000 centavos → 5.000 fichas por jugador.
    const room = screen.getByTestId('waiting-room')
    expect(room.textContent).toContain('10.000 fichas')
    expect(room.textContent).toContain('5.000 fichas')
  })

  it('pinta puestos libres hasta alcanzar el mínimo requerido', () => {
    render(<WaitingRoom {...baseProps} room={makeRoom()} players={makePlayers()} requiredPlayers={3} />)
    // 2 jugadores, mínimo 3 → 1 puesto libre.
    expect(screen.getAllByText('Puesto libre')).toHaveLength(1)
  })

  it('espera el asiento propio antes de ofrecer acciones al entrar o reconectar', () => {
    const room = makeRoom()
    const props = { ...baseProps, room, requiredPlayers: 2 }
    const { rerender } = render(<WaitingRoom {...props} players={[]} />)
    expect(screen.queryByRole('button', { name: /estoy listo/i })).toBeNull()

    for (const players of [
      makePlayers().slice(1),
      makePlayers([{ connected: false, isReady: true }]),
      makePlayers([{ isWaiting: true }]),
    ]) {
      rerender(<WaitingRoom {...props} players={players} />)
      expect(screen.getByText('Confirmando tu asiento…')).toBeVisible()
      expect(screen.queryByRole('button', { name: /estoy listo|proponer otro pique/i })).toBeNull()
      rerender(<WaitingRoom {...props} players={players} proposedPique={1_000_000} proposedPiqueBy="p2" />)
      expect(screen.queryByRole('button', { name: /aceptar|rechazar/i })).toBeNull()
    }

    expect(room.send).not.toHaveBeenCalled()
    rerender(<WaitingRoom {...props} players={makePlayers([{}, { isWaiting: true }])} />)
    expect(screen.getByText(/Falta 1 jugador para empezar/)).toBeVisible()
    expect(screen.queryByText('Confirmando tu asiento…')).toBeNull()
    rerender(<WaitingRoom {...props} players={makePlayers()} />)
    expect(screen.getByText('Listos 1 de 2')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Estoy listo' }))
    expect(room.send).toHaveBeenCalledTimes(1)
    expect(room.send).toHaveBeenCalledWith('toggleReady', { isReady: true })
  })

  it('permite marcarse listo y luego deja de estarlo según el estado local', () => {
    const notReadyRoom = makeRoom('p1')
    const { rerender } = render(
      <WaitingRoom {...baseProps} room={notReadyRoom} players={makePlayers()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /estoy listo/i }))
    expect((notReadyRoom.send as jest.Mock)).toHaveBeenCalledWith('toggleReady', { isReady: true })

    // Ahora el jugador local está listo: el botón cambia a "Ya no estoy listo".
    rerender(
      <WaitingRoom
        {...baseProps}
        room={notReadyRoom}
        players={makePlayers([{ isReady: true }])}
      />,
    )
    const toggleOff = screen.getByRole('button', { name: /ya no estoy listo/i })
    fireEvent.click(toggleOff)
    expect((notReadyRoom.send as jest.Mock)).toHaveBeenCalledWith('toggleReady', { isReady: false })
  })

  it('muestra el aviso de saldo insuficiente y explica cómo recargar en la billetera', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers()}
        insufficientBalance={{ message: 'Te falta saldo para el pique' }}
      />,
    )

    expect(screen.getByText('Te falta saldo para el pique')).toBeInTheDocument()
    expect(screen.getByText(/una sola vez/i)).toHaveTextContent(/billetera/i)
    expect(screen.queryByRole('button', { name: /cargar saldo/i })).not.toBeInTheDocument()
    // El botón principal queda deshabilitado con "Saldo insuficiente".
    expect(screen.getByRole('button', { name: 'Saldo insuficiente' })).toBeDisabled()
    // No aparece el botón de listo mientras no hay saldo.
    expect(screen.queryByRole('button', { name: /estoy listo/i })).not.toBeInTheDocument()
  })

  it('indica que falta 1 jugador cuando falta exactamente uno para el mínimo', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers().slice(0, 1)}
        requiredPlayers={2}
      />,
    )
    expect(screen.getByText(/Falta 1 jugador para empezar/)).toBeInTheDocument()
  })

  it('indica cuántos jugadores faltan cuando falta más de uno', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers().slice(0, 1)}
        requiredPlayers={4}
      />,
    )
    expect(screen.getByText(/Faltan 3 jugadores para empezar/)).toBeInTheDocument()
  })

  it('muestra cuántos están listos cuando hay mínimo pero faltan confirmaciones', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers([{ isReady: false }, { isReady: true }])}
        requiredPlayers={2}
      />,
    )
    expect(screen.getByText(/Listos 1 de 2/)).toBeInTheDocument()
  })

  it('no muestra línea de estado cuando todos están listos y no hay cuenta regresiva', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers([{ isReady: true }, { isReady: true }])}
        requiredPlayers={2}
      />,
    )
    expect(screen.queryByText(/Listos/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('waiting-countdown')).not.toBeInTheDocument()
  })

  it('muestra la cuenta regresiva cuando el contador está entre 1 y 5', () => {
    render(
      <WaitingRoom
        {...baseProps}
        room={makeRoom()}
        players={makePlayers([{ isReady: true }, { isReady: true }])}
        requiredPlayers={2}
        countdown={3}
      />,
    )
    const countdown = screen.getByTestId('waiting-countdown')
    expect(countdown).toHaveTextContent('La partida empieza en')
    expect(countdown).toHaveTextContent('3')
  })

  describe('propuesta de pique y votación', () => {
    it('muestra la propuesta de otro jugador con botones de voto', () => {
      const room = makeRoom('p1')
      render(
        <WaitingRoom
          {...baseProps}
          room={room}
          players={makePlayers()}
          proposedPique={1_000_000}
          proposedPiqueBy="p2"
          piqueVotesFor={1}
          piqueVotesAgainst={0}
          piqueVotersTotal={2}
        />,
      )

      expect(screen.getByText(/Beto propone/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }))
      expect((room.send as jest.Mock)).toHaveBeenCalledWith('vote_pique', { approve: true })
      expect(baseProps.onVoted).toHaveBeenCalled()
    })

    it('envía rechazo al votar en contra', () => {
      const room = makeRoom('p1')
      const onVoted = jest.fn()
      render(
        <WaitingRoom
          {...baseProps}
          onVoted={onVoted}
          room={room}
          players={makePlayers()}
          proposedPique={1_000_000}
          proposedPiqueBy="p2"
          piqueVotersTotal={2}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }))
      expect((room.send as jest.Mock)).toHaveBeenCalledWith('vote_pique', { approve: false })
      expect(onVoted).toHaveBeenCalled()
    })

    it('muestra "Voto registrado" cuando ya votó y no es el proponente', () => {
      render(
        <WaitingRoom
          {...baseProps}
          room={makeRoom('p1')}
          players={makePlayers()}
          proposedPique={1_000_000}
          proposedPiqueBy="p2"
          hasVotedPique
          piqueVotersTotal={2}
        />,
      )
      expect(screen.getByText('Voto registrado')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Aceptar' })).not.toBeInTheDocument()
    })

    it('muestra "Propusiste" sin botones de voto para el proponente', () => {
      render(
        <WaitingRoom
          {...baseProps}
          room={makeRoom('p1')}
          players={makePlayers()}
          proposedPique={2_000_000}
          proposedPiqueBy="p1"
          piqueVotersTotal={2}
        />,
      )
      expect(screen.getByText(/Propusiste/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Aceptar' })).not.toBeInTheDocument()
      expect(screen.queryByText('Voto registrado')).not.toBeInTheDocument()
    })

    it('usa "Jugador" como proponente cuando el id no está en la lista', () => {
      render(
        <WaitingRoom
          {...baseProps}
          room={makeRoom('p1')}
          players={makePlayers()}
          proposedPique={1_000_000}
          proposedPiqueBy="fantasma"
          piqueVotersTotal={2}
        />,
      )
      expect(screen.getByText(/Jugador propone/)).toBeInTheDocument()
    })

    it('abre las opciones de pique al pulsar "Proponer otro pique"', () => {
      const onTogglePiqueOptions = jest.fn()
      render(
        <WaitingRoom
          {...baseProps}
          room={makeRoom('p1')}
          players={makePlayers()}
          onTogglePiqueOptions={onTogglePiqueOptions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Proponer otro pique' }))
      expect(onTogglePiqueOptions).toHaveBeenCalledWith(true)
    })

    it('muestra las opciones de pique y envía la propuesta elegida', () => {
      const room = makeRoom('p1')
      const onTogglePiqueOptions = jest.fn()
      render(
        <WaitingRoom
          {...baseProps}
          room={room}
          players={makePlayers()}
          showPiqueOptions
          onTogglePiqueOptions={onTogglePiqueOptions}
        />,
      )

      // La opción igual al pique mínimo (500.000 centavos = 5.000 fichas) queda deshabilitada.
      expect(screen.getByRole('button', { name: '5.000 fichas' })).toBeDisabled()

      fireEvent.click(screen.getByRole('button', { name: '10.000 fichas' }))
      expect((room.send as jest.Mock)).toHaveBeenCalledWith('propose_pique', { amount: 1_000_000 })
      expect(onTogglePiqueOptions).toHaveBeenCalledWith(false)

      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
      expect(onTogglePiqueOptions).toHaveBeenCalledWith(false)
    })
  })

  it('oculta controles de sala cuando no hay room (solo mesa y jugadores)', () => {
    render(<WaitingRoom {...baseProps} room={null} players={makePlayers()} />)
    expect(screen.getByText('Sala de espera')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /estoy listo/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Proponer otro pique' })).not.toBeInTheDocument()
  })
})

const mockStatus = jest.fn()
jest.mock('@/app/actions/transfer', () => ({ getBetaTransferStatus: () => mockStatus() }))

describe('envío en sala de espera', () => {
  beforeEach(() => {
    mockStatus.mockReset().mockResolvedValue({ used: false })
  })

  function showTable(players = makePlayers()) {
    const unsubscribe = jest.fn()
    const onMessage = jest.fn(() => unsubscribe)
    const room = { ...makeRoom(), onMessage } as unknown as Room
    const props = { ...baseProps, room, players }
    const view = render(<WaitingRoom {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Enviar fichas' }))
    return { unsubscribe, room, onMessage, props, ...view }
  }

  it('exige comprobar el cupo de billetera antes de permitir un envío', async () => {
    mockStatus.mockResolvedValueOnce({ used: true })
    showTable()
    expect(await screen.findByText(/ya utilizaste tu único envío/i)).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it.each([false, true])('bloquea si no hay respuesta de estado, excepción %s', async (throws) => {
    if (throws) mockStatus.mockRejectedValueOnce(new Error('internal'))
    else mockStatus.mockResolvedValueOnce({ error: 'Servicio no disponible' })
    showTable()
    expect(await screen.findByRole('alert')).not.toHaveTextContent('internal')
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('descarta respuestas de otro intento y envía solo a la sesión seleccionada', async () => {
    const { room, onMessage, unsubscribe } = showTable()
    const select = await screen.findByRole('combobox')
    expect(screen.queryByRole('option', { name: 'Ana' })).not.toBeInTheDocument()
    fireEvent.change(select, { target: { value: 'p2' } })
    fireEvent.change(screen.getByLabelText('Cantidad de fichas'), { target: { value: '10000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(/10.000 fichas a Beto/)
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar envío' }))
    expect(room.send).toHaveBeenCalledWith('beta-transfer', {
      recipientSessionId: 'p2', amountCents: 1_000_000, operationId: expect.any(String),
    })
    const { operationId } = (room.send as jest.Mock).mock.calls[0][1]
    expect(onMessage).toHaveBeenCalledWith('beta-transfer-result', expect.any(Function))
    const receive = (onMessage as jest.Mock).mock.calls[0][1]
    const receipt = { success: true, amountCents: 1_000_000, senderBalanceAfter: 5_000_000 }
    receive({ ...receipt, operationId: 'otro' })
    expect(screen.queryByText('Envío confirmado')).not.toBeInTheDocument()
    receive({ ...receipt, operationId })
    expect(await screen.findByText('Envío confirmado')).toBeInTheDocument()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('cancela el oyente de la sala al terminar la espera de confirmación', async () => {
    jest.useFakeTimers()
    try {
      const { room, unsubscribe, unmount } = showTable()
      fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'p2' } })
      fireEvent.change(screen.getByLabelText('Cantidad de fichas'), { target: { value: '1000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar envío' }))
      await act(() => jest.advanceTimersByTimeAsync(15_000))
      expect(unsubscribe).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
      fireEvent.click(screen.getByRole('button', { name: 'Revisar envío pendiente' }))
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
      const calls = (room.send as jest.Mock).mock.calls
      expect(calls[0]).toEqual(calls[1])
      unmount()
      expect(unsubscribe).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })

  it('conserva la orden sin reenviar a otro asiento si Beto se desconecta tras un fallo', async () => {
    const players = makePlayers()
    const { props, room, onMessage, rerender } = showTable(players)
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'p2' } })
    fireEvent.change(screen.getByLabelText('Cantidad de fichas'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar envío' }))
    const request = (room.send as jest.Mock).mock.calls[0][1]
    const receive = (onMessage as jest.Mock).mock.calls[0][1]
    receive({ operationId: request.operationId, success: false, retryable: true, error: 'Sin confirmar' })
    await screen.findByRole('button', { name: 'Reintentar envío' })

    for (const id of ['p3', 'p2']) {
      const others = players.map(p => p.id === 'p2' ? { ...p, id, connected: id !== 'p2' } : p)
      rerender(<WaitingRoom {...props} players={others} />)
      expect(screen.getByRole('dialog')).toHaveTextContent(/historial/i)
      expect(screen.queryByRole('button', { name: /Reintentar envío|Editar/ })).toBeNull()
    }

    rerender(<WaitingRoom {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(room.send).toHaveBeenCalledTimes(2)
    expect(room.send).toHaveBeenLastCalledWith('beta-transfer', request)
  })

  it('no admite destinatario ausente, su salida al confirmar ni cuenta atrás', async () => {
    const players = [...makePlayers(), { id: 'p3', nickname: 'Caro', chips: 5_000_000, isReady: false, connected: true }]
    const { props, rerender, room } = showTable(players)
    const select = await screen.findByRole('combobox')
    fireEvent.change(screen.getByLabelText('Cantidad de fichas'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/jugador/i)
    fireEvent.change(select, { target: { value: 'p2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revisar envío' }))
    const dialog = screen.getByRole('dialog')
    const remaining = players.map(player => player.id === 'p2' ? { ...player, connected: false } : player)
    rerender(<WaitingRoom {...props} players={remaining} />)
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('El jugador salió de la mesa')
    expect(screen.queryByRole('button', { name: 'Confirmar envío' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Editar' }))
    expect(within(dialog).getByRole('option', { name: 'Caro' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: 'Beto' })).toBeNull()
    rerender(<WaitingRoom {...props} players={remaining} countdown={4} />)
    expect(screen.queryByRole('button', { name: 'Enviar fichas' })).not.toBeInTheDocument()
    expect(room.send).not.toHaveBeenCalled()
  })
})

it('usa el aforo de la sala mientras carga el estado del servidor', () => {
  const room = Object.assign(makeRoom(), { roomId: 'verde' })
  const props = { ...baseProps, room, communityUserId: 'yo', players: makePlayers() }
  const { rerender } = render(<WaitingRoom {...props} />)
  expect(screen.getByRole('button', { name: 'Invitar' })).toBeVisible()
  rerender(<WaitingRoom {...props} room={Object.assign(room, { state: { maxPlayers: 2 } })} />)
  expect(screen.queryByRole('button', { name: 'Invitar' })).toBeNull()
})
