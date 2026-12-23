import { render, screen, fireEvent } from '@testing-library/react';
import { ActionControls } from '../ActionControls';

describe('ActionControls', () => {
  const mockRoom = {
    send: jest.fn(),
  } as any;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Límite acumulado por mano de Beta 1', () => {
    const mine = { room: mockRoom, isMyTurn: true, myChips: 1_600_000_000, handBetCents: 9_700_000 };

    it('el pique reabierto solo compromete el resto disponible', () => {
      render(<ActionControls {...mine} phase="PIQUE" currentMaxBet={500_000} piqueReopenActive />)
      fireEvent.click(screen.getByRole('button', { name: 'Resto 3.000' }))
      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 300_000 })
    })

    it.each(['APUESTA_4_CARTAS','GUERRA','CANTICOS','GUERRA_JUEGO','GUERRA_LATERAL'])(
      'iguala parcialmente en %s sin usar el saldo reservado para otras manos', phase => {
        render(<ActionControls {...mine} phase={phase} currentMaxBet={800_000} myRoundBet={400_000} />)
        fireEvent.click(screen.getByRole('button', { name: 'IR Resto 3.000' }))
        expect(mockRoom.send).toHaveBeenCalledWith('action', expect.objectContaining({ action: 'resto' }))
      })

    it.each(['PIQUE','GUERRA'])('no confirma una selección superior al cupo en %s', phase => {
      const confirm = jest.fn()
      render(<ActionControls {...mine} phase={phase} totalBet={500_000} onBetConfirm={confirm} />)
      const button = screen.getByRole('button', { name: /IR!/ })
      expect(button).toBeDisabled()
      fireEvent.click(button)
      expect(confirm).not.toHaveBeenCalled()
    })

    it('permite llegar al límite y exige que una subida supere al precio actual', () => {
      const confirm = jest.fn()
      const props = { ...mine, phase: 'GUERRA', totalBet: 300_000, myRoundBet: 200_000, onBetConfirm: confirm }
      const { rerender } = render(<ActionControls {...props} currentMaxBet={500_000} />)
      expect(screen.getByRole('button', { name: /IR!/ })).toBeDisabled()
      rerender(<ActionControls {...props} currentMaxBet={400_000} />)
      fireEvent.click(screen.getByRole('button', { name: /IR!/ }))
      expect(confirm).toHaveBeenCalledTimes(1)
    })

    it('la validación solo permite igualar el cupo disponible y conserva el reclamo al agotarlo', () => {
      const props = { ...mine, phase: 'JUEGO_VALIDACION', juegoValidation: { minPique: 500_000, hasJuego: true, handType: 'CHIVO' } }
      const { rerender } = render(<ActionControls {...props} />)
      fireEvent.click(screen.getByRole('button', { name: /igualar al principal 3.000/i }))
      expect(mockRoom.send).toHaveBeenCalledWith('juego-validation-response', { action: 'call', amount: 300_000 })
      rerender(<ActionControls {...props} handBetCents={10_000_000} isAllIn />)
      expect(screen.queryByRole('button', { name: /igualar/i })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Llevo Juego' }))
      expect(mockRoom.send).toHaveBeenCalledWith('juego-validation-response', { action: 'claim-juego' })
    })

    it('no ofrece apuestas al llegar al tope pero conserva descarte y declaración', () => {
      const props = { ...mine, handBetCents: 10_000_000 }
      const { rerender } = render(<ActionControls {...props} phase="GUERRA" currentMaxBet={500_000} />)
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      rerender(<ActionControls {...props} phase="DESCARTE" selectedCards={['01-O']} isAllIn />)
      fireEvent.click(screen.getByRole('button', { name: /botar 1/i }))
      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'discard', droppedCards: ['01-O'] })
      rerender(<ActionControls {...props} phase="DECLARAR_JUEGO" isAllIn validJuegoOption={{ hasJuego: true, handType: 'PRIMERA' }} />)
      fireEvent.click(screen.getByRole('button', { name: 'Llevo juego' }))
      expect(mockRoom.send).toHaveBeenCalledWith('declarar-juego', { tiene: true })
    })
  })

  describe('LOBBY Phase', () => {
    it('Should return null or empty when it is not my turn', () => {
      const { container } = render(
        <ActionControls 
          room={mockRoom} 
          phase="LOBBY" 
          isMyTurn={false} 
        />
      );
      expect(container).toBeEmptyDOMElement();
    });
  });

  it('iguala el pique reabierto por la cantidad exacta con saldo justo', () => {
    render(<ActionControls room={mockRoom} phase="PIQUE" isMyTurn currentMaxBet={500_000} myChips={500_000} piqueReopenActive />)
    fireEvent.click(screen.getByRole('button', { name: /^IGUALAR/i }))
    expect(mockRoom.send).toHaveBeenCalledTimes(1)
    expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 500_000 })
  })

  it('no permite abrir un pique una centésima por debajo del mínimo', () => {
    const confirm = jest.fn()
    const props = { room: mockRoom, phase: 'PIQUE', isMyTurn: true, minPique: 500_000, myChips: 1_000_000, onBetConfirm: confirm }
    const { rerender } = render(<ActionControls {...props} totalBet={499_999} />)
    const button = screen.getByRole('button', { name: /IR!/i })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(confirm).not.toHaveBeenCalled()
    rerender(<ActionControls {...props} totalBet={500_000} />)
    fireEvent.click(screen.getByRole('button', { name: /IR!/i }))
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('durante el descarte no permite pasar ni enviar un descarte vacío', () => {
    render(<ActionControls room={mockRoom} phase="DESCARTE" isMyTurn selectedCards={[]} />)
    expect(screen.queryByRole('button', { name: /paso|botar/i })).not.toBeInTheDocument()
    expect(mockRoom.send).not.toHaveBeenCalled()
  })

  describe('PIQUE Phase', () => {
    it('Should not render action buttons if it is NOT my turn', () => {
      const { container } = render(
        <ActionControls 
          room={mockRoom} 
          phase="PIQUE" 
          isMyTurn={false} 
        />
      );
      expect(container).toBeEmptyDOMElement();
    });

    it('Should render IR and Paso buttons if it IS my turn', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="PIQUE" 
          isMyTurn={true} 
          myChips={5000} 
        />
      );
      
      expect(screen.getByText('Paso')).toBeInTheDocument();
    });

    it('Should send fixed pique amount and clear selection when player can afford it', () => {
      const onClearSelection = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="PIQUE"
          isMyTurn={true}
          currentMaxBet={1_000_000}
          myChips={2_000_000}
          onClearSelection={onClearSelection}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'VOY 10.000' }));

      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 1_000_000 });
      expect(onClearSelection).toHaveBeenCalled();
    });

    it('Should send all available chips when fixed pique is unaffordable', () => {
      const onClearSelection = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="PIQUE"
          isMyTurn={true}
          currentMaxBet={1_000_000}
          myChips={300_000}
          onClearSelection={onClearSelection}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Resto/i }));

      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'voy', amount: 300_000 });
      expect(onClearSelection).toHaveBeenCalled();
    });

    it('Should expose free pique clear and disabled confirm when bet is below minimum', () => {
      const onBetClear = jest.fn();
      const onBetConfirm = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="PIQUE"
          isMyTurn={true}
          totalBet={100_000}
          minPique={500_000}
          onBetClear={onBetClear}
          onBetConfirm={onBetConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Limpiar/i }));

      expect(onBetClear).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: /IR/i })).toBeDisabled();
      expect(screen.getByText(/Mín:/i)).toBeInTheDocument();
      expect(onBetConfirm).not.toHaveBeenCalled();
    });

    it('Should call room.send("action", { action: "paso" }) when PASO is clicked', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="PIQUE" 
          isMyTurn={true} 
          myChips={100} 
        />
      );

      const pasoButton = screen.getByText('Paso').closest('button');
      fireEvent.click(pasoButton!);

      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'paso' });
      expect(window.navigator.vibrate).toHaveBeenCalledWith(50);
    });
  });

  describe('Betting Phases (APUESTA_4_CARTAS / GUERRA / CANTICOS)', () => {
    it('Should render Paso (check) when no active bet and it IS my turn', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="GUERRA" 
          isMyTurn={true} 
          myChips={5000}
          currentMaxBet={0}
          myRoundBet={0}
        />
      );

      expect(screen.getByText('Paso')).toBeInTheDocument();
    });

    it('Should render IR (call) button when there is an active bet', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="GUERRA" 
          isMyTurn={true} 
          myChips={5000}
          currentMaxBet={2000}
          myRoundBet={0}
        />
      );

      expect(screen.getByText(/IR/)).toBeInTheDocument();
    });

    it('Should render Resto button when player cannot afford to call', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="GUERRA" 
          isMyTurn={true} 
          myChips={500}
          currentMaxBet={2000}
          myRoundBet={0}
        />
      );

      expect(screen.getByText(/IR Resto/)).toBeInTheDocument();
    });

    it('Should send igualar and resto actions from active 4-card bets', () => {
      const onClearSelection = jest.fn();
      const { rerender } = render(
        <ActionControls
          room={mockRoom}
          phase="GUERRA"
          isMyTurn={true}
          myChips={5000}
          currentMaxBet={2000}
          myRoundBet={500}
          onClearSelection={onClearSelection}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /IR/ }));
      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'igualar' });
      expect(onClearSelection).toHaveBeenCalled();

      mockRoom.send.mockClear();
      onClearSelection.mockClear();
      rerender(
        <ActionControls
          room={mockRoom}
          phase="GUERRA"
          isMyTurn={true}
          myChips={500}
          currentMaxBet={2000}
          myRoundBet={0}
          onClearSelection={onClearSelection}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /IR Resto/i }));
      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'resto' });
      expect(onClearSelection).toHaveBeenCalled();
    });

    it('Should clear or confirm a raise bet in 4-card betting phases', () => {
      const onBetClear = jest.fn();
      const onBetConfirm = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="APUESTA_4_CARTAS"
          isMyTurn={true}
          totalBet={1_000_000}
          myChips={2_000_000}
          onBetClear={onBetClear}
          onBetConfirm={onBetConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Limpiar/i }));
      fireEvent.click(screen.getByRole('button', { name: /IR/i }));

      expect(onBetClear).toHaveBeenCalled();
      expect(onBetConfirm).toHaveBeenCalled();
    });

    it('Should return null when player is all-in', () => {
      const { container } = render(
        <ActionControls 
          room={mockRoom} 
          phase="GUERRA" 
          isMyTurn={true} 
          myChips={0}
          isAllIn={true}
        />
      );
      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('DESCARTE Phase', () => {
    it('Should render the instructions and dynamic discard button if it is my turn', () => {
      const selectedCards = ['01-Oros', '02-Copas'];
      
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DESCARTE" 
          isMyTurn={true} 
          selectedCards={selectedCards} 
        />
      );
      
      expect(screen.getByText(/Botar 2/)).toBeInTheDocument();
    });

    it('Should send discard action and request selection clearance', () => {
      const onClearSelection = jest.fn();
      
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DESCARTE" 
          isMyTurn={true} 
          selectedCards={['01-Oros']}
          onClearSelection={onClearSelection}
        />
      );
      
      const discardBtn = screen.getByText(/Botar 1/).closest('button');
      fireEvent.click(discardBtn!);

      expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'discard', droppedCards: ['01-Oros'] });
      expect(onClearSelection).toHaveBeenCalled();
    });

    it('Should send llevo-juego for players who passed with juego', () => {
      render(
        <ActionControls
          room={mockRoom}
          phase="DESCARTE"
          isMyTurn={true}
          passedWithJuego={true}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Llevo Juego/i }));

      expect(mockRoom.send).toHaveBeenCalledWith('llevo-juego');
    });
  });

  it.each([
    { currentMaxBet: 0, label: 'Mostrar' },
    { currentMaxBet: 100_000, label: 'Pasar sin botarse' },
  ])('en el lateral ofrece $label sin botar al jugador', ({ currentMaxBet, label }) => {
    render(<ActionControls room={mockRoom} phase="GUERRA_LATERAL" isMyTurn myChips={700_000} currentMaxBet={currentMaxBet}
      lateralDecision="turno-lateral-vigente" />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(mockRoom.send).toHaveBeenCalledWith('action', { action: 'paso', lateralDecision: 'turno-lateral-vigente' });
  });

  describe('DECLARAR_JUEGO Phase', () => {
    it('Should show only "Tengo" button when server says hasJuego = true', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          validJuegoOption={{ hasJuego: true, handType: 'PRIMERA' }}
        />
      );

      expect(screen.getByText(/Tengo PRIMERA/)).toBeInTheDocument();
      expect(screen.queryByText(/No Tengo Juego/)).not.toBeInTheDocument();
    });

    it('Should show only "No Tengo Juego" button when server says hasJuego = false', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          validJuegoOption={{ hasJuego: false, handType: 'NINGUNA' }}
        />
      );

      expect(screen.getByText(/No Tengo Juego/)).toBeInTheDocument();
      // Should NOT show "Tengo PRIMERA/CHIVO/SEGUNDA" buttons
      expect(screen.queryByText(/Tengo PRIMERA/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Tengo CHIVO/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Tengo SEGUNDA/)).not.toBeInTheDocument();
    });

    it('Should show loading state when validJuegoOption is null', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          validJuegoOption={null}
        />
      );

      expect(screen.getByText(/Evaluando/)).toBeInTheDocument();
    });

    it('Should send declarar-juego with tiene:true when clicking Tengo', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          validJuegoOption={{ hasJuego: true, handType: 'CHIVO' }}
        />
      );

      const btn = screen.getByText(/Tengo CHIVO/).closest('button');
      fireEvent.click(btn!);

      expect(mockRoom.send).toHaveBeenCalledWith('declarar-juego', { tiene: true });
    });

    it('Should send declarar-juego with tiene:false when clicking No Tengo', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          validJuegoOption={{ hasJuego: false, handType: 'NINGUNA' }}
        />
      );

      const btn = screen.getByText(/No Tengo Juego/).closest('button');
      fireEvent.click(btn!);

      expect(mockRoom.send).toHaveBeenCalledWith('declarar-juego', { tiene: false });
    });

    it('muestra solo Llevo juego para el jugador de resto y no envía el canto de pique', () => {
      render(
        <ActionControls 
          room={mockRoom} 
          phase="DECLARAR_JUEGO" 
          isMyTurn={true}
          isAllIn={true}
          validJuegoOption={{ hasJuego: true, handType: 'SEGUNDA' }}
        />
      );

      const button = screen.getByRole('button', { name: /^Llevo juego$/i });
      expect(screen.getAllByRole('button')).toEqual([button]);
      fireEvent.click(button);
      expect(mockRoom.send).toHaveBeenCalledTimes(1);
      expect(mockRoom.send).toHaveBeenCalledWith('declarar-juego', { tiene: true });
    });
  });

  describe('paso-juego-choice prompt', () => {
    it('envía un reclamo explícito al pulsar Llevo Juego con cuatro cartas', () => {
      const onPasoJuegoResolved = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="APUESTA_4_CARTAS"
          isMyTurn={true}
          currentMaxBet={500_000}
          pasoJuegoChoice={{ hasJuego: true, handType: 'PRIMERA' }}
          onPasoJuegoResolved={onPasoJuegoResolved}
        />
      );

      expect(mockRoom.send).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /Llevo Juego/i }));
      expect(mockRoom.send.mock.calls).toEqual([['paso-juego-response', { llevaJuego: true }]]);
      expect(onPasoJuegoResolved).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['CHIVO', /conservas tus cartas sin mostrarlas.*aporte previo/i],
      ['SEGUNDA', /te botas y devuelves tus cartas al mazo/i],
      ['PRIMERA', /te botas y devuelves tus cartas al mazo/i],
    ])('permite no cantar %s y anticipa qué ocurre al pasar o guardar silencio', (handType, consequence) => {
      const onPasoJuegoResolved = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="APUESTA_4_CARTAS"
          isMyTurn={true}
          currentMaxBet={500_000}
          pasoJuegoChoice={{ hasJuego: true, handType }}
          onPasoJuegoResolved={onPasoJuegoResolved}
        />
      );

      expect(screen.getByRole('button', { name: 'Llevo Juego' })).toBeInTheDocument();
      expect(screen.getByText(/si no cantas o se agota el tiempo/i)).toHaveTextContent(consequence);
      fireEvent.click(screen.getByRole('button', { name: 'No cantar' }));

      expect(mockRoom.send.mock.calls).toEqual([['paso-juego-response', { llevaJuego: false }]]);
      expect(onPasoJuegoResolved).toHaveBeenCalledTimes(1);
    });

    it.each(['GUERRA', 'CANTICOS', 'GUERRA_JUEGO'])('mantiene una sola acción con juego durante %s', (phase) => {
      render(
        <ActionControls
          room={mockRoom}
          phase={phase}
          isMyTurn={true}
          pasoJuegoChoice={{ hasJuego: true, handType: 'CHIVO' }}
        />
      );

      expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Llevo Juego' })]);
    });

    it('sends No Llevo when the server says the player has no juego', () => {
      const onPasoJuegoResolved = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="APUESTA_4_CARTAS"
          isMyTurn={true}
          pasoJuegoChoice={{ hasJuego: false, handType: 'NINGUNA' }}
          onPasoJuegoResolved={onPasoJuegoResolved}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /No Llevo/i }));

      expect(mockRoom.send).toHaveBeenCalledWith('paso-juego-response', { llevaJuego: false });
      expect(onPasoJuegoResolved).toHaveBeenCalled();
    });
  });

  describe('JUEGO_VALIDACION', () => {
    it('shows the three server actions and sends the selected validation response', () => {
      render(
        <ActionControls
          room={mockRoom}
          phase="JUEGO_VALIDACION"
          myChips={500_000}
          isMyTurn={true}
          juegoValidation={{ hasJuego: true, handType: 'PRIMERA', minPique: 500000 }}
          onJuegoValidationResolved={jest.fn()}
        />
      );

      expect(screen.getByRole('button', { name: /pasar/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /igualar/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /llevo juego/i })).toBeInTheDocument();
      expect(screen.getByText(/solo «llevo juego» reclama el pique.*valor de la mano/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /llevo juego/i }));

      expect(mockRoom.send.mock.calls).toEqual([['juego-validation-response', { action: 'claim-juego' }]]);
    });

    it('igualar al pozo principal no reclama el pique aunque el jugador tenga juego', () => {
      const onResolved = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="JUEGO_VALIDACION"
          myChips={500_000}
          isMyTurn={true}
          juegoValidation={{ hasJuego: true, handType: 'SEGUNDA', minPique: 500_000 }}
          onJuegoValidationResolved={onResolved}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /igualar al principal/i }));

      expect(mockRoom.send.mock.calls).toEqual([['juego-validation-response', { action: 'call', amount: 500_000 }]]);
      expect(onResolved).toHaveBeenCalledTimes(1);
    });

    it('pasar no envía importe e igualar envía el pique mínimo; ambos cierran el aviso', () => {
      const onResolved = jest.fn();
      render(
        <ActionControls
          room={mockRoom}
          phase="JUEGO_VALIDACION"
          myChips={500_000}
          isMyTurn={true}
          juegoValidation={{ hasJuego: false, handType: '', minPique: 500000 }}
          onJuegoValidationResolved={onResolved}
        />
      );
      expect(screen.getByText(/No tienes combinación/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /llevo juego/i })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /pasar/i }));
      expect(mockRoom.send).toHaveBeenCalledWith('juego-validation-response', { action: 'pass' });
      fireEvent.click(screen.getByRole('button', { name: /igualar/i }));
      expect(mockRoom.send).toHaveBeenCalledWith('juego-validation-response', { action: 'call', amount: 500000 });
      expect(onResolved).toHaveBeenCalledTimes(2);
    });

    it('no muestra el botón Paso de apuestas cuando ya respondió (juegoValidation=null) en JUEGO_VALIDACION', () => {
      const { container } = render(
        <ActionControls
          room={mockRoom}
          phase="JUEGO_VALIDACION"
          myChips={500_000}
          isMyTurn={true}
          juegoValidation={null}
        />
      );
      expect(container.firstChild).toBeNull();
      expect(screen.queryByRole('button', { name: /paso/i })).not.toBeInTheDocument();
    });
  });
});
