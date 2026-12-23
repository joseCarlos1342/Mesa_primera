import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { Room } from '@colyseus/sdk'
import { WaitingRoom, type WaitingPlayer, type WaitingRoomLobby } from '../WaitingRoom'

function makeRoom(sessionId: string): Room {
  return { sessionId, send: jest.fn() } as unknown as Room
}

const players: WaitingPlayer[] = [
  { id: 'p1', nickname: 'Ana', chips: 6_000_000, isReady: true },
  { id: 'p2', nickname: 'Beto', chips: 5_000_000, isReady: false },
  { id: 'p3', nickname: 'Carla', chips: 0, isReady: false, lobbyStatus: 'broke_choosing' },
]

const noLobby: WaitingRoomLobby = {
  spectatorVoteTargetId: '', spectatorVotesFor: 0, spectatorVotersTotal: 0,
  rechargeWaitVoting: false, rechargeWaitTargetIds: [], rechargeWaitVotesWait: 0, rechargeWaitVotesNoWait: 0,
  rechargeWaitVotersTotal: 0, rechargeWaitMinutes: 0, rechargeWaitUntil: 0,
}

const baseProps = {
  maxPlayers: 7, requiredPlayers: 2, countdown: -1, minPique: 500_000,
  proposedPique: 0, proposedPiqueBy: '', piqueVotesFor: 0, piqueVotesAgainst: 0, piqueVotersTotal: 0,
  hasVotedPique: false, onVoted: jest.fn(), showPiqueOptions: false, onTogglePiqueOptions: jest.fn(),
  insufficientBalance: { message: 'Tu saldo es insuficiente para el pique mínimo ($5.000).' },
  onRecharge: jest.fn(),
}

function renderAs(sessionId: string, lobby: Partial<WaitingRoomLobby> = {}, list: WaitingPlayer[] = players) {
  const room = makeRoom(sessionId)
  const onRecharge = jest.fn()
  render(<WaitingRoom {...baseProps} onRecharge={onRecharge} room={room} players={list} lobby={{ ...noLobby, ...lobby }} />)
  return { send: room.send as jest.Mock, onRecharge }
}

describe('WaitingRoom: jugador sin saldo', () => {
  it('ofrece recargar, pedir espectar o salir, sin "Estoy listo"', () => {
    const { send, onRecharge } = renderAs('p3')
    const panel = screen.getByRole('region', { name: 'Te quedaste sin saldo' })
    expect(within(panel).getByText(/insuficiente/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Estoy listo/ })).not.toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Recargar para seguir jugando' }))
    expect(onRecharge).toHaveBeenCalledTimes(1)
    fireEvent.click(within(panel).getByRole('button', { name: 'Quedarme como espectador' }))
    expect(send).toHaveBeenCalledWith('broke-choice', { choice: 'spectate' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Salir de la mesa' }))
    expect(send).toHaveBeenCalledWith('broke-choice', { choice: 'leave' })
  })

  it('si rechazaron que espectara, solo puede recargar o salir', () => {
    renderAs('p3', {}, players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'broke_rejected' } : p))
    expect(screen.getByText(/no aceptaron/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Quedarme como espectador' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Recargar para seguir jugando' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salir de la mesa' })).toBeInTheDocument()
  })

  it('mientras votan, ve que espera la respuesta de los jugadores', () => {
    renderAs('p3', { spectatorVoteTargetId: 'p3', spectatorVotesFor: 1, spectatorVotersTotal: 2 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'spectator_vote' } : p))
    expect(screen.getByRole('status')).toHaveTextContent('Esperando que los jugadores acepten')
    expect(screen.getByRole('status')).toHaveTextContent('1 de 2')
  })

  it('con la recarga en revisión puede espectar y ve el estado', () => {
    renderAs('p3', { rechargeWaitTargetIds: ['p3'], rechargeWaitMinutes: 10, rechargeWaitUntil: Date.now() + 600_000 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    expect(screen.getByRole('status')).toHaveTextContent('Recarga en revisión')
    expect(screen.getByRole('status')).toHaveTextContent('10 minutos')
    expect(screen.queryByRole('button', { name: 'Recargar para seguir jugando' })).not.toBeInTheDocument()
  })

  it('en la lista se lee el estado de quien no tiene saldo', () => {
    renderAs('p1', {}, [
      players[0],
      { ...players[1], lobbyStatus: 'spectator' },
      { ...players[2], lobbyStatus: 'recharge_pending' },
    ])
    expect(within(screen.getByTestId('waiting-player-p2')).getByText('Espectador')).toBeInTheDocument()
    expect(within(screen.getByTestId('waiting-player-p3')).getByText('Recarga en revisión')).toBeInTheDocument()
  })
})

describe('WaitingRoom: jugadores activos votan', () => {
  it('aceptan o rechazan que el jugador sin saldo espectee, una sola vez', () => {
    const { send } = renderAs('p1', { spectatorVoteTargetId: 'p3', spectatorVotesFor: 0, spectatorVotersTotal: 2 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'spectator_vote' } : p))
    const panel = screen.getByRole('region', { name: 'Carla pide quedarse como espectador' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Aceptar' }))
    expect(send).toHaveBeenCalledWith('spectator-vote', { approve: true })
    expect(within(panel).queryByRole('button', { name: 'Aceptar' })).not.toBeInTheDocument()
    expect(within(panel).getByText('Voto registrado')).toBeInTheDocument()
  })

  it('votan esperar 5, 10 o 15 minutos o no esperar la recarga', () => {
    const { send } = renderAs('p2', { rechargeWaitVoting: true, rechargeWaitTargetIds: ['p3'], rechargeWaitVotersTotal: 2 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    const panel = screen.getByRole('region', { name: '¿Esperamos la recarga de Carla?' })
    for (const m of [5, 10, 15]) expect(within(panel).getByRole('button', { name: `Esperar ${m} min` })).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: 'Esperar 10 min' }))
    expect(send).toHaveBeenCalledWith('recharge-wait-vote', { choice: 'wait', minutes: 10 })
    expect(within(panel).getByText('Voto registrado')).toBeInTheDocument()
  })

  it('pueden votar no esperar', () => {
    const { send } = renderAs('p2', { rechargeWaitVoting: true, rechargeWaitTargetIds: ['p3'], rechargeWaitVotersTotal: 2 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    fireEvent.click(screen.getByRole('button', { name: 'No esperar' }))
    expect(send).toHaveBeenCalledWith('recharge-wait-vote', { choice: 'no_wait' })
  })

  it('durante la espera acordada se informa y no hay votación', () => {
    renderAs('p1', { rechargeWaitTargetIds: ['p3'], rechargeWaitMinutes: 5, rechargeWaitUntil: Date.now() + 300_000 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    expect(screen.getByText(/Esperando la recarga de Carla/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'No esperar' })).not.toBeInTheDocument()
  })

  it('cuenta "listos" solo entre los jugadores activos', () => {
    renderAs('p2', {}, players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'spectator' } : p))
    expect(screen.getByText(/Listos 1 de 2/)).toBeInTheDocument()
  })
})

describe('WaitingRoom: estados restantes del flujo sin saldo', () => {
  afterEach(() => { jest.useRealTimers() })

  it('el espectador aprobado puede recargar o salir', () => {
    const { send, onRecharge } = renderAs('p3', {}, players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'spectator' } : p))
    expect(screen.getByRole('status')).toHaveTextContent('Estás como espectador')
    fireEvent.click(screen.getByRole('button', { name: 'Recargar para seguir jugando' }))
    expect(onRecharge).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Salir de la mesa' }))
    expect(send).toHaveBeenCalledWith('broke-choice', { choice: 'leave' })
  })

  it('con recarga en revisión ve que se está votando y puede salir', () => {
    const { send } = renderAs('p3', { rechargeWaitVoting: true, rechargeWaitTargetIds: ['p3'] },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    expect(screen.getByRole('status')).toHaveTextContent('decidiendo si te esperan')
    fireEvent.click(screen.getByRole('button', { name: 'Salir de la mesa' }))
    expect(send).toHaveBeenCalledWith('broke-choice', { choice: 'leave' })
  })

  it('el tiempo restante de la espera se actualiza solo', () => {
    jest.useFakeTimers()
    jest.setSystemTime(new Date('2026-11-18T12:00:00Z'))
    renderAs('p1', { rechargeWaitTargetIds: ['p3'], rechargeWaitMinutes: 5, rechargeWaitUntil: Date.now() + 300_000 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'recharge_pending' } : p))
    expect(screen.getByRole('status')).toHaveTextContent('quedan 5 min')
    act(() => { jest.advanceTimersByTime(121_000) })
    expect(screen.getByRole('status')).toHaveTextContent('quedan 3 min')
  })

  it('rechazar que espectee envía el voto negativo', () => {
    const { send } = renderAs('p1', { spectatorVoteTargetId: 'p3', spectatorVotersTotal: 2 },
      players.map(p => p.id === 'p3' ? { ...p, lobbyStatus: 'spectator_vote' } : p))
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }))
    expect(send).toHaveBeenCalledWith('spectator-vote', { approve: false })
  })

  it('sin mensaje del servidor no muestra texto vacío y un estado desconocido se lee como sin saldo', () => {
    const room = makeRoom('p1')
    render(<WaitingRoom {...baseProps} insufficientBalance={null} room={room} lobby={noLobby}
      players={[players[0], { ...players[2], lobbyStatus: 'otro' }]} />)
    expect(within(screen.getByTestId('waiting-player-p3')).getByText('Sin saldo')).toBeInTheDocument()
  })
})

it('presenta una solicitud sin apodo sin atribuirla a otro asiento', () => {
  const { send } = renderAs('p1', { spectatorVoteTargetId: 'p3', spectatorVotersTotal: 2 },
    players.map(p => p.id === 'p3' ? { ...p, nickname: '', lobbyStatus: 'spectator_vote' } : p))
  const panel = screen.getByRole('region', { name: 'Jugador pide quedarse como espectador' })
  fireEvent.click(within(panel).getByRole('button', { name: 'Aceptar' }))
  expect(send).toHaveBeenCalledWith('spectator-vote', { approve: true })
})

it('no inicia una espera sin votación ni fecha límite del motor', () => {
  const { send } = renderAs('p1', { rechargeWaitTargetIds: ['p3'], rechargeWaitVoting: false, rechargeWaitUntil: 0 })
  expect(screen.queryByText(/Esperando la recarga de/)).toBeNull()
  expect(send).not.toHaveBeenCalled()
})
