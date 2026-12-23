import { fireEvent, render, screen } from '@testing-library/react'
import { Card } from '../Card'

jest.mock('framer-motion', () => ({
  m: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
}))

describe('Card', () => {
  it('renders a visible card image with padded value and mapped suit', () => {
    render(<Card suit="Oros" value={7} className="selected-card" />)

    const image = screen.getByRole('img', { name: '7 de Oros' })

    expect(image).toHaveAttribute('src', '/cards/07-oros.webp?v=4')
    expect(image).toHaveClass('opacity-0')
    expect(screen.getByRole('img').closest('.selected-card')).toBeInTheDocument()

    fireEvent.load(image)

    expect(image).toHaveClass('opacity-100')
  })

  it('muestra una imagen que ya estaba cargada antes de registrar onLoad', () => {
    const completeDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete')
    const naturalWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth')

    Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, value: true })
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, value: 416 })

    try {
      render(<Card suit="Oros" value={1} />)

      expect(screen.getByRole('img', { name: '1 de Oros' })).toHaveClass('opacity-100')
    } finally {
      if (completeDescriptor) Object.defineProperty(HTMLImageElement.prototype, 'complete', completeDescriptor)
      if (naturalWidthDescriptor) Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', naturalWidthDescriptor)
    }
  })

  it('marca las cartas prioritarias con fetchPriority high', () => {
    render(<Card suit="Oros" value={1} priority />)

    expect(screen.getByRole('img', { name: '1 de Oros' })).toHaveAttribute('fetchpriority', 'high')
  })

  it('falls back to text when the card image cannot be loaded', () => {
    const { container } = render(<Card suit="Espadas" value={12} />)

    fireEvent.error(screen.getByRole('img', { name: '12 de Espadas' }))

    expect(container.querySelector('span')).toHaveTextContent('12E')
  })

  it('keeps the face hidden when rendering the card back', () => {
    render(<Card suit="Copas" value={1} isHidden />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText('1')).not.toBeInTheDocument()
  })

  it('renders an empty face when suit or value is missing', () => {
    render(<Card />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})

it('normaliza también los palos escritos en minúsculas por una repetición', () => {
  const suit = 'oros' as React.ComponentProps<typeof Card>['suit']
  render(<Card suit={suit} value={3} />)
  expect(screen.getByAltText('3 de oros')).toHaveAttribute('src', '/cards/03-oros.webp?v=4')
})
