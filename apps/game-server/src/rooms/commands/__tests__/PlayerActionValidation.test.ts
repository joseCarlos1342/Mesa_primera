import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from 'colyseus'
import { MesaRoom } from '../../MesaRoom'
import { GameState, Player } from '../../../schemas/GameState'
import { SupabaseService } from '../../../services/SupabaseService'
import { AlertService } from '../../../services/AlertService'
import { canBetAll, handlePlayerAction, validateBetAmount, validateDroppedCards } from '../PlayerActionCommand'

describe('validación de descartes', () => {
  it('acepta únicamente cartas únicas que pertenecen a la mano', () => {
    expect(validateDroppedCards('1-O,2-C,3-E,4-B', ['1-O', '3-E'])).toBe(true)
    expect(validateDroppedCards('1-O,2-C,3-E,4-B', ['9-O'])).toBe(false)
    expect(validateDroppedCards('1-O,2-C,3-E,4-B', ['1-O', '1-O'])).toBe(false)
  })

  it('rechaza importes no enteros, infinitos o no positivos', () => {
    expect(validateBetAmount(500000)).toBe(true)
    expect(validateBetAmount(500000.5)).toBe(false)
    expect(validateBetAmount(Infinity)).toBe(false)
    expect(validateBetAmount(0)).toBe(false)
  })
})

describe('Acciones en cola y confirmación de apuestas', () => {
  let room: MesaRoom
  let player: Player
  let client: Client
  const bet = vi.fn<typeof SupabaseService.recordBet>()
  const alert = vi.fn<typeof AlertService.recoveryManualReview>()
  const receipt = { success: true, balance_after: 900 }
  const unknownReceipt = { success: false, uncertain: true, error: 'acuse perdido' }
  const denied = { success: false, isBalanceError: false, error: 'denegada' }
  const act = (action: string, fields = {}) => handlePlayerAction(room, client, { action, ...fields })

  beforeEach(() => {
    room = new MesaRoom()
    Object.defineProperty(room, 'metadata', {value: {tableName: 'Mesa de prueba'}})
    room.setState(new GameState())
    room.currentGameId = 'mano'
    room.piqueRoundNo = 2
    room.seatOrder = ['a', 'b']
    Object.assign(room.state, {
      phase: 'PIQUE', turnPlayerId: 'a', activeManoId: 'a', minPique: 100,
      currentMaxBet: 0, pot: 0, piquePot: 0,
    })
    player = Object.assign(new Player(), {
      id: 'a', supabaseUserId: 'ana', connected: true, chips: 1000, cards: '1-O,2-E',
    })
    room.state.players.set('a', player)
    client = { sessionId: 'a', send: vi.fn() } as unknown as Client
    room.clientMap.set('a', client)
    vi.spyOn(SupabaseService, 'recordBet').mockImplementation(bet.mockReset().mockResolvedValue(receipt))
    vi.spyOn(AlertService, 'recoveryManualReview').mockImplementation(alert.mockReset().mockResolvedValue(undefined))
    vi.spyOn(room, 'getRngState').mockReturnValue('estado')
    vi.spyOn(room, 'startTurnTimer').mockImplementation(() => {})
    vi.spyOn(room, 'recordCompletedRecoveryTurn').mockResolvedValue(undefined)
    vi.spyOn(room, 'persistRecoveryCheckpoint').mockResolvedValue(true)
    vi.spyOn(room, 'advanceTurnPhase2').mockImplementation(() => { room.state.turnPlayerId = 'b' })
    vi.spyOn(room, 'advanceTurnBetting').mockResolvedValue(undefined)
    vi.spyOn(room, 'advanceTurnPhaseDescarte').mockImplementation(() => {})
    vi.spyOn(room, 'attemptManoRotation').mockImplementation(() => {})
    vi.spyOn(room, 'transferMano').mockImplementation(() => {})
  })

  afterEach(() => {
    room.clock.clear()
    vi.restoreAllMocks()
  })

  function unchanged() {
    expect(player.chips).toBe(1000)
    expect(player.roundBet).toBe(0)
    expect(room.state.pot).toBe(0)
    expect(room.state.piquePot).toBe(0)
    expect(room.piqueContributions.size).toBe(0)
    expect(room.ledgerWritesInFlight).toBe(0)
    expect(room.openingBetInFlightUserId).toBe('')
  }

  it.each([null, undefined])('un descarte sin lista conserva las cartas (%s)', async droppedCards => {
    room.state.phase = 'DESCARTE'
    await act('discard', { droppedCards })
    expect(player.cards).toBe('1-O,2-E')
    expect(player.pendingDiscardCards).toEqual([])
    expect(room.advanceTurnPhaseDescarte).toHaveBeenCalledOnce()
  })

  it('un mensaje de otra fase no consume el descarte', async () => {
    room.state.phase = 'DESCARTE'
    await act('igualar')
    expect(room.advanceTurnPhaseDescarte).not.toHaveBeenCalled()
    expect(player.hasActed).toBe(false)
    expect(room.currentTimeline).toEqual([])
  })

  it('la cola no convierte el pique anterior en una apuesta lateral', async () => {
    const queued = act('voy', { amount: 100 })
    room.state.phase = 'GUERRA_LATERAL'
    await queued
    expect(bet).not.toHaveBeenCalled()
    expect(room.recordCompletedRecoveryTurn).not.toHaveBeenCalled()
    unchanged()
  })

  it.each([NaN, Infinity, 1.5, -1, 0, '100', {}, []])('rechaza un importe fuera del contrato (%j)', async amount => {
    await act('voy', { amount })
    expect(client.send).toHaveBeenCalledExactlyOnceWith('error', { message: 'El importe de la apuesta no es válido' })
    expect(bet).not.toHaveBeenCalled()
    unchanged()
  })

  it('Saldos no permite picar por segunda vez', () => {
    expect(canBetAll(room, player)).toBe(true)
    player.hasActed = true
    expect(canBetAll(room, player)).toBe(false)
  })

  it('la cola queda disponible tras fallar el transporte del primer error', async () => {
    vi.mocked(client.send).mockImplementationOnce(() => { throw Error('conexión cerrada') })
    const invalid = act('voy', { amount: -1 })
    const next = act('voy', { amount: 100 })
    await expect(invalid).rejects.toThrow('conexión cerrada')
    await next
    expect(bet).toHaveBeenCalledOnce()
    expect(player.chips).toBe(900)
    expect(room.state.piquePot).toBe(100)
    expect(room.ledgerWritesInFlight).toBe(0)
  })

  it.each(['PIQUE', 'APUESTA_4_CARTAS'])(
    'una salida con débito real pendiente conserva la evidencia en %s', async phase => {
      room.state.phase = phase
      const pending = Promise.withResolvers<typeof receipt>()
      bet.mockReturnValueOnce(pending.promise)
      const queued = act('voy', { amount: 100 })
      await Promise.resolve()
      expect(bet).toHaveBeenCalledTimes(1)
      expect(room.ledgerWritesInFlight).toBe(1)
      room.removePlayer('a')
      expect(room.state.players.get('a')).toBe(player)
      expect(room.financialReviewLocked).toBe(true)
      pending.resolve(receipt)
      await queued
      expect(room.ledgerWritesInFlight).toBe(0)
      expect(room.openingBetInFlightUserId).toBe('')
      expect(room.financialReviewLocked).toBe(true)
    },
  )

  it.each(['PIQUE', 'APUESTA_4_CARTAS'])(
    'una salida tras rechazar el importe no congela la mesa en %s', async phase => {
      room.state.phase = phase
      room.state.players.set('b', Object.assign(new Player(), {
        id: 'b', connected: true, supabaseUserId: 'bea', chips: 1000,
      }))
      vi.spyOn(room, 'updateLobbyMetadata').mockImplementation(() => {})
      vi.spyOn(SupabaseService, 'releaseTableSeats').mockResolvedValue(true)
      const rejected = act('voy', { amount: 0 })
      // El servidor ya respondió. La cola aún no ha ejecutado su finally.
      await Promise.resolve()
      expect(client.send).toHaveBeenCalledWith('error', { message: 'El importe de la apuesta no es válido' })
      room.removePlayer('a')
      await rejected
      expect(bet).not.toHaveBeenCalled()
      expect(room.financialReviewLocked).toBe(false)
      expect(alert).not.toHaveBeenCalled()
      expect(room.state.players.has('a')).toBe(false)
      expect(room.seatOrder).toEqual(['b'])
      unchanged()
    },
  )

  it('dos apuestas simultáneas y un acuse perdido comparten un único efecto contable', async () => {
    const pending = Promise.withResolvers<typeof unknownReceipt>()
    bet.mockReturnValueOnce(pending.promise)
    const first = act('voy', { amount: 100 })
    const duplicate = act('voy', { amount: 200 })
    await Promise.resolve()
    expect(room.openingBetInFlightUserId).toBe('ana')
    expect(room.ledgerWritesInFlight).toBe(1)
    expect(player.chips).toBe(1000)
    expect(room.state.piquePot).toBe(0)
    pending.resolve(unknownReceipt)
    await Promise.all([first, duplicate])
    expect(bet).toHaveBeenCalledTimes(2)
    expect(bet.mock.calls[0]).toEqual(['ana', 100, 'mano', undefined, expect.objectContaining({operationId:'pique:mano:2:bet'})])
    expect(bet.mock.calls[1]).toEqual(bet.mock.calls[0])
    expect(room.state.piquePot).toBe(100)
    expect(player.chips).toBe(900)
    expect(room.advanceTurnPhase2).toHaveBeenCalledOnce()
    expect(room.ledgerWritesInFlight).toBe(0)
  })

  it.each(['partida','ronda','fase','retirado','espera','ya actuó','asiento','otro titular','sin turno'])(
    'un débito confirmado no se aplica a un contexto distinto (%s)', async state => {
      bet.mockImplementationOnce(async () => {
        if (state === 'partida') room.currentGameId = 'siguiente'
        if (state === 'ronda') room.piqueRoundNo++
        if (state === 'fase') room.state.phase = 'DESCARTE'
        if (state === 'retirado') player.isFolded = true
        if (state === 'espera') player.isWaiting = true
        if (state === 'ya actuó') player.hasActed = true
        if (state === 'asiento') room.seatOrder = ['b']
        if (state === 'otro titular') player.supabaseUserId = 'otro'
        if (state === 'sin turno') room.state.turnPlayerId = ''
        return receipt
      })
      alert.mockRejectedValueOnce(Error('canal no disponible'))
      await act('voy', { amount: 100 })
      expect(alert).toHaveBeenCalledExactlyOnceWith('mano', room.roomId)
      expect(room.financialReviewLocked).toBe(state !== 'partida')
      expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
      unchanged()
    },
  )

  it('la cancelación iniciada en el reintento evita aplicar un acuse tardío', async () => {
    const cancel = vi.spyOn(room, 'hasPendingHandCancellation').mockReturnValueOnce(false).mockReturnValue(true)
    bet.mockResolvedValueOnce(unknownReceipt)
    await act('voy', { amount: 100 })
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(bet).toHaveBeenCalledTimes(2)
    expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
    unchanged()
  })

  it('si no queda transporte registrado, devuelve el rechazo al solicitante original', async () => {
    room.clientMap.clear()
    bet.mockResolvedValueOnce(denied)
    await act('voy', { amount: 100 })
    expect(room.startTurnTimer).toHaveBeenCalledOnce()
    expect(client.send).toHaveBeenCalledExactlyOnceWith('error', {message: expect.stringContaining('registrar')})
    unchanged()
  })

  it('al pasar la Mano, el siguiente asiento iguala el mínimo y no fija otro precio', async () => {
    room.state.activeManoId = 'b'
    player.chips = 50
    await act('voy', { amount: 50 })
    expect(room.state.currentMaxBet).toBe(100)
    expect(room.state.piquePot).toBe(50)
    expect(player.isAllIn).toBe(true)
  })

  it.each(['PIQUE','APUESTA_4_CARTAS','GUERRA'])('no mueve fichas sin identidad en %s', async phase => {
    room.state.phase = phase
    player.supabaseUserId = ''
    await act('voy', { amount: 100 })
    expect(bet).not.toHaveBeenCalled()
    expect(client.send).toHaveBeenCalledWith('error', {message: expect.stringContaining('cuenta')})
    unchanged()
  })

  it.each(['PIQUE','DESCARTE','GUERRA'])('ignora una acción vacía en %s', async phase => {
    room.state.phase = phase
    await handlePlayerAction(room, client, null)
    expect(room.currentTimeline).toEqual([])
    expect(bet).not.toHaveBeenCalled()
    unchanged()
  })

  it('una segunda botada sin cartas no revela ni inventa naipes', async () => {
    player.cards = ''
    room.piqueFoldCount.set('a', 1)
    const before = [...room.deck]
    await act('paso')
    expect(player.isFolded).toBe(true)
    expect(player.revealedCards).toBe('')
    expect(room.deck).toEqual(before)
    expect(room.advanceTurnPhase2).toHaveBeenCalledOnce()
  })

  it('no avanza el turno si la botada causa un bloqueo', async () => {
    vi.mocked(room.attemptManoRotation).mockImplementation(() => { room.recoveryLocked = true })
    await act('paso')
    expect(player.isFolded).toBe(true)
    expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
    expect(room.currentTimeline).toEqual([])
  })

  it('no reinicia el reloj en recuperación durante el rechazo de pique', async () => {
    bet.mockImplementationOnce(async () => {
      room.recoveryLocked = true
      return denied
    })
    await act('voy', { amount: 100 })
    expect(room.startTurnTimer).not.toHaveBeenCalled()
    expect(client.send).not.toHaveBeenCalled()
    unchanged()
  })

  it('una excepción de pique conserva la referencia al reintentar', async () => {
    bet.mockRejectedValueOnce(Error('transporte interrumpido'))
    await act('voy', { amount: 100 })
    expect(bet).toHaveBeenCalledTimes(2)
    expect(bet.mock.calls[0]).toEqual(bet.mock.calls[1])
    expect(player.chips).toBe(900)
    expect(room.state.piquePot).toBe(100)
    expect(room.advanceTurnPhase2).toHaveBeenCalledOnce()
  })

  it('la renuncia en cuatro cartas impide un resto posterior', async () => {
    room.state.phase = 'APUESTA_4_CARTAS'
    player.declinedApuesta4Bet = true
    await act('resto')
    expect(bet).not.toHaveBeenCalled()
    expect(room.currentTimeline).toEqual([])
    unchanged()
  })

  it.each(['a','b'])('sin fichas para igualar, solo rota la Mano si se retira su titular (%s)', async mano => {
    room.state.phase = 'GUERRA'
    room.state.activeManoId = mano
    room.state.currentMaxBet = 200
    player.chips = 0
    await act('igualar')
    expect(player.hasActed).toBe(true)
    expect(player.isFolded).toBe(true)
    expect(room.transferMano).toHaveBeenCalledTimes(mano === 'a' ? 1 : 0)
    expect(room.advanceTurnBetting).toHaveBeenCalledOnce()
    expect(bet).not.toHaveBeenCalled()
  })

  it.each(['cancelación','revisión','recuperación','partida'])('no aplica el resto si cambia el contexto (%s)', async state => {
    room.state.phase = 'GUERRA'
    bet.mockImplementationOnce(async () => {
      if (state === 'cancelación') vi.spyOn(room, 'hasPendingHandCancellation').mockReturnValue(true)
      if (state === 'revisión') room.financialReviewLocked = true
      if (state === 'recuperación') room.recoveryLocked = true
      if (state === 'partida') room.currentGameId = 'otra'
      return receipt
    })
    await act('resto')
    expect(bet).toHaveBeenCalledOnce()
    expect(room.advanceTurnBetting).not.toHaveBeenCalled()
    expect(player.isAllIn).toBe(false)
    unchanged()
  })

  it.each(['excepción','sin actor','rechazo','fondos','cambio de turno'])(
    'concilia el resto antes de avanzar (%s)', async state => {
      room.state.phase = 'GUERRA'
      alert.mockRejectedValueOnce(Error('canal no disponible'))
      bet.mockImplementationOnce(async () => {
        if (state === 'excepción') throw Error('sin acuse')
        if (state === 'sin actor') room.state.players.delete('a')
        if (state === 'cambio de turno') room.state.turnPlayerId = 'b'
        return { ...denied, isBalanceError: state === 'fondos' }
      })
      await act('resto')
      unchanged()
      if (state === 'rechazo') {
        expect(room.currentTimeline).toEqual([])
        expect(room.startTurnTimer).toHaveBeenCalledOnce()
        expect(client.send).toHaveBeenCalledExactlyOnceWith('error', {message: expect.stringContaining('registrar')})
      } else if (state === 'fondos') {
        expect(player.isFolded).toBe(true)
        expect(room.advanceTurnBetting).toHaveBeenCalledOnce()
      } else if (state === 'excepción') {
        expect(room.financialReviewLocked).toBe(true)
        expect(alert).toHaveBeenCalledExactlyOnceWith('mano', room.roomId)
      } else {
        expect(client.send).not.toHaveBeenCalled()
        expect(room.startTurnTimer).not.toHaveBeenCalled()
        expect(room.advanceTurnBetting).not.toHaveBeenCalled()
      }
    },
  )

  it('el resto lateral no afecta al pozo principal', async () => {
    room.state.phase = 'GUERRA_LATERAL'
    room.state.lateralDecision = 'decision'
    vi.spyOn(room, 'isDeclarationLateralContender').mockReturnValue(true)
    vi.spyOn(room, 'resolveDeclarationLateralPlayer').mockReturnValue(player)
    const mark = vi.spyOn(room, 'markDisconnectedAsImplicitAllIn').mockImplementation(() => {})
    await act('resto', {lateralDecision: 'decision'})
    expect(room.state.pot).toBe(1000)
    expect(player.chips).toBe(0)
    expect(mark).not.toHaveBeenCalled()
    expect(room.advanceTurnBetting).toHaveBeenCalledOnce()
  })


  it('un rechazo con saldo insuficiente no retira a quien ya cedió el turno', async () => {
    room.state.phase = 'GUERRA'
    bet.mockImplementationOnce(async () => {
      room.state.turnPlayerId = 'b'
      return { ...denied, isBalanceError: true }
    })
    room.state.currentMaxBet = 100
    await act('igualar')
    expect(bet).toHaveBeenCalledOnce()
    expect(player.isFolded).toBe(false)
    expect(room.advanceTurnBetting).not.toHaveBeenCalled()
    unchanged()
  })

  it('al fallar la apuesta conserva el evento posterior en la cronología', async () => {
    room.state.phase = 'GUERRA'
    const other = {event:'desconexión', player:'b'}
    bet.mockImplementationOnce(async () => {
      room.recordEvent(other)
      return denied
    })
    await act('voy', {amount:100})
    expect(room.currentTimeline).toEqual([other])
    room.recordEvent({event: 'reconexión', player: 'b'})
    expect(room.snapshotBuilder.build().map(({seq,eventIdx}) => [seq,eventIdx])).toEqual([[0,0],[1,1]])
    expect(room.startTurnTimer).toHaveBeenCalledOnce()
    unchanged()
  })


  it('conserva la cronología restaurada durante el rechazo', async () => {
    room.state.phase = 'GUERRA'
    const restored = {event:'restauración'}
    bet.mockImplementationOnce(async () => {
      room.currentTimeline = [restored]
      room.snapshotBuilder.reset()
      return denied
    })
    await act('voy', {amount:100})
    expect(room.currentTimeline).toEqual([restored])
    expect(room.snapshotBuilder.build()).toEqual([])
    unchanged()
  })

  it('elimina la acción denegada incluso si se reiniciaron los fotogramas', async () => {
    room.state.phase = 'GUERRA'
    bet.mockImplementationOnce(async () => {
      room.snapshotBuilder.reset()
      return denied
    })
    await act('voy', {amount:100})
    expect(room.currentTimeline).toEqual([])
    expect(room.snapshotBuilder.nextSeq).toBe(0)
    unchanged()
  })


  it('al descartar una carta solo vuelve esa carta al mazo', async () => {
    room.state.phase = 'DESCARTE'
    const before = [...room.deck]
    await act('discard', {droppedCards:['1-O']})
    expect(player.cards).toBe('2-E')
    expect(player.pendingDiscardCards).toEqual(['1-O'])
    expect(room.deck).toEqual([...before,'1-O'])
    expect(room.advanceTurnPhaseDescarte).toHaveBeenCalledOnce()
  })

  it('pasar en el descarte libera el turno sin cambiar la mano', async () => {
    room.state.phase = 'DESCARTE'
    await act('paso')
    expect(player.cards).toBe('1-O,2-E')
    expect(player.isFolded).toBe(true)
    expect(room.advanceTurnPhaseDescarte).toHaveBeenCalledOnce()
  })


  it.each(['misma sesión', 'nueva sesión', 'otro turno'])('el último checkpoint excluye una apuesta denegada (%s)', async context => {
    room.state.phase = 'GUERRA'
    room.recoveryRosterUserIds = ['ana']
    Object.assign(room, {recoveryGameSessionReady:true})
    vi.mocked(room.persistRecoveryCheckpoint).mockRestore()
    const checkpoint = vi.spyOn(room, 'persistRecoveryCheckpoint')
    const saved = vi.spyOn(SupabaseService, 'saveRecoveryCheckpoint').mockResolvedValue({success:true})
    bet.mockImplementationOnce(async () => {
      if (context === 'nueva sesión') {
        room.state.players.delete('a')
        room.state.players.set('nueva', Object.assign(new Player(), {id:'nueva', chips:1000, supabaseUserId:'ana'}))
        room.state.turnPlayerId = 'nueva'
      }
      if (context === 'otro turno') room.state.turnPlayerId = 'b'
      return denied
    })
    await act('voy', {amount:100})
    await checkpoint.mock.results.at(-1)?.value
    expect(saved.mock.calls.at(-1)?.[0].privateState).toMatchObject({runtime:{currentTimeline:[]}})
    expect(room.currentTimeline).toEqual([])
    expect(room.snapshotBuilder.build()).toEqual([])
    expect(room.advanceTurnBetting).not.toHaveBeenCalled()
    unchanged()
  })

  it('al reiniciar la captura durante un débito ajusta también un fotograma posterior', async () => {
    room.state.phase = 'GUERRA'
    const other = {event:'desconexión', player:'b'}
    bet.mockImplementationOnce(async () => {
      room.snapshotBuilder.reset()
      room.recordEvent(other)
      return denied
    })
    await act('voy', {amount:100})
    expect(room.currentTimeline).toEqual([other])
    expect(room.snapshotBuilder.build()).toMatchObject([{eventIdx:0,seq:0}])
    expect(room.snapshotBuilder.nextSeq).toBe(1)
  })

  it.each(['PIQUE','GUERRA'])('no reintenta ni ejecuta una apuesta tras desechar la sala en %s', async phase => {
    room.state.phase = phase
    bet.mockImplementationOnce(async () => {
      Object.assign(room, {roomDisposed:true})
      if (phase === 'PIQUE') throw Error('conexión cerrada')
      return receipt
    })
    await act('voy', {amount:100})
    expect(bet).toHaveBeenCalledOnce()
    expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
    expect(room.advanceTurnBetting).not.toHaveBeenCalled()
    expect(room.recordCompletedRecoveryTurn).not.toHaveBeenCalled()
    unchanged()
  })


  it('un resto recibido antes de declarar juego no entra en la siguiente guerra', async () => {
    room.state.phase = 'DECLARAR_JUEGO'
    room.state.turnPlayerId = 'b'
    player.declaredJuego = true
    const queued = act('resto')
    room.state.phase = 'GUERRA_JUEGO'
    room.state.turnPlayerId = 'a'
    await queued
    expect(bet).not.toHaveBeenCalled()
    expect(room.currentTimeline).toEqual([])
    unchanged()
  })

  it('no inicia una apuesta en cola tras desechar la sala', async () => {
    const queued = act('voy', {amount:100})
    Object.assign(room, {roomDisposed:true})
    await queued
    expect(bet).not.toHaveBeenCalled()
    unchanged()
  })


  it.each(['ronda', 'reapertura'])('el pique en cola no se cobra al cambiar de %s', async change => {
    const queued = act('voy', {amount:100})
    if (change === 'ronda') room.piqueRoundNo++
    else room.piqueReopenActive = !room.piqueReopenActive
    await queued
    expect(bet).not.toHaveBeenCalled()
    expect(room.currentTimeline).toEqual([])
    unchanged()
  })

  it('un acuse posterior al cierre durante el reintento no reactiva el turno', async () => {
    bet.mockResolvedValueOnce(unknownReceipt).mockImplementationOnce(async () => {
      Object.assign(room, {roomDisposed:true})
      return receipt
    })
    await act('voy', {amount:100})
    expect(bet).toHaveBeenCalledTimes(2)
    expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
    expect(room.recordCompletedRecoveryTurn).not.toHaveBeenCalled()
    unchanged()
  })

  it('conserva los índices anteriores y posteriores al rechazo de una apuesta intermedia', async () => {
    room.state.phase = 'GUERRA'
    const before = {event:'anterior'}
    const after = {event:'posterior'}
    room.recordEvent(before)
    bet.mockImplementationOnce(async () => {
      room.recordEvent(after)
      return denied
    })
    await act('voy', {amount:100})
    expect(room.currentTimeline).toEqual([before, after])
    expect(room.snapshotBuilder.build()).toMatchObject([{seq:0,eventIdx:0},{seq:1,eventIdx:1}])
    expect(room.snapshotBuilder.nextSeq).toBe(2)
    unchanged()
  })


  it('publica el aporte al recibir el acuse antes de procesar una baja en la siguiente microtarea', async () => {
    const confirmed = Promise.withResolvers<typeof receipt>()
    const started = Promise.withResolvers<void>()
    bet.mockImplementationOnce(() => {
      void confirmed.promise.then(() => queueMicrotask(() => { room.financialReviewLocked = true }))
      started.resolve()
      return confirmed.promise
    })
    const queued = act('voy', {amount:100})
    await started.promise
    confirmed.resolve(receipt)
    await queued
    expect(room.financialReviewLocked).toBe(true)
    expect(player.chips).toBe(900)
    expect(room.state.piquePot).toBe(100)
    expect(room.piqueContributions.get('a')).toBe(100)
    expect(room.advanceTurnPhase2).not.toHaveBeenCalled()
    expect(bet).toHaveBeenCalledOnce()
  })

  it('si ambas peticiones de pique fallan conserva las fichas y bloquea la mano', async () => {
    bet.mockRejectedValue(Error('sin acuse'))
    await act('voy', {amount:100})
    expect(bet).toHaveBeenCalledTimes(2)
    expect(bet.mock.calls[0]).toEqual(bet.mock.calls[1])
    expect(alert).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(true)
    unchanged()
  })


  it.each([['a','b','c'],['b','c','a']])('la repetición ordena los asientos sin turno al final (%s %s %s)', (...ids) => {
    const order: Record<string, number> = {a:0, b:2, c:1}
    room.state.players.clear()
    for (const id of ids) {
      const seat = Object.assign(new Player(), {id, turnOrder:order[id], cards:id === 'a' ? '' : '1-O'})
      if (id === 'a') Object.defineProperty(seat, 'cards', {value:undefined})
      room.state.players.set(id, seat)
    }
    room.recordEvent({event:'fin'})
    const frame = room.snapshotBuilder.build()[0]
    expect(frame.players.map(p => p.id)).toEqual(['c','b','a'])
    expect(frame.players[2].cardCount).toBe(0)
    expect(frame.players[2].privateCards).toBeUndefined()
    expect(frame.players[0].privateCards).toEqual(['1-O'])
  })

  it('comprueba el turno al recibir el mensaje y al procesarlo en la cola', async () => {
    room.state.turnPlayerId = 'b'
    const before = act('voy', {amount:100})
    room.state.turnPlayerId = 'a'
    await before
    const after = act('voy', {amount:100})
    room.state.turnPlayerId = 'b'
    await after
    expect(bet).not.toHaveBeenCalled()
    expect(room.currentTimeline).toEqual([])
    unchanged()
  })

})
