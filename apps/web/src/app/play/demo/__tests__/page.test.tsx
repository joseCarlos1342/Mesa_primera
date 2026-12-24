import { fireEvent, render, screen } from '@testing-library/react'
import DemoTablePage from '../page'
import { DemoTablePreview } from '../table-preview'

const notFound = jest.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})

jest.mock('next/navigation', () => ({
  notFound: () => notFound(),
}))

jest.mock('@/components/game/Board', () => ({
  Board: ({ phase, players, room }: { phase: string; players: {isAllIn: boolean; isFolded: boolean; roundBet: number; revealedCards: string}[]; room: { send: () => void; onMessage: () => void; roomId: string; state: { lastAction: string } } }) => (
    <div data-testid="demo-board" data-phase={phase} data-player-count={players.length}>
      <button onClick={() => { room.onMessage(); room.send() }}>Acción simulada</button>
      <output data-testid="estado">{JSON.stringify(players)}</output>
      {room.roomId} {room.state.lastAction}
    </div>
  ),
}))

describe('DemoTablePage', () => {
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    Object.defineProperty(process.env, 'NODE_ENV', {
      configurable: true,
      value: originalNodeEnv,
    })
    notFound.mockClear()
  })

  it('solo renderiza la vista de mesa en desarrollo', () => {
    Object.defineProperty(process.env, 'NODE_ENV', { configurable: true, value: 'development' })

    const page = DemoTablePage()

    expect(page).toEqual(expect.objectContaining({ type: DemoTablePreview }))
    expect(notFound).not.toHaveBeenCalled()
  })

  it('oculta la ruta en producción', () => {
    Object.defineProperty(process.env, 'NODE_ENV', { configurable: true, value: 'production' })

    expect(() => DemoTablePage()).toThrow('NEXT_NOT_FOUND')
    expect(notFound).toHaveBeenCalledTimes(1)
  })
})

describe('DemoTablePreview', () => {
  it('muestra una mesa completa y permite cambiar de escenario local', () => {
    render(<DemoTablePreview />)

    const board = screen.getByTestId('demo-board')
    expect(board).toHaveAttribute('data-phase', 'PIQUE')
    expect(board).toHaveAttribute('data-player-count', '7')
    expect(board).toHaveTextContent('visual-preview')
    expect(board).toHaveTextContent('5.000 fichas')

    fireEvent.click(screen.getByRole('button', { name: 'Descarte' }))

    expect(screen.getByTestId('demo-board')).toHaveAttribute('data-phase', 'DESCARTE')
  })
})

it('simula guerra y cierre sin arrastrar apuestas ni revelar cartas en el siguiente pique', () => {
  render(<DemoTablePreview />)
  const seats = () => JSON.parse(screen.getByTestId('estado').textContent!)
  fireEvent.click(screen.getByRole('button', { name: 'Guerra' }))
  expect(seats()[4]).toMatchObject({ isAllIn: true, roundBet: 2_000_000, revealedCards: '' })
  fireEvent.click(screen.getByText('Acción simulada'))
  expect(screen.getByTestId('demo-board')).toHaveAttribute('data-phase', 'GUERRA')
  expect(seats()[4].roundBet).toBe(2_000_000)
  fireEvent.click(screen.getByRole('button', { name: 'Showdown' }))
  expect(seats()[5].isFolded).toBe(true)
  expect(seats()[0].revealedCards.split(',')).toHaveLength(4)
  fireEvent.click(screen.getByRole('button', { name: 'Pique' }))
  for (const seat of seats()) expect(seat).toMatchObject({ isFolded: false, isAllIn: false, roundBet: 0, revealedCards: '' })
})
