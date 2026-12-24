import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SaldosButton } from '../saldos-button'

import { Board } from '../Board'

jest.mock('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  m: {
    div: ({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => <div {...props}>{children}</div>,
  },
}))

jest.mock('../PlayerBadge', () => ({ PlayerBadge: ({ player, isAllIn, friendSeat }: {
  player: { nickname?: string }
  isAllIn?: boolean
  friendSeat?: { userId: string; roomId: string; seat: string }
}) => <div data-testid="player-badge" data-profile={friendSeat && JSON.stringify(friendSeat)} data-all-in={String(Boolean(isAllIn))}>{player?.nickname ?? 'VACÍO'}</div> }))
jest.mock('../ActionControls', () => ({
  ActionControls: ({ onBetConfirm, onBetClear, onClearSelection, selectedCards, totalBet, pasoJuegoChoice, onPasoJuegoResolved, juegoValidation }: any) => (
    <div data-testid="action-controls">
      <span data-testid="total-bet">{totalBet}</span>
      <span data-testid="selected-count">{selectedCards.length}</span>
      <button type="button" onClick={onBetConfirm}>Confirmar apuesta</button>
      <button type="button" onClick={onBetClear}>Limpiar apuesta</button>
      <button type="button" onClick={onClearSelection}>Limpiar selección</button>
      {pasoJuegoChoice && <button type="button" onClick={onPasoJuegoResolved}>Resolver paso juego</button>}
      {juegoValidation && <span data-testid="juego-validation">{juegoValidation.handType}</span>}
    </div>
  ),
}))
jest.mock('../ChipSelector', () => ({
  ChipSelector: ({ onAdd, onRemove, totalBet, disabledChips }: any) => (
    <div data-testid="chip-selector">
      <span data-testid="chip-total">{totalBet}</span>
      <span data-testid="disabled-chips">{(disabledChips ?? []).join(',')}</span>
      <button type="button" onClick={() => onAdd(500000)}>Agregar chip</button>
      <button type="button" onClick={() => onRemove(500000)}>Quitar chip</button>
    </div>
  ),
}))
jest.mock('../GameAnnouncer', () => ({ GameAnnouncer: ({ customMessage }: { customMessage?: string | null }) => <div data-testid="game-announcer">{customMessage ?? 'announcer'}</div> }))
jest.mock('../Card', () => ({ Card: ({ value, suit, isHidden, className }: any) => <div data-testid="card" data-hidden={String(Boolean(isHidden))} className={className}>{value ? `${value}-${suit}` : 'back'}</div> }))
jest.mock('../ShowdownCinematic', () => ({ ShowdownCinematic: ({ onDismiss, pot, piquePot, results }: any) => <div data-testid="showdown">showdown:{pot}:{piquePot}<button type="button" onClick={onDismiss}>Dismiss showdown</button>{results && <output data-testid="showdown-awards">{JSON.stringify(results.awards)}</output>}</div> }))
jest.mock('../PiqueRevealOverlay', () => ({ PiqueRevealOverlay: () => <div data-testid="pique-overlay" /> }))
jest.mock('../AnimationLayer', () => ({ AnimationLayer: () => <div data-testid="animation-layer" /> }))
jest.mock('../ShuffleAnimation', () => ({ ShuffleAnimation: () => <div data-testid="shuffle-animation" /> }))
jest.mock('../ManoIcon', () => ({ ManoIcon: () => <div data-testid="mano-icon" /> }))
jest.mock('@/hooks/useCardPreloader', () => ({ useCardPreloader: jest.fn() }))
jest.mock('@/utils/handEvaluation', () => ({ evaluateHand: jest.fn(() => ({ type: 'NINGUNA', points: 0 })) }))
jest.mock('@/utils/format', () => ({ formatCurrency: (value: number) => `$${value}` }))

function createRoom() {
  let adminStatusHandler: ((msg: { active: boolean }) => void) | null = null
  return {
    sessionId: 'player-1',
    state: {
      dealerId: 'player-1',
      phase: 'PIQUE',
      turnPlayerId: 'player-1',
      bottomCard: '07-O',
      lastAction: 'Ganador ocultando cartas',
    },
    send: jest.fn(),
    onMessage: jest.fn((type: string, handler: (msg: { active: boolean }) => void) => {
      if (type === 'admin:status') adminStatusHandler = handler
    }),
    emitAdminStatus(active: boolean) {
      adminStatusHandler?.({ active })
    },
  } as any
}

const players = [
  { id: 'player-1', nickname: 'Chepe', chips: 10000, connected: true, revealedCards: '', cardCount: 0, turnOrder: 1, isWaiting: false },
  { id: 'player-2', nickname: 'Ana', chips: 9000, connected: true, revealedCards: '', cardCount: 0, turnOrder: 2, isWaiting: false },
]

it('vincula el perfil al asiento rival y separa el pozo reservado del lateral', () => {
  const room = createRoom()
  room.roomId = 'verde'
  room.state.dealerId = 'player-2'
  room.state.reservedMainPot = 500_000
  room.state.phase = 'GUERRA_LATERAL'
  const seated = [{ ...players[0], turnOrder: undefined }, players[1]]
  render(<Board room={room} communityUserId="yo" phase="GUERRA_LATERAL" pot={800_000} piquePot={70_000} players={seated} />)
  expect(screen.getByTestId('pot-main')).toHaveTextContent('$500000')
  expect(screen.getByTestId('pot-lateral')).toHaveTextContent('$300000')
  expect(screen.queryByTestId('pot-pique')).toBeNull()
  const profiles = screen.getAllByTestId('player-badge').filter(b => b.hasAttribute('data-profile'))
  expect(profiles).toHaveLength(1)
  expect(profiles[0]).toHaveTextContent('Ana')
  expect(JSON.parse(profiles[0].getAttribute('data-profile')!)).toEqual({ userId: 'yo', roomId: 'verde', seat: 'player-2' })
  expect(screen.queryByText('undefinedª')).toBeNull()
})

it.each(['saldo', 'denominación', 'turno'])('descarta la selección anterior al cambiar %s', change => {
  const room = createRoom()
  const seated = [{ ...players[0], chips: 600_000 }, players[1]]
  const props = { room, phase: 'PIQUE', pot: 0, piquePot: 0, players: seated }
  const { rerender } = render(<Board {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Agregar chip' }))
  expect(screen.getByTestId('chip-total')).toHaveTextContent(/^500000$/)
  if (change === 'saldo') seated[0].chips = 499_999
  if (change === 'turno') room.state.turnPlayerId = 'player-2'
  rerender(<Board {...props} disabledChips={change === 'denominación' ? [500_000] : []} />)
  expect(screen.getByTestId('total-bet')).toHaveTextContent(/^0$/)
  if (change === 'denominación') fireEvent.click(screen.getByRole('button', { name: 'Agregar chip' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuesta' }))
  expect(room.send).not.toHaveBeenCalled()
})

it('dos pulsaciones agrupadas no superan el saldo y un render idéntico mantiene la selección', () => {
  const room = createRoom()
  const seated = [{ ...players[0], chips: 500_000 }, players[1]]
  const props = { room, players: seated, phase: 'PIQUE', pot: 0, piquePot: 0 }
  const { rerender } = render(<Board {...props} disabledChips={[100_000]} />)
  const add = screen.getByRole('button', { name: 'Agregar chip' })
  act(() => { add.click(); add.click() })
  rerender(<Board {...props} disabledChips={[100_000]} />)
  expect(screen.getByTestId('chip-total')).toHaveTextContent(/^500000$/)
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuesta' }))
  expect(room.send).toHaveBeenCalledTimes(1)
  expect(room.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 500_000 })
})

it('no ofrece perfiles sin sala ni registra apuestas con saldo vacío', () => {
  const room = createRoom()
  const seated = [{ ...players[0], chips: 0 }, players[1]]
  render(<Board room={room} communityUserId="yo" phase="PIQUE" pot={0} piquePot={0} players={seated} />)
  for (const badge of screen.getAllByTestId('player-badge')) expect(badge).not.toHaveAttribute('data-profile')
  fireEvent.click(screen.getByRole('button', { name: 'Agregar chip' }))
  expect(screen.getByTestId('chip-total')).toHaveTextContent(/^0$/)
  expect(room.send).not.toHaveBeenCalled()
})

it('anima el primer reparto tras el lobby aunque aún falte el contador de cartas', () => {
  const room = createRoom()
  room.state.phase = 'LOBBY'
  const seated = [{ ...players[0], cardCount: undefined }, { ...players[1], id: '' }]
  const deal = jest.fn()
  window.addEventListener('animate-deal', deal)
  try {
    const { rerender } = render(<Board room={room} phase="LOBBY" pot={0} piquePot={0} players={seated} />)
    room.state.phase = 'PIQUE'
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={seated} myCards="7-O,1-C" />)
    expect(deal).toHaveBeenCalledTimes(1)
    expect(deal.mock.calls[0][0].detail).toEqual({ toPlayerId: 'player-1', cards: ['7-O', '1-C'], isFaceUp: true })
  } finally {
    window.removeEventListener('animate-deal', deal)
  }
})

describe('Board misc guards and banners', () => {
  it('Saldos muestra también los centavos al confirmar', () => {
    const room = createRoom()
    room.state.phase = 'GUERRA'
    room.state.saldosDecision = 'centavos'
    const seated = [{ ...players[0], chips: 10025 }, players[1]]
    render(<Board room={room} phase="GUERRA" pot={0} piquePot={0} players={seated} />)
    fireEvent.click(screen.getByRole('button', { name: 'Saldos' }))
    expect(screen.getByRole('dialog')).toHaveTextContent(/\$\s*100,25 de tu saldo/)
  })

  it('Saldos sigue visible fuera del turno y exige confirmar el importe vigente', () => {
    const room = createRoom()
    room.state.phase = 'GUERRA'
    const view = () => <Board room={room} phase="GUERRA" pot={0} piquePot={0} players={players} />
    const { rerender } = render(view())
    const button = () => screen.getByRole('button', { name: 'Saldos' })
    expect(button()).toBeDisabled()
    room.state.saldosDecision = 'primero'
    rerender(view())
    fireEvent.click(button())
    expect(screen.getByRole('dialog')).toHaveTextContent(/\$\s*100 de tu saldo/)
    fireEvent.click(screen.getByText('Cancelar'))
    fireEvent.click(button())
    room.state.saldosDecision = 'nuevo'
    rerender(view())
    expect(screen.queryByText('Sí, ir con todo')).not.toBeInTheDocument()
    expect(room.send).not.toHaveBeenCalled()
    fireEvent.click(button())
    fireEvent.click(screen.getByText('Sí, ir con todo'))
    expect(room.send).toHaveBeenCalledWith('action', { action: 'saldos', amount: 10000, decision: 'nuevo' })
    expect(button()).toBeDisabled()
  })

  it('una apuesta del render anterior no se etiqueta con la decisión nueva del room', () => {
    const room = createRoom()
    room.state.phase = 'GUERRA_LATERAL'
    room.state.lateralDecision = 'turno-visto'
    render(<Board room={room} phase="GUERRA_LATERAL" pot={700_000} piquePot={0}
      players={[{ ...players[0], chips: 1_000_000 }, players[1]]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Agregar chip' }))
    room.state.lateralDecision = 'turno-siguiente'
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar apuesta' }))
    expect(room.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 500_000, lateralDecision: 'turno-visto' })
  })

  it('entrega al showdown los dos premios confirmados, sin deducirlos de la mano más alta', () => {
    const room = createRoom()
    room.state.phase = 'SHOWDOWN'
    const awards = [
      { winnerId: 'player-1', potIndex: 0, potAmount: 300_000, payout: 285_000, rake: 15_000 },
      { winnerId: 'player-2', potIndex: 1, potAmount: 400_000, payout: 380_000, rake: 20_000 },
    ]
    room.state.lateralAwards = awards
    render(<Board room={room} phase="SHOWDOWN" pot={700_000} piquePot={0} players={players} />)
    expect(JSON.parse(screen.getByTestId('showdown-awards').textContent ?? '')).toEqual(awards)
  })

  it('retorna null cuando room es null', () => {
    const { container } = render(<Board room={null} phase="PIQUE" pot={0} piquePot={0} players={players} />)
    expect(container.firstChild).toBeNull()
  })

  it('muestra la validación de juego aunque la fase no tenga turno individual', () => {
    const room = createRoom()
    room.state.phase = 'JUEGO_VALIDACION'
    room.state.turnPlayerId = ''

    render(
      <Board
        room={room}
        phase="JUEGO_VALIDACION"
        pot={0}
        piquePot={0}
        players={players}
        juegoValidation={{ hasJuego: true, handType: 'PRIMERA', minPique: 500000 }}
      />
    )

    expect(screen.getByTestId('juego-validation')).toHaveTextContent('PRIMERA')
  })

  it('muestra banner de admin observando cuando llega admin:status', async () => {
    const room = createRoom()
    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    act(() => {
      room.emitAdminStatus(true)
    })

    expect(await screen.findByText(/el equipo de soporte está observando la mesa/i)).toBeInTheDocument()
  })

  it('renderiza una base de nogal y un fieltro iluminado como capas separadas', () => {
    const room = createRoom()
    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    expect(screen.getByTestId('table-wood-base')).toHaveClass('bg-surface-wood')
    expect(screen.getByTestId('table-felt-surface')).toHaveClass('bg-surface-leather')
    expect(screen.getByTestId('table-felt-surface').style.backgroundImage).toContain('radial-gradient')
    expect(screen.getByTestId('table-wood-base').style.backgroundImage).not.toContain('35deg')
    expect(screen.getByTestId('table-felt-surface').style.backgroundImage).not.toContain('125deg')
    expect(screen.getByTestId('table-felt-surface').style.backgroundImage).toContain('/textures/noise.png')
    expect(screen.getByTestId('table-wood-rim')).toBeInTheDocument()
  })

  it('usa el color del nogal en el borde superior y no currentColor', () => {
    const room = createRoom()
    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    expect(screen.getByTestId('table-root').style.borderTopColor).toBe('rgb(53, 24, 15)')
  })

  it('muestra estado waiting del jugador propio y CTA básicos del tablero', () => {
    const room = createRoom()
    const waitingPlayers = [{ ...players[0], isWaiting: true }, players[1]]
    render(<Board room={room} phase="PIQUE" pot={1000} piquePot={500} players={waitingPlayers} />)

    expect(screen.getByText(/esperando próxima partida/i)).toBeInTheDocument()
    expect(screen.getByText('$1000')).toBeInTheDocument()
    expect(screen.getByText('$500')).toBeInTheDocument()
  })

  it('agrupa las apuestas en un panel doble y mantiene el compartimento pique en cero', () => {
    const room = createRoom()
    render(<Board room={room} phase="PIQUE" pot={2400} piquePot={0} players={players} />)

    expect(screen.queryByTestId('pot-panel')).not.toBeInTheDocument()
    expect(screen.getByTestId('pot-displays')).toBeInTheDocument()
    expect(screen.getByTestId('pot-main')).toHaveClass('w-[112px]', 'md:w-[154px]')
    expect(screen.getByTestId('pot-pique')).toHaveClass('w-[112px]', 'md:w-[154px]')
    expect(screen.getByTestId('deck-pedestal')).toHaveClass('w-16', 'md:w-[168px]')
    expect(screen.getByTestId('deck-pedestal')).not.toHaveClass('bg-[#24120c]/95')
    expect(screen.getByTestId('bottom-card')).toHaveClass('left-[58%]', 'md:left-[58%]')
    expect(screen.getByTestId('pot-main')).toHaveTextContent('$2400')
    expect(screen.getByTestId('pot-pique')).toHaveTextContent('$0')
  })

  it('presenta saldo, puntos y estado dentro de una consola HUD única', () => {
    const room = createRoom()
    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} myCards="01-O,02-C" />)

    const hud = screen.getByTestId('player-hud')
    expect(screen.getByTestId('player-dashboard')).toHaveClass('pb-[env(safe-area-inset-bottom,0px)]')
    expect(hud).toHaveTextContent('Saldo')
    expect(hud).toHaveTextContent('Puntos')
    expect(hud).toHaveTextContent('$10000')
  })

  it('usa fallback de palo para la carta inferior del mazo si el palo es desconocido', () => {
    const room = createRoom()
    room.state.bottomCard = '12-X'

    const { container } = render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    const bottomCardImage = container.querySelector('img[src="/cards/12-x.webp?v=4"]')
    expect(bottomCardImage).toBeInTheDocument()
  })

  it('muestra defaults del HUD y ordinal cuando el jugador local no es la mano', () => {
    const room = createRoom()
    room.state.dealerId = 'player-2'
    const playersWithoutChips = [{ ...players[0], chips: undefined, turnOrder: 2 }, players[1]]

    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={playersWithoutChips} myCards="01-O" />)

    expect(screen.getAllByText('$0').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('2ª')).toBeInTheDocument()
  })

  it('actualiza la densidad de la mano al cambiar el ancho sin leer window durante SSR', () => {
    const room = createRoom()
    const originalInnerWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })

    const { container } = render(
      <Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[players[0]]} myCards="01-O,02-C,03-E,04-B" />,
    )

    const getSelfCardStyles = () => Array.from(container.querySelectorAll('div'))
      .map(element => element.getAttribute('style') ?? '')
      .filter(style => style.includes('left: calc(50%'))

    expect(getSelfCardStyles().some(style => style.includes('78px'))).toBe(true)

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
    fireEvent(window, new Event('resize'))

    expect(getSelfCardStyles().some(style => style.includes('57px'))).toBe(true)

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
  })

  it('muestra intro, shuffle y overlays de reveal/showdown según fase', () => {
    const room = createRoom()
    const { rerender } = render(<Board room={room} phase="STARTING" pot={0} piquePot={0} players={players} />)
    expect(screen.getByText(/primera rebirada/i)).toBeInTheDocument()

    rerender(<Board room={room} phase="BARAJANDO" pot={0} piquePot={0} players={players} />)
    expect(screen.getByTestId('shuffle-animation')).toBeInTheDocument()

    rerender(<Board room={room} phase="PIQUE_REVEAL" pot={0} piquePot={500} players={players} />)
    expect(screen.getByTestId('pique-overlay')).toBeInTheDocument()

    rerender(<Board room={room} phase="SHOWDOWN" pot={1000} piquePot={500} players={players} />)
    expect(screen.getByTestId('showdown')).toHaveTextContent('showdown:1000:500')
    fireEvent.click(screen.getByRole('button', { name: /dismiss showdown/i }))
    expect(room.send).toHaveBeenCalledWith('dismiss-showdown')
  })

  it('permite mostrar u ocultar cartas al ganador en SHOWDOWN_WAIT', () => {
    const room = createRoom()
    room.state.phase = 'SHOWDOWN_WAIT'
    room.state.turnPlayerId = 'player-1'

    render(<Board room={room} phase="SHOWDOWN_WAIT" pot={1000} piquePot={0} players={players} />)

    fireEvent.click(screen.getByRole('button', { name: /^mostrar$/i }))
    fireEvent.click(screen.getByRole('button', { name: /no mostrar/i }))

    expect(room.send).toHaveBeenCalledWith('show-muck', { action: 'show' })
    expect(room.send).toHaveBeenCalledWith('show-muck', { action: 'hide' })
  })

  it('muestra espera de decisión para no ganadores en SHOWDOWN_WAIT', () => {
    const room = createRoom()
    room.state.phase = 'SHOWDOWN_WAIT'
    room.state.turnPlayerId = 'player-2'

    render(<Board room={room} phase="SHOWDOWN_WAIT" pot={1000} piquePot={0} players={players} />)

    expect(screen.getByText(/esperando decisión del ganador/i)).toBeInTheDocument()
    expect(screen.getByText(/ganador ocultando cartas/i)).toBeInTheDocument()
  })

  it('permite seleccionar cartas en descarte y limpiar selección desde ActionControls', async () => {
    const room = createRoom()
    room.state.phase = 'DESCARTE'
    room.state.turnPlayerId = 'player-1'

    render(<Board room={room} phase="DESCARTE" pot={0} piquePot={0} players={players} myCards="01-O,02-C" />)

    expect(screen.getByText(/selecciona las cartas/i)).toBeInTheDocument()
    const firstCard = screen.getByText('1-O').closest('div')!
    fireEvent.click(firstCard)
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1')
    fireEvent.click(firstCard)
    expect(screen.getByTestId('selected-count')).toHaveTextContent('0')
    fireEvent.click(firstCard)
    fireEvent.click(screen.getByRole('button', { name: /limpiar selección/i }))
    expect(screen.getByTestId('selected-count')).toHaveTextContent('0')
  })

  it('suma fichas, confirma apuesta y limpia chipCounts', async () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'player-1'

    const richPlayers = [{ ...players[0], chips: 1_000_000 }, players[1]]
    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={richPlayers} disabledChips={[1000]} />)

    expect(screen.getByTestId('disabled-chips')).toHaveTextContent('1000')
    fireEvent.click(screen.getByRole('button', { name: /agregar chip/i }))
    fireEvent.click(screen.getByRole('button', { name: /agregar chip/i }))
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('1000000'))

    fireEvent.click(screen.getByRole('button', { name: /quitar chip/i }))
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('500000'))

    fireEvent.click(screen.getByRole('button', { name: /quitar chip/i }))
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('0'))

    fireEvent.click(screen.getByRole('button', { name: /agregar chip/i }))
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('500000'))

    fireEvent.click(screen.getByRole('button', { name: /limpiar apuesta/i }))
    expect(screen.getByTestId('chip-total')).toHaveTextContent('0')
    expect(room.send.mock.calls.some(([type]: [string]) => type === 'action')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /agregar chip/i }))
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('500000'))

    fireEvent.click(screen.getByRole('button', { name: /confirmar apuesta/i }))
    expect(room.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 500000 })
    await waitFor(() => expect(screen.getByTestId('chip-total')).toHaveTextContent('0'))
  })

  it('ignora quitar fichas cuando no hay conteo previo', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'player-1'

    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    fireEvent.click(screen.getByRole('button', { name: /quitar chip/i }))
    expect(screen.getByTestId('chip-total')).toHaveTextContent('0')
  })

  it('no permite agregar fichas por encima del saldo disponible', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'player-1'
    const lowChipPlayers = [{ ...players[0], chips: 100 }, players[1]]

    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={lowChipPlayers} />)

    fireEvent.click(screen.getByRole('button', { name: /agregar chip/i }))
    expect(screen.getByTestId('chip-total')).toHaveTextContent('0')
  })

  it('muestra prompt de paso-juego y ejecuta callback al resolverlo', () => {
    const room = createRoom()
    const onPasoJuegoResolved = jest.fn()

    render(
      <Board
        room={room}
        phase="PIQUE"
        pot={0}
        piquePot={0}
        players={players}
        pasoJuegoChoice={{ hasJuego: true, handType: 'TRIO' }}
        onPasoJuegoResolved={onPasoJuegoResolved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /resolver paso juego/i }))
    expect(onPasoJuegoResolved).toHaveBeenCalled()
  })

  it('no selecciona cartas si no es turno de descarte', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'player-1'

    render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} myCards="01-O" />)

    fireEvent.click(screen.getByText('1-O').closest('div')!)

    expect(screen.getByTestId('selected-count')).toHaveTextContent('0')
  })

  it('dispara animación de reparto para cartas privadas nuevas sin tratar hidratación inicial como deal', async () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'LOBBY'

    const { rerender } = render(<Board room={room} phase="LOBBY" pot={0} piquePot={0} players={players} myCards="" />)

    expect(dispatchSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'animate-deal' }))

    room.state.phase = 'PIQUE'
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} myCards="01-O,02-C" />)

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
        type: 'animate-deal',
        detail: { toPlayerId: 'player-1', cards: ['01-O', '02-C'], isFaceUp: true },
      }))
    })

    dispatchSpy.mockRestore()
  })

  it('no anima como reparto las cartas privadas recibidas durante un resync activo', () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'PIQUE'
    const hydratedPlayers = [{ ...players[0], cardCount: 2 }, { ...players[1] }]
    const { rerender } = render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={hydratedPlayers} myCards="" />)

    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={hydratedPlayers.map(player => ({ ...player }))} myCards="01-O,02-C" />)

    expect(dispatchSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'animate-deal' }))
    dispatchSpy.mockRestore()
  })

  it('no anima el resync si las cartas privadas llegan antes que cardCount', () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'PIQUE'
    const initialPlayers = [{ ...players[0], cardCount: 0 }, { ...players[1] }]
    const { rerender } = render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={initialPlayers} myCards="" />)

    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={initialPlayers.map(player => ({ ...player }))} myCards="01-O,02-C" />)
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[
      { ...players[0], cardCount: 2 }, { ...players[1] },
    ]} myCards="01-O,02-C" />)

    expect(dispatchSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'animate-deal' }))
    dispatchSpy.mockRestore()
  })

  it('dispara animación de descarte cuando desaparecen cartas privadas', async () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'LOBBY'

    const { rerender } = render(<Board room={room} phase="LOBBY" pot={0} piquePot={0} players={players} myCards="01-O,02-C" />)

    room.state.phase = 'DESCARTE'
    rerender(<Board room={room} phase="DESCARTE" pot={0} piquePot={0} players={players} myCards="02-C" />)

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
        type: 'animate-discard',
        detail: { fromPlayerId: 'player-1', cards: ['01-O'] },
      }))
    })

    dispatchSpy.mockRestore()
  })

  it('anima cartas traseras de oponentes cuando aumenta cardCount fuera de reveal', async () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'LOBBY'
    const initialPlayers = [players[0], { ...players[1], cardCount: 0 }]

    const { rerender } = render(<Board room={room} phase="LOBBY" pot={0} piquePot={0} players={initialPlayers} />)

    room.state.phase = 'PIQUE'
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[players[0], { ...players[1], cardCount: 2 }]} />)

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
        type: 'animate-deal',
        detail: expect.objectContaining({ toPlayerId: 'player-2', isFaceUp: false }),
      }))
    })
    const dealEvent = dispatchSpy.mock.calls.find(([event]) => event.type === 'animate-deal')?.[0] as CustomEvent
    expect(dealEvent.detail.cards).toHaveLength(2)
    expect(dealEvent.detail.cards[0]).toMatch(/^back-/)

    dispatchSpy.mockRestore()
  })

  it('anima cartas reveladas de oponentes durante showdown', async () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'LOBBY'
    const initialPlayers = [players[0], { ...players[1], revealedCards: '' }]

    const { rerender } = render(<Board room={room} phase="LOBBY" pot={0} piquePot={0} players={initialPlayers} />)

    room.state.phase = 'SHOWDOWN'
    rerender(<Board room={room} phase="SHOWDOWN" pot={0} piquePot={0} players={[players[0], { ...players[1], revealedCards: '03-E' }]} />)

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
        type: 'animate-deal',
        detail: { toPlayerId: 'player-2', cards: ['03-E'], isFaceUp: true },
      }))
    })

    dispatchSpy.mockRestore()
  })

  it('anima únicamente la carta nueva en un reveal incremental', async () => {
    const room = createRoom()
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    room.state.phase = 'SHOWDOWN'
    const initialPlayers = [{ ...players[0] }, { ...players[1], revealedCards: '03-E' }]
    const { rerender } = render(<Board room={room} phase="SHOWDOWN" pot={0} piquePot={0} players={initialPlayers} />)

    rerender(<Board room={room} phase="SHOWDOWN" pot={0} piquePot={0} players={[
      { ...players[0] }, { ...players[1], revealedCards: '03-E,04-B' },
    ]} />)

    await waitFor(() => expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'animate-deal',
      detail: { toPlayerId: 'player-2', cards: ['04-B'], isFaceUp: true },
    })))
    expect(dispatchSpy.mock.calls.filter(([event]) => event.type === 'animate-deal')).toHaveLength(1)
    dispatchSpy.mockRestore()
  })

  it('muestra cartas rivales en sorteo de mano y oculta el ordinal preliminar', () => {
    const room = createRoom()
    room.state.phase = 'STARTING'
    room.state.dealerId = 'player-2'
    const localSecond = { ...players[0], turnOrder: 2 }
    const rivalRevealed = { ...players[1], revealedCards: '03-E' }
    const { rerender } = render(<Board room={room} phase="STARTING" pot={0} piquePot={0} players={[localSecond, rivalRevealed]} />)

    expect(screen.queryByText('2ª')).not.toBeInTheDocument()

    room.state.phase = 'SORTEO_MANO'
    rerender(<Board room={room} phase="SORTEO_MANO" pot={0} piquePot={0} players={[{ ...localSecond }, { ...rivalRevealed }]} />)
    const opponentCards = screen.getByText('3-E').closest('[class*="relative justify-center"]')
    expect(opponentCards).toHaveClass('flex')
    expect(opponentCards).not.toHaveClass('hidden')

    room.state.phase = 'PIQUE'
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[{ ...localSecond }, { ...rivalRevealed }]} />)
    expect(screen.getByText('2ª')).toBeInTheDocument()
  })

  it('muestra Resto solo mientras el jugador no haya pasado con juego', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    const allInPlayers = [
      { ...players[0], isAllIn: true, passedWithJuego: true },
      { ...players[1], isAllIn: true, passedWithJuego: false },
    ]
    const { rerender } = render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={allInPlayers} />)

    expect(screen.queryByText('Resto')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('player-badge').find(badge => badge.textContent === 'Ana')).toHaveAttribute('data-all-in', 'true')

    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[
      { ...allInPlayers[0], passedWithJuego: false }, { ...allInPlayers[1], passedWithJuego: true },
    ]} />)
    expect(screen.getByText('Resto')).toBeInTheDocument()
    expect(screen.getAllByTestId('player-badge').find(badge => badge.textContent === 'Ana')).toHaveAttribute('data-all-in', 'false')
  })

  it('representa stack plegado y cartas reveladas de oponentes según estado', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'

    const { rerender } = render(
      <Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[players[0], { ...players[1], cardCount: 3, isFolded: true }]} />,
    )

    expect(screen.getAllByTestId('card').filter(card => card.dataset.hidden === 'true')).toHaveLength(2)

    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={[players[0], { ...players[1], revealedCards: '04-B', isFolded: true }]} />)

    expect(screen.getByText('4-B')).toBeInTheDocument()
    expect(screen.getByText('4-B').closest('[class*="grayscale"]')).toBeInTheDocument()
  })

  it('usa fallback centrado para transferencia de mano si los asientos no están en el DOM', () => {
    const room = createRoom()
    room.state.phase = 'PIQUE'
    const getElementByIdSpy = jest.spyOn(document, 'getElementById')
    getElementByIdSpy.mockReturnValue(null)

    const { rerender } = render(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    room.state.dealerId = 'player-2'
    rerender(<Board room={room} phase="PIQUE" pot={0} piquePot={0} players={players} />)

    expect(screen.getByText(/ana es la nueva mano/i)).toBeInTheDocument()
    expect(screen.getByTestId('mano-icon')).toBeInTheDocument()

    getElementByIdSpy.mockRestore()
  })
})

it('Saldos confirma la decisión lateral vigente una sola vez y rechaza cambios del servidor', () => {
  const room = {
    sessionId: 'yo', send: jest.fn(),
    state: { turnPlayerId: 'yo', saldosDecision: 'base', lateralDecision: 'otra', adminPaused: false },
  }
  const clear = jest.fn()
  render(<SaldosButton room={room as unknown as React.ComponentProps<typeof SaldosButton>['room']}
    amount={10001} decision="base" lateralDecision="lateral" clear={clear} />)
  function confirm() {
    fireEvent.click(screen.getByRole('button', { name: 'Saldos' }))
    fireEvent.click(screen.getByText('Sí, ir con todo'))
  }
  confirm()
  expect(room.send).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  room.state.lateralDecision = 'lateral'
  confirm()
  expect(room.send).toHaveBeenCalledWith('action', {
    action: 'saldos', decision: 'base', amount: 10001, lateralDecision: 'lateral',
  })
  expect(screen.getByRole('button', { name: 'Saldos' })).toBeDisabled()
  expect(clear).toHaveBeenCalledTimes(1)
})
