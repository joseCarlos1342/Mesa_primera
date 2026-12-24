import { fireEvent, render, screen } from '@testing-library/react'
import { TransactionModal } from '../TransactionModal'

const tx = {
  id: '470fca90-3efa-4f32-9e01-fc56b7beb5b9', type: 'demo_recharge', status: 'completed',
  amount_cents: 1_600_000_000, balance_after_cents: 3_199_999_999,
  created_at: '2026-12-14T12:00:00Z', proof_url: 'antiguo', observations: 'datos bancarios',
}

it('muestra referencia y saldo histórico en fichas y nunca abre comprobantes heredados', () => {
  const close = jest.fn()
  const { rerender } = render(<TransactionModal transaction={tx} isOpen onClose={close} />)
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveTextContent('Recarga gratuita de Beta 1')
  expect(dialog).toHaveTextContent('+16.000.000 fichas')
  expect(dialog).toHaveTextContent('31.999.999,99 fichas')
  expect(dialog).toHaveTextContent(tx.id)
  expect(dialog).not.toHaveTextContent(/\$|comprobante|bancarios/i)
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar detalle' }))
  expect(close).toHaveBeenCalledTimes(1)
  rerender(<TransactionModal transaction={tx} isOpen={false} onClose={close} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<TransactionModal transaction={null} isOpen onClose={close} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('copia la referencia corta sin exponer el UUID', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const receipt = { ...tx, display_reference: 'REC-1' }
  render(<TransactionModal transaction={receipt} isOpen onClose={jest.fn()} />)
  expect(screen.getByRole('dialog')).not.toHaveTextContent(tx.id)
  fireEvent.click(screen.getByRole('button', { name: 'Copiar REC-1' }))
  expect(await screen.findByText('Copiado')).toBeVisible()
  expect(writeText).toHaveBeenCalledWith('REC-1')
})

it('presenta un débito de transferencia con signo negativo', () => {
  render(<TransactionModal transaction={{ ...tx, type: 'demo_transfer', amount_cents: 100000, direction: 'debit' }}
    isOpen onClose={jest.fn()} />)
  expect(screen.getByRole('dialog')).toHaveTextContent('−1.000 fichas')
})
