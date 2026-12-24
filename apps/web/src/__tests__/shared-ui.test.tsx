import { fireEvent, render, screen } from '@testing-library/react'
import { Button } from '../../../../packages/ui/src/button'
import { Card } from '../../../../packages/ui/src/card'
import { Code } from '../../../../packages/ui/src/code'

describe('Componentes compartidos', () => {
  afterEach(() => jest.restoreAllMocks())

  it('solo avisa al activar el botón e identifica la aplicación que lo abrió', () => {
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    render(<Button appName="Primera">Saludar</Button>)
    expect(alert).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Saludar' }))
    expect(alert).toHaveBeenCalledTimes(1)
    expect(alert).toHaveBeenCalledWith('Hello from your Primera app!')
  })

  it('presenta código como texto sin interpretarlo como HTML', () => {
    render(<Code>{'<button>Jugar</button>'}</Code>)
    expect(screen.getByText('<button>Jugar</button>').tagName).toBe('CODE')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it.each(['https://example.org/reglas', '/reglas?fase=pique#turnos'])(
    'Card conserva el destino y los parámetros de %s al añadir la campaña', href => {
      render(<Card title="Reglas" href={href}>Ver detalles</Card>)
      const link = screen.getByRole<HTMLAnchorElement>('link', { name: /Reglas.*Ver detalles/ })
      expect(link.target).toBe('_blank')
      expect(link.relList.contains('noopener')).toBe(true)
      expect(link.relList.contains('noreferrer')).toBe(true)
      const expected = new URL(href, document.baseURI)
      expected.searchParams.set('utm_source', 'create-turbo')
      expected.searchParams.set('utm_medium', 'basic')
      expected.searchParams.set('utm_campaign', 'create-turbo')
      expect(link.href).toBe(expected.href)
    },
  )
})
