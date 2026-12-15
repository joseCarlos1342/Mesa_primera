import { render, screen } from '@testing-library/react'

import { BalancePanel } from '../BalancePanel'

describe('BalancePanel', () => {
  it('muestra la etiqueta por defecto "Tus fichas demo" y el monto', () => {
    render(<BalancePanel cents={125000} />)
    expect(screen.getByText('Tus fichas demo')).toBeInTheDocument()
    expect(screen.getByText('1.250')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Tus fichas demo' })).toBeInTheDocument()
  })

  it('no simula saldo al recibir null', () => {
    render(<BalancePanel cents={null} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('permite etiqueta personalizada, nota y acciones', () => {
    render(
      <BalancePanel cents={5000} label="Saldo mesa" note="Nota">
        <button type="button">Jugar ahora</button>
      </BalancePanel>,
    )
    expect(screen.getByRole('region', { name: 'Saldo mesa' })).toBeInTheDocument()
    expect(screen.getByText('Nota')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Jugar ahora' })).toBeInTheDocument()
  })
})
