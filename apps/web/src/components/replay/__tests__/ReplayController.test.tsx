import { render, screen, fireEvent, act } from '@testing-library/react';
import { ReplayController } from '../ReplayController';
import type { ReplayFrame } from '@/types/replay';

jest.mock('framer-motion', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const passthrough = (tag: string) => {
    const Component = React.forwardRef(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }: any, ref: any) => React.createElement(tag, { ...props, ref }, children));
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

function baseFrame(seq: number, phase: string, pot: number): ReplayFrame {
  return {
    seq,
    ts: 1_700_000_000_000 + seq * 1000,
    eventIdx: seq,
    phase,
    dealerId: 'p1',
    activeManoId: 'p1',
    turnPlayerId: 'p2',
    pot,
    piquePot: 0,
    currentMaxBet: 500,
    bottomCard: '07-O',
    countdown: 30,
    players: [
      {
        id: 'p1', userId: 'u1', nickname: 'Alice', avatarUrl: '',
        chips: 10000, turnOrder: 1, roundBet: 0, cardCount: 4,
        revealedCards: [], isDealer: true, isFolded: false, isAllIn: false,
        isWaiting: false, isConnected: true, hasActed: false,
      },
      {
        id: 'p2', userId: 'u2', nickname: 'Bob', avatarUrl: '',
        chips: 8000, turnOrder: 2, roundBet: 0, cardCount: 4,
        revealedCards: [], isDealer: false, isFolded: false, isAllIn: false,
        isWaiting: false, isConnected: true, hasActed: false,
      },
    ],
  };
}

const FRAMES: ReplayFrame[] = [
  baseFrame(0, 'PIQUE', 0),
  baseFrame(1, 'DESCARTE', 1000),
  baseFrame(2, 'APUESTA_4_CARTAS', 3000),
  baseFrame(3, 'SHOWDOWN', 5000),
];

describe('ReplayController', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renderiza el primer frame por defecto', () => {
    render(<ReplayController frames={FRAMES} />);
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/pique/i);
  });

  it('avanza al siguiente frame al pulsar el botón siguiente', () => {
    render(<ReplayController frames={FRAMES} />);
    fireEvent.click(screen.getByTestId('replay-next'));
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);
  });

  it('retrocede al frame previo', () => {
    render(<ReplayController frames={FRAMES} initialIndex={2} />);
    fireEvent.click(screen.getByTestId('replay-prev'));
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);
  });

  it('no retrocede por debajo de 0', () => {
    render(<ReplayController frames={FRAMES} />);
    fireEvent.click(screen.getByTestId('replay-prev'));
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/pique/i);
  });

  it('no avanza más allá del último frame', () => {
    render(<ReplayController frames={FRAMES} initialIndex={FRAMES.length - 1} />);
    fireEvent.click(screen.getByTestId('replay-next'));
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/showdown/i);
  });

  it('muestra el contador de frames "N / total"', () => {
    render(<ReplayController frames={FRAMES} initialIndex={1} />);
    expect(screen.getByTestId('replay-counter')).toHaveTextContent('2 / 4');
  });

  it('play autoavanza frames en intervalos', () => {
    render(<ReplayController frames={FRAMES} intervalMs={1000} />);
    fireEvent.click(screen.getByTestId('replay-play'));
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);
  });

  it('pausa el autoavance', () => {
    render(<ReplayController frames={FRAMES} intervalMs={1000} />);
    fireEvent.click(screen.getByTestId('replay-play'));
    fireEvent.click(screen.getByTestId('replay-play'));
    act(() => { jest.advanceTimersByTime(5000); });
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/pique/i);
  });

  it('detiene autoplay en el último frame', () => {
    render(<ReplayController frames={FRAMES} intervalMs={500} />);
    fireEvent.click(screen.getByTestId('replay-play'));
    act(() => { jest.advanceTimersByTime(10_000); });
    expect(screen.getByTestId('replay-counter')).toHaveTextContent('4 / 4');
  });

  it('permite cambiar velocidad y la expone en el data-speed', () => {
    render(<ReplayController frames={FRAMES} intervalMs={1000} />);
    const speed2 = screen.getByTestId('replay-speed-2');
    fireEvent.click(speed2);
    expect(screen.getByTestId('replay-root')).toHaveAttribute('data-speed', '2');
  });

  it('flechas del teclado navegan entre frames', () => {
    render(<ReplayController frames={FRAMES} />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/pique/i);
  });

  it('barra espaciadora alterna reproducción sin cambiar frame inmediatamente', () => {
    render(<ReplayController frames={FRAMES} intervalMs={1000} />);

    fireEvent.keyDown(window, { key: ' ' });
    expect(screen.getByTestId('replay-play')).toHaveAccessibleName('Pausar');
    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/pique/i);

    fireEvent.keyDown(window, { key: ' ' });
    expect(screen.getByTestId('replay-play')).toHaveAccessibleName('Reproducir');
  });

  it('si matchMedia no está disponible, play sigue funcionando sin solicitar fullscreen', async () => {
    const requestFullscreen = jest.fn().mockResolvedValue(undefined);
    const originalProtoRfs = (HTMLElement.prototype as any).requestFullscreen;
    const originalMm = window.matchMedia;
    (HTMLElement.prototype as any).requestFullscreen = requestFullscreen;
    // El controlador consulta matchMedia tanto para el modo horizontal corto
    // como para detectar móvil. Si el navegador no lo expone, debe degradar
    // sin romper: ni modo inmersivo ni intento de fullscreen.
    (window as any).matchMedia = undefined;

    try {
      render(<ReplayController frames={FRAMES} intervalMs={1000} />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('replay-play'));
      });

      expect(requestFullscreen).not.toHaveBeenCalled();
      expect(screen.getByTestId('replay-play')).toHaveAccessibleName('Pausar');
    } finally {
      (HTMLElement.prototype as any).requestFullscreen = originalProtoRfs;
      (window as any).matchMedia = originalMm;
    }
  });

  it('la barra de progreso salta al frame elegido y pausa la reproducción', () => {
    render(<ReplayController frames={FRAMES} intervalMs={1000} />);
    // Arranca la reproducción y luego arrastra el scrubber: debe pausar y saltar.
    fireEvent.click(screen.getByTestId('replay-play'));
    expect(screen.getByTestId('replay-play')).toHaveAccessibleName('Pausar');

    fireEvent.change(screen.getByTestId('replay-progress'), { target: { value: '3' } });

    expect(screen.getByTestId('replay-phase')).toHaveTextContent(/showdown/i);
    expect(screen.getByTestId('replay-counter')).toHaveTextContent('4 / 4');
    expect(screen.getByTestId('replay-play')).toHaveAccessibleName('Reproducir');
  });

  it('muestra mensaje degradado si no hay frames', () => {
    render(<ReplayController frames={[]} />);
    expect(screen.getByTestId('replay-empty')).toBeInTheDocument();
    expect(screen.getByText('Sin mesa para reproducir')).toBeInTheDocument();
  });

  it('mantiene los controles normales en horizontal sin entrar en modo inmersivo', () => {
    const original = window.matchMedia;
    window.matchMedia = jest.fn().mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    try {
      render(<ReplayController frames={FRAMES} />);
      expect(screen.getByTestId('replay-fullscreen-target')).toHaveAttribute('data-immersive', 'false');
      expect(screen.getByTestId('replay-progress')).toBeInTheDocument();
      expect(screen.queryByTestId('replay-floating-controls')).not.toBeInTheDocument();
    } finally { window.matchMedia = original; }
  });

  it('permite que los controles se ajusten en pantallas bajas y estrechas', () => {
    render(<ReplayController frames={FRAMES} />);
    const progress = screen.getByTestId('replay-progress');
    expect(progress.parentElement).toHaveClass('[@media(max-height:500px)]:flex-wrap');
    expect(screen.getByRole('group', { name: 'Velocidad' }).parentElement).toHaveClass('flex-wrap');
    expect(screen.getByTestId('replay-play').parentElement).toHaveClass('flex-wrap');
    expect(screen.getByTestId('replay-play')).toHaveClass('shrink-0');
  });

  it('no intercepta las teclas de controles interactivos', () => {
    render(<ReplayController frames={FRAMES} />);
    fireEvent.keyDown(screen.getByTestId('replay-progress'), { key: 'ArrowRight' });
    expect(screen.getByTestId('replay-counter')).toHaveTextContent('1 / 4');
  });

  it('ofrece una mesa sin desplazamiento horizontal y conserva los controles', () => {
    render(<ReplayController frames={FRAMES} />);
    const viewport = screen.getByRole('region', { name: 'Mesa de la repetición' });
    expect(viewport).toHaveAttribute('tabindex', '0');
    expect(viewport).toHaveClass('overflow-x-hidden');
    expect(screen.queryByText(/desliza la mesa horizontalmente/i)).not.toBeInTheDocument();
    fireEvent.keyDown(viewport, { key: 'ArrowRight' });
    expect(screen.getByTestId('replay-counter')).toHaveTextContent('1 / 4');
  });

  it('no filtra cartas privadas de frames futuros al frame inicial', () => {
    // Bug histórico: el controller construía un mapa global recorriendo todos
    // los frames, lo que hacía que el primer frame mostrara cartas reveladas
    // en SHOWDOWN. La fuente de verdad debe ser progresiva (0..index).
    const frame0 = baseFrame(0, 'BARAJANDO', 0);
    // limpia privateCards y cardCount para frame inicial
    frame0.players = frame0.players.map(p => ({ ...p, cardCount: 0, privateCards: undefined }));
    const frame3 = baseFrame(3, 'SHOWDOWN', 5000);
    frame3.players = [
      { ...frame3.players[0], privateCards: ['12-O', '11-C', '10-E', '01-B'] },
      { ...frame3.players[1], privateCards: ['07-O', '05-C', '03-E', '06-B'] },
    ];
    const frames: ReplayFrame[] = [frame0, baseFrame(1, 'PIQUE', 0), baseFrame(2, 'DESCARTE', 0), frame3];

    render(<ReplayController frames={frames} />);

    // Index 0 no debe pintar ninguna carta de frente.
    expect(document.querySelectorAll('[data-card-hidden="false"]').length).toBe(0);
  });

  it('no usa final_hands como fallback en pasos intermedios', () => {
    const frame0 = baseFrame(0, 'BARAJANDO', 0);
    frame0.players = frame0.players.map(p => ({ ...p, cardCount: 0, privateCards: undefined }));
    const frames: ReplayFrame[] = [frame0, baseFrame(1, 'PIQUE', 0)];
    const finalHands = {
      u1: { cards: '12-O,11-C,10-E,01-B', nickname: 'Alice' },
      u2: { cards: '07-O,05-C,03-E,06-B', nickname: 'Bob' },
    };

    render(<ReplayController frames={frames} finalHands={finalHands} />);

    expect(document.querySelectorAll('[data-card-hidden="false"]').length).toBe(0);
  });

  it('en móvil reproducir no solicita fullscreen; el botón explícito sí', async () => {
    const original = HTMLElement.prototype.requestFullscreen;
    const originalMm = window.matchMedia;
    const request = jest.fn().mockResolvedValue(undefined);
    HTMLElement.prototype.requestFullscreen = request;
    window.matchMedia = jest.fn().mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    try {
      render(<ReplayController frames={FRAMES} />);
      fireEvent.click(screen.getByTestId('replay-play'));
      expect(request).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByTestId('replay-fullscreen')); });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.instances[0]).toBe(screen.getByTestId('replay-fullscreen-target'));
    } finally { HTMLElement.prototype.requestFullscreen = original; window.matchMedia = originalMm; }
  });

  it('controles flotantes navegan, pausan y salen de fullscreen', async () => {
    const requestFullscreen = jest.fn().mockResolvedValue(undefined);
    const exitFullscreen = jest.fn().mockResolvedValue(undefined);
    const originalProtoRfs = (HTMLElement.prototype as any).requestFullscreen;
    const originalExit = (document as any).exitFullscreen;
    const originalMm = window.matchMedia;
    (HTMLElement.prototype as any).requestFullscreen = requestFullscreen;
    (document as any).exitFullscreen = exitFullscreen;
    (window as any).matchMedia = jest.fn().mockImplementation((q: string) => ({
      matches: q.includes('max-width'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }));

    try {
      render(<ReplayController frames={FRAMES} initialIndex={1} intervalMs={1000} />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('replay-fullscreen'));
      });
      const callTarget = requestFullscreen.mock.instances[0] as HTMLElement;
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => callTarget,
      });
      await act(async () => {
        document.dispatchEvent(new Event('fullscreenchange'));
      });

      expect(screen.getByRole('region', { name: 'Mesa de la repetición' })).toHaveClass('overflow-y-auto');
      expect(screen.getByRole('region', { name: 'Mesa de la repetición' })).toHaveClass('overflow-x-auto');
      expect(screen.getByTestId('replay-board')).toHaveClass('min-h-full!');
      expect(screen.getByTestId('replay-board')).not.toHaveClass('h-full');
      expect(screen.getByTestId('replay-table-header')).toContainElement(screen.getByTestId('replay-header-controls'));
      expect(screen.getByTestId('replay-header-controls')).toHaveClass('hidden');
      expect(screen.getByTestId('replay-floating-controls')).toHaveClass('flex');

      fireEvent.click(screen.getByTestId('replay-header-next'));
      expect(screen.getByTestId('replay-phase')).toHaveTextContent(/apuesta/i);
      fireEvent.click(screen.getByTestId('replay-header-prev'));
      expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);

      fireEvent.click(screen.getByTestId('replay-floating-next'));
      expect(screen.getByTestId('replay-phase')).toHaveTextContent(/apuesta/i);

      fireEvent.click(screen.getByTestId('replay-floating-prev'));
      expect(screen.getByTestId('replay-phase')).toHaveTextContent(/descarte/i);

      fireEvent.click(screen.getByTestId('replay-floating-play'));
      expect(screen.getByTestId('replay-floating-play')).toHaveAccessibleName('Pausar');

      await act(async () => {
        fireEvent.click(screen.getByTestId('replay-floating-exit'));
      });
      expect(exitFullscreen).toHaveBeenCalled();
    } finally {
      (HTMLElement.prototype as any).requestFullscreen = originalProtoRfs;
      (document as any).exitFullscreen = originalExit;
      (window as any).matchMedia = originalMm;
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => null,
      });
    }
  });
});
