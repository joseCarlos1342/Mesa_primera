import { fireEvent, render, screen } from '@testing-library/react'
import { HistoryList } from '../history/HistoryList'

const welcome = {
  id: '1', type: 'demo_welcome', status: 'completed', amount_cents: 1_600_000_000,
  created_at: '2026-12-14T12:00:00Z',
}

it('agrupa los abonos por mes, permite abrir recibos y no muestra filtros de pagos', () => {
  render(<HistoryList transactions={[{ ...welcome, type: 'demo_recharge', id: '2' }, welcome]} />)
  expect(screen.getAllByRole('heading', { name: /diciembre/i })).toHaveLength(1)
  expect(screen.queryByText(/retiros|cargas|transferencias/i)).not.toBeInTheDocument()
  fireEvent.click(screen.getByText('Recarga gratuita de Beta 1'))
  expect(screen.getByRole('dialog')).toHaveTextContent('Recarga gratuita de Beta 1')
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar detalle' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('el historial vacío lleva a la billetera y conserva los movimientos sin fecha', () => {
  const { rerender } = render(<HistoryList transactions={[]} />)
  expect(screen.getByRole('link', { name: /billetera/i })).toHaveAttribute('href', '/wallet')
  rerender(<HistoryList transactions={[{ ...welcome, created_at: 'x' }]} />)
  expect(screen.getByRole('heading', { name: 'Sin fecha' })).toBeInTheDocument()
})
