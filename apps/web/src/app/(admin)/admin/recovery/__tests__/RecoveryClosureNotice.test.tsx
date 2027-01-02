import { render, screen } from '@testing-library/react'
import { RecoveryClosureNotice } from '../RecoveryClosureNotice'

describe('RecoveryClosureNotice', () => {
  const gameId = '00000000-0000-4000-8000-000000000111'

  it.each([
    [{ gameId, display_reference: 'INC-131', gameReference: 'JUE-111' }, 'INC-131'],
    [{ gameId, gameReference: 'JUE-111' }, 'JUE-111'],
    [{ gameId }, gameId],
  ] as const)('indica la referencia de soporte disponible sin pedir un cierre (%s)', (incident, reference) => {
    const { container } = render(<RecoveryClosureNotice incident={incident} />)

    expect(screen.getByText('Cierre bloqueado')).toBeInTheDocument()
    expect(screen.getByText(/conciliación financiera/i)).toBeInTheDocument()
    expect(screen.getByText(reference, { selector: 'code' })).toBeInTheDocument()
    expect(container.querySelector('button, textarea, input, form')).toBeNull()
    if (reference !== gameId) expect(container).not.toHaveTextContent(gameId)
  })
})
