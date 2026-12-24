import { render, screen, within } from '@testing-library/react'

import { PlayerBadge } from '../PlayerBadge'

jest.mock('framer-motion', () => ({
  m: {
    div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => <div {...props}>{children}</div>,
  },
}))

jest.mock('../ManoIcon', () => ({
  ManoIcon: ({ size }: { size: string }) => <div data-testid="mano-icon">{size}</div>,
}))

describe('PlayerBadge', () => {
  const player = {
    nickname: 'Chepe',
    chips: 500000,
    avatarUrl: 'as-oros',
    connected: true,
  }

  it('solo ofrece el perfil del rival y oculta Mano y Resto durante la espera', () => {
    const friendSeat = { userId: 'yo', roomId: 'mesa', seat: 'rival' }
    const { rerender } = render(<PlayerBadge player={player} isActive={false} isMe={false} isDealer isAllIn isWaiting friendSeat={friendSeat} />)
    expect(screen.getByRole('button', { name: 'Ver perfil de Chepe' })).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.queryByTestId('mano-icon')).toBeNull()
    expect(screen.queryByText('Resto')).toBeNull()
    expect(screen.getByText('Espera')).toBeVisible()
    rerender(<PlayerBadge player={player} isActive={false} isMe friendSeat={friendSeat} />)
    expect(screen.queryByRole('button', { name: 'Ver perfil de Chepe' })).toBeNull()
  })

  it('muestra el apodo, las fichas y la misma ilustración que en registro', () => {
    render(<PlayerBadge player={player} isActive={false} isMe={true} />)

    expect(screen.getByText('Chepe')).toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('5.000'))).toBeInTheDocument()
    expect(within(screen.getByTestId('player-avatar')).getByAltText('')).toHaveAttribute('src', '/avatars/as-oros.webp')
  })

  it('muestra badge Mano y resto para el jugador local', () => {
    render(<PlayerBadge player={player} isActive={true} isMe={true} isDealer={true} isAllIn={true} />)

    expect(screen.getByTestId('mano-icon')).toBeInTheDocument()
    expect(screen.getByText(/resto/i)).toBeInTheDocument()
  })

  it('muestra waiting y turno futuro para oponente', () => {
    render(<PlayerBadge player={player} isActive={false} isMe={false} turnOrder={3} isWaiting={true} />)

    expect(screen.getByText(/espera/i)).toBeInTheDocument()
  })

  it('muestra el puesto dentro del avatar para jugadores locales y rivales', () => {
    const { rerender } = render(<PlayerBadge player={player} isActive={false} isMe={false} turnOrder={3} />)

    expect(within(screen.getByTestId('player-avatar')).getByTestId('avatar-position')).toHaveTextContent('3ª')

    rerender(<PlayerBadge player={player} isActive={false} isMe={true} turnOrder={4} />)

    expect(within(screen.getByTestId('player-avatar')).getByTestId('avatar-position')).toHaveTextContent('4ª')
  })

  it('muestra indicador de desconexión y fallback vacío sin avatar', () => {
    render(<PlayerBadge player={{ nickname: 'VACÍO', chips: null, avatarUrl: null, connected: false }} isActive={false} isMe={false} />)

    expect(screen.getByText('VACÍO')).toBeInTheDocument()
    expect(document.querySelector('.bg-red-600')).toBeInTheDocument()
  })

  it('conserva la foto personal cuando avatarUrl es una URL externa', () => {
    render(
      <PlayerBadge
        player={{ nickname: 'URL Player', chips: 1000, avatarUrl: 'https://cdn.test/avatar.png', connected: true }}
        isActive={false}
        isMe={false}
      />,
    )

    const image = screen.getByRole('img', { name: 'URL Player' })
    expect(image).toHaveAttribute('src', 'https://cdn.test/avatar.png')
  })

  it('usa alt="Avatar" cuando hay URL externa pero no nickname', () => {
    render(
      <PlayerBadge
        player={{ nickname: '', chips: 1000, avatarUrl: 'https://cdn.test/avatar.png', connected: true }}
        isActive={false}
        isMe={false}
      />,
    )

    expect(screen.getByRole('img', { name: 'Avatar' })).toHaveAttribute('src', 'https://cdn.test/avatar.png')
  })
})
