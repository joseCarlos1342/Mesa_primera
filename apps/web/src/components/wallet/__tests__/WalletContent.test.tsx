import { fireEvent, render, screen } from '@testing-library/react'
import { WalletContent } from '../WalletContent'

jest.mock('@/app/actions/transfer', () => ({}))

const welcome = {
  id: 'entry', type: 'demo_welcome', status: 'completed', amount_cents: 1_600_000_000,
  balance_after_cents: 1_600_000_000, created_at: '2026-12-14T12:00:00Z',
}
const wallet = { balance_cents: 1_550_000_025 }

it('muestra el saldo confirmado, el cupo y el acceso a la recarga gratuita sin vías de pago', () => {
  render(<WalletContent wallet={wallet} transactions={[welcome]} />)
  expect(screen.getByText('15.500.000,25')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Recargar fichas demo' })).toHaveAttribute('href', '/wallet/recharge')
  expect(screen.getByText(/una sola vez/i)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Ver todo' })).toHaveAttribute('href', '/wallet/history')
  expect(document.body.textContent).not.toMatch(/nequi|comprobante|retirar|transferir|\$|\bCOP\b/i)
  fireEvent.click(screen.getByRole('button', { name: /bienvenida/i }))
  expect(screen.getByRole('dialog')).toHaveTextContent('entry')
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar detalle' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('si se gastó el cupo ofrece el recibo y no una segunda recarga', () => {
  render(<WalletContent wallet={wallet} transactions={[{ ...welcome, type: 'demo_recharge' }]} />)
  expect(screen.getByText(/ya utilizaste/i)).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Recargar fichas demo' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: /ver recibo/i })).toHaveAttribute('href', '/wallet/recharge')
})

it('distingue un saldo de cero confirmado de una billetera sin datos', () => {
  const { rerender } = render(<WalletContent wallet={{ balance_cents: 0 }} transactions={[]} />)
  expect(screen.getByText('0')).toBeInTheDocument()
  expect(screen.getByText(/aún no tienes movimientos/i)).toBeInTheDocument()
  rerender(<WalletContent wallet={null} transactions={[]} />)
  expect(screen.queryByText('0')).not.toBeInTheDocument()
  expect(screen.getByRole('alert')).toBeInTheDocument()
})
