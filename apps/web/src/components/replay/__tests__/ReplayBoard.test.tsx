import { render, screen } from '@testing-library/react';
import { ReplayBoard } from '../ReplayBoard';
import { parseCard } from '@/types/replay';

import { type ReplayFrame } from '@/types/replay';

// Mock framer-motion para renderizado sincrónico
jest.mock('framer-motion', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const passthrough = (tag: string) => {
    const Component = React.forwardRef(({ children, ...props }: any, ref: any) => React.createElement(tag, { ...props, ref }, children));
    Component.displayName = `Motion${tag}`;
    return Component;
  };
  return {
    m: new Proxy({}, { get: (_t, prop: string) => passthrough(prop) }),
    motion: new Proxy({}, { get: (_t, prop: string) => passthrough(prop) }),
    AnimatePresence: ({ children }: any) => children,
    LazyMotion: ({ children }: any) => children,
    domAnimation: {},
    useReducedMotion: () => false,
  };
});

function makeFrame(overrides: Partial<ReplayFrame> = {}): ReplayFrame {
  return {
    seq: 0,
    ts: 1_700_000_000_000,
    eventIdx: 0,
    phase: 'PIQUE',
    dealerId: 'p1',
    activeManoId: 'p1',
    turnPlayerId: 'p2',
    pot: 500_000,
    piquePot: 100_000,
    currentMaxBet: 50_000,
    bottomCard: '07-O',
    countdown: 30,
    players: [
      {
        id: 'p1',
        userId: 'u1',
        nickname: 'Alice',
        avatarUrl: '',
        chips: 1_000_000,
        turnOrder: 1,
        roundBet: 50_000,
        cardCount: 4,
        revealedCards: [],
        isDealer: true,
        isFolded: false,
        isAllIn: false,
        isWaiting: false,
        isConnected: true,
        hasActed: true,
      },
      {
        id: 'p2',
        userId: 'u2',
        nickname: 'Bob',
        avatarUrl: '',
        chips: 800_000,
        turnOrder: 2,
        roundBet: 0,
        cardCount: 4,
        revealedCards: [],
        isDealer: false,
        isFolded: false,
        isAllIn: false,
        isWaiting: false,
        isConnected: true,
        hasActed: false,
      },
    ],
    ...overrides,
  };
}

describe('ReplayBoard', () => {
  it('renderiza nicknames de todos los jugadores del frame', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
  });

  it('conserva el nombre completo accesible y como título aunque se abrevie visualmente', () => {
    const frame = makeFrame();
    frame.players[0].nickname = 'Un nombre de jugador muy largo';
    render(<ReplayBoard frame={frame} />);
    const seat = screen.getByTestId('replay-player-p1');
    expect(seat).toHaveTextContent('Un nombre de jugador muy largo');
    expect(seat.querySelector('[data-seat-zone="avatar"]')).toHaveAttribute('title', 'Un nombre de jugador muy largo');
  });

  it('muestra el bote principal y el bote de pique formateados', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    expect(screen.getByTestId('replay-pot-main')).toHaveTextContent('5.000');
    expect(screen.getByTestId('replay-pot-pique')).toHaveTextContent('1.000');
  });

  it('presenta fracciones de ficha sin convertirlas a pesos', () => {
    render(<ReplayBoard frame={makeFrame({ pot: 500_125 })} />);
    expect(screen.getByTestId('replay-pot-main')).toHaveTextContent('5.001,25');
    expect(screen.getByTestId('replay-board')).not.toHaveTextContent(/\$|COP/);
  });

  it('muestra la fase actual en español', () => {
    render(<ReplayBoard frame={makeFrame({ phase: 'DESCARTE' })} />);
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);
  });

  it('muestra la fase cruda cuando no existe traducción conocida', () => {
    render(<ReplayBoard frame={makeFrame({ phase: 'FASE_CUSTOM' })} />);
    expect(screen.getByTestId('replay-phase')).toHaveTextContent('FASE_CUSTOM');
  });

  it('marca al jugador de la mano (dealer) con indicador Mano', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    const aliceCard = screen.getByTestId('replay-player-p1');
    expect(aliceCard).toHaveTextContent('Mano');
  });

  it('marca al jugador en turno con el atributo data-active="true"', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    expect(screen.getByTestId('replay-player-p1')).toHaveAttribute('data-active', 'false');
    expect(screen.getByTestId('replay-player-p2')).toHaveAttribute('data-active', 'true');
  });

  it('renderiza cardCount dorsos cuando no hay cartas privadas', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(4);
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(0);
  });

  it('usa memoria de cartas por playerId cuando el frame actual no trae cartas visibles', () => {
    const frame = makeFrame({
      players: [
        { ...makeFrame().players[0], privateCards: undefined, revealedCards: [], cardCount: 4 },
        makeFrame().players[1],
      ],
    });
    const fallback = new Map<string, string[]>([['p1', ['1-O', '2-C', '3-E', '4-B']]]);

    render(<ReplayBoard frame={frame} cardFallbackByPlayerId={fallback} />);

    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(4);
    expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(0);
  });

  it('usa memoria de cartas por userId cuando no hay fallback por playerId', () => {
    const frame = makeFrame({
      players: [
        { ...makeFrame().players[0], privateCards: undefined, revealedCards: [], cardCount: 4 },
        makeFrame().players[1],
      ],
    });
    const fallbackByUser = new Map<string, string[]>([['u1', ['5-O', '6-C', '7-E', '8-B']]]);

    render(<ReplayBoard frame={frame} cardFallbackByUserId={fallbackByUser} />);

    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(4);
  });

  it('no renderiza cartas cuando no hay visibles ni cardCount', () => {
    const frame = makeFrame({
      players: [
        { ...makeFrame().players[0], privateCards: undefined, revealedCards: [], cardCount: 0 },
        makeFrame().players[1],
      ],
    });

    render(<ReplayBoard frame={frame} />);

    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(0);
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(0);
  });

  it('trata cardCount ausente como cero cartas ocultas', () => {
    const playerWithoutCardCount = { ...makeFrame().players[0] } as any;
    delete playerWithoutCardCount.cardCount;
    const frame = makeFrame({ players: [playerWithoutCardCount, makeFrame().players[1]] });

    render(<ReplayBoard frame={frame} />);

    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(0);
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(0);
  });

  it('atenúa (sin ocultar) el bote de pique cuando es cero, como en la mesa', () => {
    render(<ReplayBoard frame={makeFrame({ piquePot: 0 })} />);

    const pique = screen.getByTestId('replay-pot-pique');
    // Ya no se usa sr-only: el pozo de pique sigue visible pero atenuado.
    expect(pique).toHaveClass('opacity-55');
    expect(pique).not.toHaveClass('opacity-100');
    expect(pique.className).not.toMatch(/\bsr-only\b/);
  });

  it('muestra el bote de pique a plena opacidad cuando es mayor que cero', () => {
    render(<ReplayBoard frame={makeFrame({ piquePot: 100_000 })} />);

    const pique = screen.getByTestId('replay-pot-pique');
    expect(pique).toHaveClass('opacity-100');
    expect(pique).not.toHaveClass('opacity-55');
  });

  it('revela cartas privadas en SHOWDOWN', () => {
    const frame = makeFrame({
      phase: 'SHOWDOWN',
      players: [
        { ...makeFrame().players[0], privateCards: ['12-O', '11-C', '10-E', '01-B'] },
        makeFrame().players[1],
      ],
    });
    render(<ReplayBoard frame={frame} />);
    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(4);
  });

  it('muestra el jugador foldeado con data-folded="true"', () => {
    const frame = makeFrame();
    frame.players[1].isFolded = true;
    render(<ReplayBoard frame={frame} />);
    expect(screen.getByTestId('replay-player-p2')).toHaveAttribute('data-folded', 'true');
  });

  it('no pinta la carta del fondo cuando el frame no trae bottomCard', () => {
    const frame = makeFrame({ bottomCard: null as unknown as string });
    render(<ReplayBoard frame={frame} />);
    // normalizeBottomCard devuelve null → TablePots no renderiza la carta.
    expect(screen.queryByTestId('bottom-card')).not.toBeInTheDocument();
  });

  it('tolera jugadores sin privateCards ni revealedCards definidos', () => {
    const base = makeFrame();
    const player = { ...base.players[0] } as Record<string, unknown>;
    delete player.privateCards;
    delete player.revealedCards;
    // cardCount>0 pero sin arrays de cartas → se pintan dorsos sin romper.
    const frame = makeFrame({ players: [player as never, base.players[1]] });
    render(<ReplayBoard frame={frame} />);
    const aliceCards = screen.getByTestId('replay-player-p1-cards');
    expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(4);
  });

  it('muestra el chip stack de cada jugador', () => {
    render(<ReplayBoard frame={makeFrame()} />);
    expect(screen.getByTestId('replay-player-p1-chips')).toHaveTextContent('10.000');
    expect(screen.getByTestId('replay-player-p2-chips')).toHaveTextContent('8.000');
  });

  it('renderiza hasta 7 asientos cuando el frame tiene 7 jugadores', () => {
    const base = makeFrame();
    const players = Array.from({ length: 7 }).map((_, i) => ({
      ...base.players[0],
      id: `p${i + 1}`,
      userId: `u${i + 1}`,
      nickname: `P${i + 1}`,
      turnOrder: i + 1,
      isDealer: i === 0,
    }));
    render(<ReplayBoard frame={{ ...base, players }} />);
    for (let i = 1; i <= 7; i++) {
      expect(screen.getByTestId(`replay-player-p${i}`)).toBeInTheDocument();
    }
  });

  it('renderiza correctamente solo 3 asientos cuando hay 3 jugadores (sin pintar slots vacíos)', () => {
    const base = makeFrame();
    const players = base.players.slice(0, 1).concat([
      { ...base.players[1], id: 'p3', userId: 'u3', nickname: 'Carla', turnOrder: 3 },
      { ...base.players[1], id: 'p4', userId: 'u4', nickname: 'Dani', turnOrder: 4 },
    ]);
    render(<ReplayBoard frame={{ ...base, players }} />);
    expect(screen.getByTestId('replay-player-p1')).toBeInTheDocument();
    expect(screen.getByTestId('replay-player-p3')).toBeInTheDocument();
    expect(screen.getByTestId('replay-player-p4')).toBeInTheDocument();
    // No debería aparecer ningún slot vacío visible
    expect(screen.queryByText('VACÍO')).not.toBeInTheDocument();
  });

  describe('formato de cartas tolerante (replay v2 retrocompatible)', () => {
    it('parseCard acepta el formato canónico "valor-Palo" (1-O, 7-B)', () => {
      expect(parseCard('1-O')).toEqual({ value: 1, suit: 'Oros' });
      expect(parseCard('7-B')).toEqual({ value: 7, suit: 'Bastos' });
      expect(parseCard('12-Copas')).toEqual({ value: 12, suit: 'Copas' });
    });

    it('parseCard acepta el formato compacto histórico (3O, 7B)', () => {
      expect(parseCard('3O')).toEqual({ value: 3, suit: 'Oros' });
      expect(parseCard('7B')).toEqual({ value: 7, suit: 'Bastos' });
      expect(parseCard('5C')).toEqual({ value: 5, suit: 'Copas' });
      expect(parseCard('2E')).toEqual({ value: 2, suit: 'Espadas' });
    });

    it('parseCard devuelve null para cadenas vacías o inválidas', () => {
      expect(parseCard('')).toBeNull();
      expect(parseCard('XX')).toBeNull();
      expect(parseCard('-O')).toBeNull();
    });

    it('renderiza cartas privadas de frente cuando vienen en formato compacto', () => {
      const base = makeFrame();
      const frame = makeFrame({
        phase: 'SHOWDOWN',
        players: [
          { ...base.players[0], privateCards: ['3O', '5C', '7B', '2E'] },
          base.players[1],
        ],
      });
      render(<ReplayBoard frame={frame} />);
      const aliceCards = screen.getByTestId('replay-player-p1-cards');
      expect(aliceCards.querySelectorAll('[data-card-hidden="false"]').length).toBe(4);
      expect(aliceCards.querySelectorAll('[data-card-hidden="true"]').length).toBe(0);
    });
  });

  describe('showdown sin ghosting de cartas reveladas', () => {
    it('jugador foldeado en SHOWDOWN con privateCards no aplica grayscale', () => {
      const base = makeFrame();
      const frame = makeFrame({
        phase: 'SHOWDOWN',
        players: [
          {
            ...base.players[0],
            isFolded: true,
            privateCards: ['1-O', '2-C', '3-E', '4-B'],
          },
          base.players[1],
        ],
      });
      render(<ReplayBoard frame={frame} />);
      const aliceCards = screen.getByTestId('replay-player-p1-cards');
      const cardWrappers = aliceCards.querySelectorAll('[data-card-hidden="false"]');
      expect(cardWrappers.length).toBe(4);
      cardWrappers.forEach(el => {
        expect(el.className).not.toMatch(/grayscale/);
      });
    });

    it('jugador foldeado en SHOWDOWN_WAIT con revealedCards mantiene cartas opacas', () => {
      const base = makeFrame();
      const frame = makeFrame({
        phase: 'SHOWDOWN_WAIT',
        players: [
          {
            ...base.players[0],
            isFolded: true,
            revealedCards: ['1-O', '2-C', '3-E', '4-B'],
          },
          base.players[1],
        ],
      });
      render(<ReplayBoard frame={frame} />);
      const aliceCards = screen.getByTestId('replay-player-p1-cards');
      const cardWrappers = aliceCards.querySelectorAll('[data-card-hidden="false"]');
      expect(cardWrappers.length).toBe(4);
      cardWrappers.forEach(el => {
        expect(el.className).not.toMatch(/grayscale/);
      });
    });

    it('jugador foldeado fuera de showdown sí mantiene tratamiento atenuado', () => {
      const base = makeFrame();
      const frame = makeFrame({
        phase: 'PIQUE',
        players: [
          { ...base.players[0], isFolded: true },
          base.players[1],
        ],
      });
      render(<ReplayBoard frame={frame} />);
      const seat = screen.getByTestId('replay-player-p1');
      expect(seat).toHaveAttribute('data-folded', 'true');
    });

    it('jugador foldeado antes de showdown atenúa cartas visibles recuperadas', () => {
      const base = makeFrame();
      const frame = makeFrame({
        phase: 'PIQUE',
        players: [
          { ...base.players[0], isFolded: true, privateCards: undefined, revealedCards: [], cardCount: 4 },
          base.players[1],
        ],
      });
      const fallback = new Map<string, string[]>([['p1', ['1-O', '2-C', '3-E', '4-B']]]);

      render(<ReplayBoard frame={frame} cardFallbackByPlayerId={fallback} />);

      const aliceCards = screen.getByTestId('replay-player-p1-cards');
      const cardWrappers = aliceCards.querySelectorAll('[data-card-hidden="false"]');
      expect(cardWrappers.length).toBe(4);
      cardWrappers.forEach(el => {
        expect(el.className).toMatch(/grayscale/);
      });
    });
  });

  describe('layout móvil 7 jugadores con anclas separadas', () => {
    function build7PlayerFrame(): ReplayFrame {
      const base = makeFrame();
      const players = Array.from({ length: 7 }).map((_, i) => ({
        ...base.players[0],
        id: `p${i + 1}`,
        userId: `u${i + 1}`,
        nickname: `P${i + 1}`,
        turnOrder: i + 1,
        isDealer: i === 0,
      }));
      return { ...base, players };
    }

    it('adapta siete asientos sin imponer ancho mínimo ni escalar las manos', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} />);
      expect(screen.getByTestId('replay-board')).not.toHaveClass('min-w-[1100px]');
      expect(screen.getByTestId('replay-player-p1-cards')).not.toHaveClass('scale-60');
      expect(screen.getByTestId('replay-player-p1-cards')).toHaveClass('flex-nowrap');
      expect(screen.getByTestId('replay-player-p1-cards').querySelector('[data-card-hidden] > div')).toHaveClass('w-full!');
    });

    it.each([
      [3, ['p1', 'p2'], ['p3']],
      [4, ['p1', 'p2'], ['p4', 'p3']],
      [5, ['p1', 'p2', 'p3'], ['p5', 'p4']],
      [6, ['p1', 'p2', 'p3'], ['p6', 'p5', 'p4']],
      [7, ['p1', 'p2', 'p3', 'p4'], ['p7', 'p6', 'p5']],
    ])('distribuye %i jugadores en orden circular alrededor del centro', (count, top, bottom) => {
      const base = build7PlayerFrame();
      render(<ReplayBoard frame={{ ...base, players: base.players.slice(0, count) }} />);
      const ids = (zone: string) => Array.from(screen.getByTestId(zone).children, el => el.id.replace('replay-seat-', ''));
      expect(ids('replay-seats-top')).toEqual(top);
      expect(ids('replay-seats-bottom')).toEqual(bottom);
    });

    it.each([3, 4, 5, 6, 7])('muestra cartas identificables para %i jugadores en showdown', (count) => {
      const base = build7PlayerFrame();
      const players = base.players.slice(0, count).map(player => ({ ...player, privateCards: ['1-O', '2-C', '3-E', '4-B'] }));
      render(<ReplayBoard frame={{ ...base, phase: 'SHOWDOWN', players }} />);
      expect(screen.getAllByText('1 O')).toHaveLength(count);
      expect(screen.getAllByText('2 C')).toHaveLength(count);
      expect(screen.getAllByText('3 E')).toHaveLength(count);
      expect(screen.getAllByText('4 B')).toHaveLength(count);
    });

    it('mantiene las etiquetas históricas de dos dígitos dentro del ancho de cada carta', () => {
      const base = build7PlayerFrame();
      const players = base.players.map(player => ({ ...player, privateCards: ['12-O', '1-C', '7-E', '11-B'] }));
      render(<ReplayBoard frame={{ ...base, phase: 'SHOWDOWN', players }} />);
      expect(screen.getAllByText('12 O')[0]).toHaveClass('w-full', 'break-words');
      expect(screen.getAllByText('11 B')[0]).toHaveClass('w-full', 'break-words');
    });

    it.each(['BARAJANDO', 'PIQUE', 'DESCARTE', 'APUESTA_4_CARTAS', 'SHOWDOWN', 'END'])('en %s no inventa valores para cartas ocultas', (phase) => {
      render(<ReplayBoard frame={{ ...build7PlayerFrame(), phase }} />);
      expect(screen.queryByText('1 O')).not.toBeInTheDocument();
      expect(document.querySelectorAll('[data-card-hidden="true"]')).toHaveLength(28);
    });

    it('cada asiento tiene un ancla de avatar y un ancla de cartas separadas', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} />);
      for (let i = 1; i <= 7; i++) {
        const seat = screen.getByTestId(`replay-player-p${i}`);
        expect(seat.querySelector('[data-seat-zone="avatar"]')).toBeTruthy();
        expect(seat.querySelector('[data-seat-zone="cards"]')).toBeTruthy();
      }
    });

    it('ubica los pozos en la franja superior separados del mazo', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} />);
      const header = screen.getByTestId('replay-table-header');
      expect(header).toContainElement(screen.getByTestId('replay-pot-main'));
      expect(header).toContainElement(screen.getByTestId('replay-pot-pique'));
      expect(header).not.toContainElement(screen.getByTestId('deck-card'));
      expect(header.parentElement).not.toBe(screen.getByTestId('table-wood-base').parentElement);
      expect(screen.getByTestId('bottom-card')).toBeInTheDocument();
    });

    it('mantiene la cabecera accesible al desplazar una mesa en pantalla completa', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} fullscreenHeaderControls={<button>Controles</button>} />);
      expect(screen.getByTestId('replay-table-header')).toHaveClass('sticky', 'top-0');
    });

    it('reduce la tipografía del pozo compacto para importes largos', () => {
      render(<ReplayBoard frame={{ ...build7PlayerFrame(), pot: 123456789000 }} />);
      expect(screen.getByTestId('replay-pot-main')).toHaveTextContent('1.234.567.890');
    });

    it('mantiene los importes de los pozos sin partir en horizontal compacto', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} fullscreenHeaderControls={<button>Controles</button>} />);
      expect(screen.getByTestId('replay-table-header')).toHaveClass('flex-wrap');
      for (const id of ['replay-pot-main', 'replay-pot-pique']) {
        expect(screen.getByTestId(id)).toHaveClass('shrink-0');
        expect(screen.getByTestId(id).lastElementChild).toHaveClass('[@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:whitespace-nowrap');
      }
    });

    it('no reserva ancho para Mano en el asiento compacto', () => {
      render(<ReplayBoard frame={build7PlayerFrame()} />);
      const avatar = screen.getByTestId('replay-player-p1').querySelector('[data-seat-zone="avatar"]');
      expect(avatar).toHaveClass('[@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)]:absolute');
      expect(avatar).toHaveClass('[@media(orientation:landscape)_and_(max-height:400px)_and_(min-width:560px)]:[&_.group>div:nth-child(2)>div]:px-[2px]!');
      expect(avatar?.className).not.toContain('max-w-[calc(100%_-_52px)]');
    });
  });
});

it('no atribuye a un rival el asiento que carece de apodo', () => {
  const frame = makeFrame()
  frame.players[0].nickname = ''
  render(<ReplayBoard frame={frame} />)
  expect(screen.getAllByText('VACÍO').length).toBeGreaterThan(0)
  expect(screen.getByText('Bob')).toBeVisible()
  expect(screen.queryByText('Alice')).toBeNull()
})
