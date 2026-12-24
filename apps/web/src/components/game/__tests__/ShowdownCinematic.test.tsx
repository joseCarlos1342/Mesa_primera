import { fireEvent, render, screen, within } from '@testing-library/react'
import { ShowdownCinematic } from '../ShowdownCinematic'
import { formatCurrency } from '@/utils/format'

const players = [
  { id: 'a', nickname: 'Ana', revealedCards: '7-Oros,6-Oros', isFolded: false, turnOrder: 1 },
  { id: 'b', nickname: 'Luis', revealedCards: '1-Copas,2-Copas', isFolded: false, turnOrder: 2 },
  { id: 'c', nickname: 'Rosa', revealedCards: '3-Bastos', isFolded: true, passedWithJuego: true, turnOrder: 3 },
]
const base = { players, pot: 100000, piquePot: 50000, dealerId: 'a' }

describe('ShowdownCinematic', () => {
  it('sin results elige por jerarquía y excluye retirados, sin atribuir reparto', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '01-C,06-C,07-C,02-B', isFolded: false },
      { id: 'c', nickname: 'Rosa', revealedCards: '01-E,02-E,03-E,04-E', isFolded: true },
    ]} />)
    expect(within(screen.getByText('Luis').closest('li')!).getByText('Ganador · Chivo · 55 pts')).toBeInTheDocument()
    expect(within(screen.getByText('Ana').closest('li')!).queryByText(/Ganador/)).not.toBeInTheDocument()
    expect(within(screen.getByText('Rosa').closest('li')!).queryByText(/Ganador/)).not.toBeInTheDocument()
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Reparto de pozos')).not.toBeInTheDocument()
  })

  it('aplica bono Mano y muestra todos los empatados tras el desempate', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '07-O,05-C,04-E,01-B', isFolded: false },
      { id: 'c', nickname: 'Rosa', revealedCards: '07-C,05-B,04-O,01-E', isFolded: false },
    ]} />)
    expect(within(screen.getByText('Ana').closest('li')!).getByText('Ganador · Primera · 65 pts')).toBeInTheDocument()
    expect(within(screen.getByText('Luis').closest('li')!).getByText('Ganador · Primera · 66 pts')).toBeInTheDocument()
    expect(within(screen.getByText('Rosa').closest('li')!).getByText('Ganador · Primera · 66 pts')).toBeInTheDocument()
  })

  it('ignora manos incompletas al respaldar y no bloquea a los jugadores con cartas', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '', isFolded: false },
    ]} />)
    expect(screen.getByText('Ganador · Primera · 65 pts')).toBeInTheDocument()
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
  })

  it('no se bloquea por un retirado que pasó con juego y ya no tiene cartas', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'r', nickname: 'Rosa', revealedCards: '', isFolded: true, passedWithJuego: true },
    ]} />)
    expect(screen.getByText('Ganador · Primera · 65 pts')).toBeInTheDocument()
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
  })

  it('incluye al all-in desconectado que el servidor mantiene en juego', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-C,02-C,03-C,04-C', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '07-O,06-O,05-O,04-O', isFolded: false, connected: false, isAllIn: true },
    ]} />)
    expect(screen.getByText('Ganador · Segunda · 68 pts')).toBeInTheDocument()
  })

  it('respeta results incluso cuando contradice la comparación local', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '01-C,06-C,07-C,02-B', isFolded: false },
    ]} results={{ kind: 'main', winnerIds: ['a'], awards: [] }} />)
    expect(within(screen.getByText('Ana').closest('li')!).getByText('Ganador · Primera · 65 pts')).toBeInTheDocument()
    expect(within(screen.getByText('Luis').closest('li')!).queryByText(/Ganador/)).not.toBeInTheDocument()
  })

  it('evalúa únicamente manos públicas completas y distingue el bono Mano', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '01-O,06-O,07-O,02-B', isFolded: false },
      { id: 'c', nickname: 'Rosa', revealedCards: '01-O,02-O,03-O,04-O', isFolded: true },
      { id: 'd', nickname: 'Dani', revealedCards: '', isFolded: false },
      { id: 'e', nickname: 'Eva', revealedCards: '01-O,02-O', isFolded: false },
    ]} />)
    const ana = screen.getByText('Ana').closest('li')!
    const luis = screen.getByText('Luis').closest('li')!
    expect(within(ana).getByText('Primera · 65 puntos')).toBeInTheDocument()
    expect(within(ana).getByText('Bono Mano +1 · 66 puntos para desempate')).toBeInTheDocument()
    expect(within(luis).getByText('Ganador · Chivo · 55 pts')).toBeInTheDocument()
    expect(within(screen.getByText('Rosa').closest('li')!).queryByText(/Segunda/)).not.toBeInTheDocument()
    expect(within(screen.getByText('Eva').closest('li')!).getByText('Evaluación no disponible')).toBeInTheDocument()
  })

  it('describe la mano pública del ganador confirmado sin atribuirle una causa', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-O,03-C,05-E,07-B', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '', isFolded: false },
    ]} results={{ kind: 'main', winnerIds: ['a', 'b'], awards: [] }} />)
    const ana = within(screen.getByText('Ana').closest('li')!)
    const luis = within(screen.getByText('Luis').closest('li')!)
    expect(ana.getByText('Ganador · Primera · 65 pts')).toBeInTheDocument()
    expect(ana.getByText('Bono Mano +1 · 66 puntos para desempate')).toBeInTheDocument()
    expect(ana.queryByText('Primera · 65 puntos')).not.toBeInTheDocument()
    expect(luis.getByText('Ganador')).toBeInTheDocument()
    expect(screen.queryByText(/Motivo/)).not.toBeInTheDocument()
  })

  it('respalda el ganador con las manos públicas cuando el servidor aún no envía el resultado', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '07-O,06-O,05-O,04-O', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '01-C,02-C,03-C,04-C', isFolded: false },
    ]} />)
    expect(screen.getByText('Ganador · Segunda · 68 pts')).toBeInTheDocument()
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
    expect(screen.queryByText(/Motivo/)).not.toBeInTheDocument()
    expect(screen.getByText('Pozo')).toBeInTheDocument()
    expect(screen.getByText('Pique')).toBeInTheDocument()
  })

  it('ignora en el respaldo a quien espera o está desconectado sin cartas', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '07-O,06-O,05-O,04-O', isFolded: false },
      { id: 'w', nickname: 'Espera', revealedCards: '', isFolded: false, isWaiting: true },
      { id: 'x', nickname: 'Sin señal', revealedCards: '', isFolded: false, connected: false },
    ]} />)
    expect(screen.getByText('Ganador · Segunda · 68 pts')).toBeInTheDocument()
  })

  it('nombra la combinación Ninguna cuando no hay juego', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '01-C,02-C,03-E,04-B', isFolded: false },
    ]} dealerId="otro" />)
    expect(screen.getByText('Ganador · Ninguna · 28 pts')).toBeInTheDocument()
  })

  it('reparte el respaldo entre todos los empatados sin inventar premios', () => {
    render(<ShowdownCinematic {...base} players={[
      { id: 'a', nickname: 'Ana', revealedCards: '07-O,06-O,05-O,04-O', isFolded: false },
      { id: 'b', nickname: 'Luis', revealedCards: '07-C,06-C,05-C,04-C', isFolded: false },
    ]} dealerId="otro" />)
    expect(screen.getAllByText(/Ganador · Segunda · 68 pts/)).toHaveLength(2)
    expect(screen.queryByText('Pozo principal')).not.toBeInTheDocument()
  })

  it('muestra las cartas publicadas de quien pasó con juego y disputa el pique', () => {
    render(<ShowdownCinematic {...base} results={{ kind: 'pique', winnerIds: ['c'], awards: [] }} />)
    const rosa = screen.getByText('Rosa').closest('li')!
    expect(within(rosa).getByText('Pasó con juego')).toBeInTheDocument()
    expect(within(rosa).getByText('Ganador')).toBeInTheDocument()
    expect(within(rosa).getByAltText('3 de Bastos')).toBeInTheDocument()
    expect(screen.getByAltText('7 de Oros')).toHaveAttribute('src', '/cards/07-oros.webp?v=4')
    expect(screen.getByText('Mano')).toBeInTheDocument()
  })

  it('no revela cartas de quien se retiró sin juego', () => {
    render(<ShowdownCinematic {...base} players={[{ ...players[2], passedWithJuego: false }]} />)
    expect(screen.getByText('Retirado')).toBeInTheDocument()
    expect(screen.queryByAltText('3 de Bastos')).not.toBeInTheDocument()
  })

  it('no inventa cartas cuando quien pasó con juego todavía no las tiene reveladas', () => {
    render(<ShowdownCinematic {...base} players={[{ ...players[2], revealedCards: '' }]} />)
    expect(screen.getByText('Pasó con juego')).toBeInTheDocument()
    expect(screen.getByText('Cartas no disponibles')).toBeInTheDocument()
  })

  it('prioriza todos los ganadores y muestra pozos y repartos autorizados', () => {
    const results = { kind: 'main' as const, winnerIds: ['b', 'a'], awards: [
      { winnerId: 'b', potIndex: 0, potAmount: 100000, payout: 60000, rake: 0 },
      { winnerId: 'a', potIndex: 0, potAmount: 100000, payout: 40000, rake: 0 },
      { winnerId: 'b', potIndex: 1, potAmount: 20000, payout: 20000, rake: 0 },
    ] }
    render(<ShowdownCinematic {...base} {...{ results }} />)
    const list = screen.getByRole('list', { name: 'Jugadores' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Ana')
    expect(rows[1]).toHaveTextContent('Luis')
    expect(within(list).getAllByText('Ganador')).toHaveLength(2)
    expect(screen.getByText('Pozo secundario 1')).toBeInTheDocument()
    expect(screen.getByText(formatCurrency(60000).replace(/\s/g, ' '))).toBeInTheDocument()
    expect(screen.getByText(formatCurrency(40000).replace(/\s/g, ' '))).toBeInTheDocument()
    expect(screen.getAllByText(formatCurrency(20000).replace(/\s/g, ' '))).toHaveLength(2)
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
  })

  it('muestra primero al ganador aunque su turno sea posterior y admite siete jugadores', () => {
    const seven = Array.from({ length: 7 }, (_, index) => ({
      id: `${index}`, nickname: `Jugador ${index}`, revealedCards: '1-Copas', isFolded: false, turnOrder: index,
    }))
    render(<ShowdownCinematic {...base} players={seven} results={{ kind: 'main', winnerIds: ['6'], awards: [
      { winnerId: '6', potIndex: 0, potAmount: 100, payout: 100, rake: 0 },
    ] }} />)
    const rows = within(screen.getByRole('list', { name: 'Jugadores' })).getAllByRole('listitem')
    expect(rows).toHaveLength(7)
    expect(rows[0]).toHaveTextContent('Jugador 6')
  })

  it('no inventa ganador en una revelación individual sin adjudicaciones', () => {
    render(<ShowdownCinematic {...base} results={{ kind: 'single-reveal', winnerIds: [], awards: [] }} />)
    expect(screen.queryByText('Resultado no disponible')).not.toBeInTheDocument()
    expect(screen.queryByText('Ganador')).not.toBeInTheDocument()
  })

  it('permite cerrar y conserva una vista visible sin cartas', () => {
    const onDismiss = jest.fn()
    render(<ShowdownCinematic {...base} players={[{ ...players[0], revealedCards: '' }]} onDismiss={onDismiss} />)
    expect(screen.getByText('Cartas no disponibles')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})

it('muestra el reparto de pique aunque el ganador haya salido de la sala', () => {
  render(<ShowdownCinematic {...base} results={{ kind: 'pique', winnerIds: ['ausente'], awards: [
    { winnerId: 'ausente', potIndex: 0, potAmount: 50000, payout: 50000, rake: 0 },
  ] }} />)
  const reparto = within(screen.getByLabelText('Reparto de pozos'))
  expect(reparto.getByText('Pozo pique')).toBeVisible()
  expect(reparto.getByText('ausente')).toBeVisible()
  expect(reparto.queryByText('Pozo principal')).toBeNull()
  expect(reparto.getByText('ausente').parentElement).toHaveTextContent('500')
})

it('una mano pública incompleta no gana aunque incluya palos en minúsculas', () => {
  render(<ShowdownCinematic {...base} players={[{ ...players[0], revealedCards: '7-oros,6' }]} />)
  expect(screen.getByAltText('7 de Oros')).toHaveAttribute('src', '/cards/07-oros.webp?v=4')
  expect(screen.queryByText(/Ganador ·/)).toBeNull()
  expect(screen.queryByLabelText('Reparto de pozos')).toBeNull()
})
