import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from 'colyseus'
import { ClientState, Deferred, Room, SchemaSerializer } from 'colyseus'
import * as actions from '../commands/PlayerActionCommand'
import { handlePasoJuegoResponse } from '../commands/ShowdownCommand'
import { registerDeal } from '../core/DealParticipants'
import { MesaRoom } from '../MesaRoom'
import { GameState, Player } from '../../schemas/GameState'
import { LiveKitModerationService } from '../../services/LiveKitModerationService'

const db = vi.hoisted(() => ({
  validateSupervisionToken:vi.fn(),checkTableAccess:vi.fn(),upsertTableSeats:vi.fn(),renewTableSeats:vi.fn(),getExternalWalletMovements:vi.fn(),
  trackingRoom:vi.fn(), saveReplay:vi.fn(), updatePlayerStats:vi.fn(),
  finishRoomCommand:vi.fn(), finishGameSession:vi.fn(), validateRecoveryIdentity:vi.fn(),
  settlePiqueRestart:vi.fn(), awardPot:vi.fn(), refundPlayer:vi.fn(), recordBet:vi.fn(), releaseTableSeats:vi.fn(),
  validateGameRecoveryClaim:vi.fn(), renewVerifiedGame:vi.fn(), resumeVerifiedGame:vi.fn(),
  renewResumedGameLease:vi.fn(), saveRecoveryCheckpoint:vi.fn(), recordRecoveryNextTurn:vi.fn(), verifyRecoveryFinancials:vi.fn(),
  cancelActiveHand:vi.fn(), createGameSession:vi.fn(),
}))
const alert = vi.hoisted(() => ({
  recoveryManualReview:vi.fn(), emitAsync:vi.fn(), refundFailed:vi.fn(), settlementFailed:vi.fn(),
}))
const redis = vi.hoisted(() => ({get:vi.fn(),setex:vi.fn(),call:vi.fn(),del:vi.fn()}))
vi.mock('../../services/SupabaseService',()=>({SupabaseService:db}))
vi.mock('../../services/AlertService',()=>({AlertService:alert}))
vi.mock('../../services/redis',()=>({redis,createRedisSubscriber:()=>({
  subscribe:vi.fn().mockResolvedValue(undefined), on:vi.fn(), unsubscribe:vi.fn().mockResolvedValue(undefined),disconnect:vi.fn(),
})}))
vi.mock('../../services/LiveKitModerationService',()=>({
  LiveKitModerationService:{removeParticipant:vi.fn().mockResolvedValue(true),unmuteParticipant:vi.fn().mockResolvedValue(true)},
}))

type Handler = (client:Client, message?:unknown)=>unknown
type Entry = {player:Player,payout:number,rake:number,operationId:string}
type PaymentOperations = {
  runClosingAwards(plan:Entry[], publish:()=>void, context?:boolean):Promise<void>
  confirmInterimAwards(plan:Entry[], recipient:(entry:Entry)=>Player|undefined):Promise<boolean>
  confirmPotAward(player:Player,payout:number,rake:number,id:string,apply:()=>void):Promise<boolean>
  ledgerWritesInFlight:number
}
function deferred<T>() {
  let resolve!: (value:T)=>void
  const promise = new Promise<T>(fulfill=>{resolve=fulfill})
  return {promise,resolve}
}

function client(sessionId:string) {
  return {sessionId,send:vi.fn(),leave:vi.fn()} as unknown as Client
}

let room:MesaRoom
let payments:PaymentOperations
let actors:Player[]
let admin:Client
const handlers = new Map<string,Handler>()
function send(type:string, user:Client, body?:unknown) {
  const receive=handlers.get(type)
  if (!receive) throw Error('Falta manejador de '+type)
  return receive(user,body)
}

beforeEach(async () => {
  vi.clearAllMocks()
  for (const fn of [...Object.values(db),...Object.values(redis),...Object.values(alert)]) fn.mockReset()
  handlers.clear()
  alert.recoveryManualReview.mockResolvedValue(undefined)
  alert.emitAsync.mockResolvedValue(undefined)
  db.finishRoomCommand.mockResolvedValue(true)
  db.releaseTableSeats.mockResolvedValue(true)
  room = new MesaRoom()
  room.roomId = 'mesa'
  payments = room as unknown as PaymentOperations
  vi.spyOn(room,'setMetadata').mockResolvedValue(undefined)
  vi.spyOn(room,'metadata','get').mockReturnValue({
    tableName:'',minPlayers:2,maxPlayers:7,activePlayers:3,totalReservedSeats:3,
    minEntry:100,minPique:10,disabledChips:[25],isCustom:false,
  })
  vi.spyOn(room,'onMessage').mockImplementation((type,handler)=>{
    if (typeof handler !== 'function') throw Error('Falta el manejador de '+String(type))
    handlers.set(String(type),handler as Handler)
    return () => handlers.delete(String(type))
  })
  await room.onCreate({tableName:'Primera', minEntry:100, minPique:10, disabledChips:[25]})
  room.currentGameId='partida'
  actors = ['a','b','c'].map(id=>{
    const player = Object.assign(new Player(),{id,nickname:'Jugador '+id,supabaseUserId:'usuario-'+id,
      chips:1200,connected:true,isReady:true})
    room.state.players.set(id,player)
    room.clientMap.set(id,client(id))
    room.seatOrder.push(id)
    return player
  })
  admin=client('observador')
  room.spectators.set(admin.sessionId,admin)
  room.spectatorAdminIds.set(admin.sessionId,'moderador')
})

afterEach(()=>{
  room.clock.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('Guerra limpia las apuestas y abre cánticos solo al finalizar el turno de la Mano', async () => {
  const betting=vi.spyOn(room,'advanceTurnBetting').mockResolvedValue(undefined)
  const chants=vi.spyOn(room,'startPhase4Canticos').mockImplementation(()=>{})
  room.state.activeManoId='b'
  room.state.currentMaxBet=500
  room.state.highestBetPlayerId='c'
  for(const actor of actors) Object.assign(actor,{roundBet:500,hasActed:true})
  room.startPhase5Guerra()
  expect(room.state).toMatchObject({phase:'GUERRA',highestBetPlayerId:'',currentMaxBet:0})
  for(const actor of actors) expect(actor).toMatchObject({roundBet:0,hasActed:false})
  expect(betting).toHaveBeenCalledExactlyOnceWith('b',expect.any(Function))
  expect(chants).not.toHaveBeenCalled()
  await betting.mock.calls[0][1]!()
  expect(chants).toHaveBeenCalledTimes(1)
})

it('un transporte desconocido no recibe cartas ni se registra por pedir resincronización', () => {
  const stranger=client('fuera')
  send('request-resync',stranger)
  expect(room.clientMap.has('fuera')).toBe(false)
  expect(stranger.send).not.toHaveBeenCalled()
})

describe('Titular de la conexión privada', () => {
  it('si el asiento desaparece en la cola no cobra ni cambia el turno', async () => {
    const current = room.clientMap.get('a')!
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'a'
    const action = send('action', current, {action:'voy', amount:100})
    room.state.players.delete('a')
    await action
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(room.currentTimeline).toHaveLength(0)
    expect(room.state.turnPlayerId).toBe('a')
    expect(actors[0].chips).toBe(1200)
  })

  it('el comando interno de paso no registra una respuesta si ya no existe el jugador', () => {
    const current = room.clientMap.get('a')!
    room.state.phase = 'APUESTA_4_CARTAS'
    room.pendingPasoJuegoPhase = 'APUESTA_4_CARTAS'
    room.pendingPasoJuegoPlayerId = 'a'
    room.state.players.delete('a')
    handlePasoJuegoResponse(room, current, {llevaJuego:false})
    expect(room.currentTimeline).toHaveLength(0)
    expect(room.pendingPasoJuegoPlayerId).toBe('a')
    expect(room.state.phase).toBe('APUESTA_4_CARTAS')
  })

  it('conserva al titular si falla el primer envío tras confirmar su regreso', async () => {
    const old = room.clientMap.get('a')!
    const next = client('a')
    const reservation = new Deferred<Client>()
    vi.spyOn(room, 'allowReconnection').mockReturnValueOnce(reservation)
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'b'
    actors[0].cards = '1-O,2-O'
    vi.mocked(next.send).mockImplementationOnce(() => { throw Error('envío interrumpido') })
    const leaving = room.onLeave(old, 1006)
    reservation.resolve(next)
    await leaving
    expect(next.send).toHaveBeenCalledTimes(1)
    expect(room.state.players.get('a')).toBe(actors[0])
    expect(actors[0].connected).toBe(true)
    expect(room.clientMap.get('a')).toBe(next)
    send('request-resync', next)
    expect(next.send).toHaveBeenNthCalledWith(2, 'private-cards', ['1-O','2-O'])
    expect(room.state.turnPlayerId).toBe('b')
    expect(old.send).not.toHaveBeenCalled()
  })

  it('descarta búsquedas y transferencias del transporte anterior y responde a la conexión vigente', async () => {
    const stale = client('a')
    const current = room.clientMap.get('a')!
    room.state.phase = 'LOBBY'
    for (const type of ['lookup-player', 'transfer']) {
      await send(type, stale, {})
      expect(stale.send).not.toHaveBeenCalled()
      await send(type, current, {})
      expect(current.send).toHaveBeenCalled()
      vi.mocked(current.send).mockClear()
    }
    expect(room.transfersInFlight).toBe(0)
    expect(actors[0].chips).toBe(1200)
  })

  it('reenvía la opción privada de paso si la primera petición llegó antes de validar', async () => {
    const prior = room.clientMap.get('a')!
    const restored = client('a')
    const reservation = new Deferred<Client>()
    vi.spyOn(room, 'allowReconnection').mockReturnValueOnce(reservation)
    vi.spyOn(room, 'startTurnTimer').mockImplementation(() => {})
    room.state.phase = 'APUESTA_4_CARTAS'
    room.state.turnPlayerId = room.pendingPasoJuegoPlayerId = 'a'
    actors[0].cards = '1-O,2-O,3-O,4-O'
    const leaving = room.onLeave(prior, 1006)
    send('request-resync', restored)
    expect(restored.send).not.toHaveBeenCalled()
    reservation.resolve(restored)
    await leaving
    const option = {hasJuego:true, handType:expect.any(String)}
    expect(restored.send).toHaveBeenCalledWith('paso-juego-choice', option)
    expect(prior.send).not.toHaveBeenCalled()
    vi.mocked(restored.send).mockClear()
    send('request-resync', restored)
    expect(restored.send).toHaveBeenCalledWith('paso-juego-choice', option)
    expect(admin.send).not.toHaveBeenCalled()
    expect(room.startTurnTimer).toHaveBeenCalledTimes(1)
  })

  it('al regresar en espera no recibe cartas anteriores ni decisiones privadas', async () => {
    const old = room.clientMap.get('a')!
    const next = client('a')
    const reservation = new Deferred<Client>()
    vi.spyOn(room, 'allowReconnection').mockReturnValueOnce(reservation)
    Object.assign(actors[0], {isWaiting:true, cards:'1-O,2-O,3-O,4-O'})
    room.state.phase = 'GUERRA'
    room.state.turnPlayerId = 'b'
    const leaving = room.onLeave(old, 1006)
    reservation.resolve(next)
    await leaving
    expect(next.send).toHaveBeenCalledExactlyOnceWith('room-config', expect.any(Object))
  })

  it('acota las peticiones de cartas sin agotar el cupo de otro titular ni el del regreso', () => {
    vi.useFakeTimers()
    const first = room.clientMap.get('a')!
    const other = room.clientMap.get('b')!
    room.state.phase = 'PIQUE'
    actors[0].cards = '1-O,2-O'
    actors[1].cards = '1-C,2-C'
    for (let i=0; i<50; i++) send('request-resync', first)
    const deals = () => vi.mocked(first.send).mock.calls.filter(([name]) => name === 'private-cards')
    expect(deals()).toHaveLength(10)
    send('request-resync', other)
    expect(other.send).toHaveBeenCalledWith('private-cards', ['1-C','2-C'])
    vi.advanceTimersByTime(5000)
    send('request-resync', first)
    expect(deals()).toHaveLength(11)
    const next = client('a')
    room.clientMap.set('a', next)
    send('request-resync', next)
    expect(next.send).toHaveBeenCalledWith('private-cards', ['1-O','2-O'])
    expect(admin.send).not.toHaveBeenCalled()
  })

  it('ignora el transporte anterior incluso si Colyseus conserva el identificador del asiento', async () => {
    const old = room.clientMap.get('a')!
    const current = client('a')
    const player = actors[0]
    player.cards = '2-O,3-O'
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = player.id
    room.clientMap.set(player.id, current)
    send('request-resync', old)
    expect(old.send).not.toHaveBeenCalled()
    expect(room.clientMap.get('a')).toBe(current)
    const allow = vi.spyOn(room, 'allowReconnection')
    await room.onLeave(old, 4000)
    expect(allow).not.toHaveBeenCalled()
    expect(player.connected).toBe(true)
    expect(room.state.players.get('a')).toBe(player)
    send('request-resync', current)
    expect(current.send).toHaveBeenCalledWith('private-cards', ['2-O', '3-O'])
    expect(room.state.turnPlayerId).toBe('a')
    expect(admin.send).not.toHaveBeenCalled()
  })

  it('durante los 60 s de gracia solo devuelve las cartas al confirmar el regreso', async () => {
    const old = room.clientMap.get('a')!
    const next = client('a')
    const reservation = new Deferred<Client>()
    const reconnect = vi.spyOn(room, 'allowReconnection').mockReturnValueOnce(reservation)
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'b'
    actors[0].cards = '1-O,2-O'
    const leaving = room.onLeave(old, 1006)
    expect(reconnect).toHaveBeenCalledWith(old, 60)
    send('request-resync', next)
    send('request-resync', old)
    room.sendPrivateCards('a')
    expect(old.send).not.toHaveBeenCalled()
    expect(next.send).not.toHaveBeenCalled()
    expect(room.clientMap.has('a')).toBe(false)
    reservation.resolve(next)
    await leaving
    expect(room.clientMap.get('a')).toBe(next)
    expect(next.send).toHaveBeenCalledWith('private-cards', ['1-O', '2-O'])
    expect(next.send).toHaveBeenCalledWith('room-config', expect.any(Object))
    expect(room.state.turnPlayerId).toBe('b')
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it('un asiento en espera solo recibe la configuración aunque queden cartas de la mano anterior', () => {
    const waiting = room.clientMap.get('a')!
    Object.assign(actors[0], {isWaiting:true, cards:'1-O,2-O,3-O,4-O'})
    room.state.phase = 'DECLARAR_JUEGO'
    room.pendingPasoJuegoPlayerId = 'a'
    send('request-resync', waiting)
    expect(waiting.send).toHaveBeenCalledExactlyOnceWith('room-config', expect.any(Object))
  })

  it('los mensajes tardíos no cambian la preparación ni expulsan al titular que volvió', () => {
    const current = room.clientMap.get('a')!
    const stale = client('a')
    room.state.phase = 'LOBBY'
    const remove = vi.spyOn(room,'removePlayer').mockImplementation(() => {})
    const countdown = vi.spyOn(room,'checkStartCountdown').mockImplementation(() => {})
    send('toggleReady', stale, {isReady:false})
    send('abandon', stale)
    expect(actors[0].isReady).toBe(true)
    expect(remove).not.toHaveBeenCalled()
    expect(countdown).not.toHaveBeenCalled()
    send('toggleReady', current, {isReady:false})
    expect(actors[0].isReady).toBe(false)
    expect(countdown).toHaveBeenCalledTimes(1)
  })

  it('descarta la decisión en cola si el transporte cambió antes de iniciar el cobro', async () => {
    const old = room.clientMap.get('a')!
    const queue = deferred<void>()
    room.actionQueue = queue.promise
    Object.assign(room.state, {phase:'PIQUE', turnPlayerId:'a', activeManoId:'a', minPique:100})
    db.recordBet.mockResolvedValue({success:false})
    const pending = send('action', old, {action:'voy', amount:100})
    room.clientMap.set('a',client('a'))
    queue.resolve()
    await pending
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(room.state.turnPlayerId).toBe('a')
    expect(actors[0].chips).toBe(1200)
    expect(room.currentTimeline).toEqual([])
  })
})

describe('Reparto ante cortes del transporte privado',()=>{
  it('un envío fallido no entrega al primer jugador las cartas del segundo',async()=>{
    const next=vi.fn()
    vi.spyOn(room.clock,'setTimeout').mockImplementation(callback=>{
      next.mockImplementation(() => callback())
      return {clear:vi.fn()} as unknown as ReturnType<typeof room.clock.setTimeout>
    })
    const tick=vi.fn()
    vi.spyOn(room.clock,'setInterval').mockImplementation(callback=>{
      tick.mockImplementation(() => callback())
      return {clear:vi.fn()} as unknown as ReturnType<typeof room.clock.setInterval>
    })
    vi.spyOn(room,'createDeck').mockImplementation(()=>{room.deck=['6-E','5-E','4-C','3-C','2-O','1-O']})
    vi.spyOn(room,'shuffleDeck').mockImplementation(()=>{})
    room.state.dealerId='a'
    await room.startPhase2Pique()
    await next()
    const failed=vi.mocked(room.clientMap.get('a')!.send)
    failed.mockImplementationOnce(()=>{throw new Error('socket cerrado')})
    expect(()=>tick()).not.toThrow()
    tick()
    tick()
    expect(actors.map(player=>player.cards)).toEqual(['1-O,2-O','3-C,4-C','5-E,6-E'])
    expect(actors.map(player=>player.cardCount)).toEqual([2,2,2])
    expect(room.deck).toEqual([])
    const replacement=client('a')
    room.clientMap.set('a',replacement)
    room.sendPrivateCards('a')
    expect(replacement.send).toHaveBeenCalledExactlyOnceWith('private-cards',['1-O','2-O'])
    expect(admin.send).not.toHaveBeenCalled()
  })

  it.each(['observador','sesión ajena'] as const)('no envía cartas a un transporte incorrecto (%s)',caso=>{
    const wrong=caso==='observador'?client('a'):room.clientMap.get('b')!
    if(caso==='observador') room.spectators.set('a',wrong)
    room.clientMap.set('a',wrong)
    room.setPlayerCards('a','1-O,2-O')
    expect(wrong.send).not.toHaveBeenCalled()
    expect(actors[0].cards).toBe('1-O,2-O')
  })
})

it('el parche anterior al alta no publica una mesa vacía ni altera la supervisión', () => {
  const opening = new MesaRoom()
  const observer = client('esperando')
  opening.spectators.set(observer.sessionId, observer)
  expect(() => opening.broadcastPatch()).not.toThrow()
  expect(opening.broadcastPatch()).toBe(false)
  expect(observer.send).not.toHaveBeenCalled()
  expect(opening.state).toBeUndefined()
})

describe('Supervisión de la mesa',()=>{
  it('solo la conexión registrada recibe un resumen sin manos, importes ni identidades privadas',async ()=>{
    room.state.phase='PIQUE'
    room.state.pot=875
    room.setPlayerCards('a','1-O,7-E')
    actors[2].connected=false
    const previous=client(admin.sessionId)
    send('admin:request-overview',previous)
    expect(previous.send).not.toHaveBeenCalled()
    send('admin:request-overview',admin)
    const players=actors.map(({id,nickname,connected})=>({id,nickname,connected}))
    expect(admin.send).toHaveBeenCalledWith('admin:overview',{phase:'EN JUEGO',players})
    room.onBeforePatch()
    room.onBeforePatch()
    expect(admin.send).toHaveBeenCalledTimes(2)
    await room.adminControl(room.adminHandId,'pause')
    expect(admin.send).toHaveBeenLastCalledWith('admin:overview',{phase:'PAUSA',players})
    room.recoveryLocked=true
    send('admin:request-overview',admin)
    expect(admin.send).toHaveBeenCalledTimes(3)
    expect(room.adminOverview()).toBeNull()
  })

  it('el panel solo ve estado operativo, incluidos reconexión y bloqueo',()=>{
    actors[1].connected=false
    expect(room.adminOverview()).toEqual({
      id:'mesa',gameId:'lobby_partida',name:'Mesa',status:'waiting',
      min_bet_cents:expect.any(Number),max_players:room.state.maxPlayers,
      players:actors.map((p,i)=>({id:p.id,display_name:p.nickname,seat_number:i+1,
        status:p.connected?'Conectado':'Reconectando'})),
    })
    room.state.phase='GUERRA'
    expect(room.adminOverview()?.status).toBe('playing')
    room.state.adminPaused=true
    expect(room.adminOverview()?.status).toBe('paused')
    room.financialReviewLocked=true
    expect(room.adminOverview()?.status).toBe('review')
    Object.assign(room,{roomDisposed:true})
    expect(room.adminOverview()).toBeNull()
  })

  it('el canal de voz distingue al jugador conectado, espectador y jugador retirado',()=>{
    const voice=room.authorizeVoiceParticipant('usuario-a')
    expect(voice).toEqual({authorized:true,role:'player',identity:expect.stringMatching(/^seat-/)})
    expect(room.authorizeVoiceParticipant('usuario-a')).toEqual(voice)
    actors[0].connected=false
    expect(room.authorizeVoiceParticipant('usuario-a')).toEqual({authorized:false})
    expect(room.authorizeVoiceParticipant('moderador')).toEqual({authorized:true,role:'admin_spectator'})
  })

  it('no entrega broadcasts binarios ni mensajes de juego a un observador en validación',async ()=>{
    const player=room.clientMap.get('a')!
    room.clients.push(admin,player)
    room.recoveryLocked=true
    await expect(room.onJoin(admin,{spectator:true})).rejects.toThrow('Supervisión no disponible')
    const bytes=vi.spyOn(Room.prototype,'broadcastBytes').mockImplementation(()=>{})
    const normal=vi.spyOn(Room.prototype,'broadcast').mockImplementation(()=>{})
    const payload=new Uint8Array([1,2])
    room.broadcastBytes('juego',payload,{except:player})
    room.broadcast('juego',{phase:'GUERRA'})
    expect(bytes).toHaveBeenCalledWith('juego',payload,{except:[player,admin]})
    expect(normal).toHaveBeenCalledWith('juego',{phase:'GUERRA'},{except:[admin]})
  })

  it('resuelve una sanción con comprobante opaco y deniega una orden sin respaldo',async ()=>{
    const payload={playerId:'a',requestId:'r1'}
    await send('admin:resolve-player',admin,payload)
    expect(admin.send).toHaveBeenCalledWith('admin:player-identity',{...payload,receipt:expect.stringMatching(/^[a-f0-9-]{36}$/)})
    expect(redis.setex).toHaveBeenCalledWith(expect.stringMatching(/^sanction-receipt:moderador:/),30,
      JSON.stringify({adminId:'moderador',roomId:'mesa',userId:'usuario-a'}))
    const token=vi.mocked(admin.send).mock.calls[0][1] as {receipt:string}
    redis.call.mockResolvedValueOnce(null)
    await send('admin:sanction-kick',admin,{requestId:'r2',token:token.receipt})
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',{requestId:'r2',kicked:false,voiceRemoved:false})
    expect(room.state.players.get('a')).toBe(actors[0])
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
  })

  it('el bloqueo conserva el silencio y al levantarse solo desbloquea la identidad indicada',async ()=>{
    vi.stubEnv('REDIS_URL','redis://127.0.0.1:6380')
    room.mutedPlayerIds.add('usuario-b')
    room.financialReviewLocked=true
    await send('admin:unmute',admin,{playerId:'b'})
    room.financialReviewLocked=false
    room.recoveryLocked=true
    await send('admin:unmute',admin,{playerId:'b'})
    expect(redis.del).not.toHaveBeenCalled()
    room.recoveryLocked=false
    redis.del.mockResolvedValueOnce(1)
    await send('admin:unmute',admin,{playerId:'b'})
    expect(redis.del).toHaveBeenCalledWith('voice-muted:mesa:usuario-b')
    expect(room.mutedPlayerIds.has('usuario-b')).toBe(false)
    expect(room.clientMap.get('b')?.send).toHaveBeenCalledWith('admin:unmuted',{playerId:'b'})
  })

  it.each(['recoveryLocked','financialReviewLocked','adminPaused'])('rechaza decisiones durante %s',async lock=>{
    Object.assign(lock==='adminPaused'?room.state:room,{[lock]:true})
    const actor=room.clientMap.get('a')!
    for(const name of ['toggleReady','propose_pique','vote_pique','broke-choice','spectator-vote','recharge-wait-vote',
        'abandon','action','dismiss-reveal','llevo-juego','paso-juego-response','juego-validation-response',
        'dismiss-showdown','declarar-juego','show-muck']){
      await send(name,actor,{action:'voy',amount:10})
    }
    expect(room.state.players.size).toBe(3)
    expect(actors[0]).toMatchObject({isReady:true,chips:1200})
    expect(actor.send).not.toHaveBeenCalled()
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it('en producción exige identidad comprobada y no confunde un token fallido con un asiento válido',async ()=>{
    vi.stubEnv('NODE_ENV','production')
    vi.stubEnv('VITEST',undefined)
    const actor=room.clientMap.get('a')!
    for (const msg of [undefined,{}, {userId:'a'}, {accessToken:'local'}]) {
      await expect(room.onAuth(actor,msg)).rejects.toThrow('Identidad de jugador no verificada')
    }
    expect(db.validateRecoveryIdentity).not.toHaveBeenCalled()
    db.validateRecoveryIdentity.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const credentials={userId:'usuario-a',accessToken:'local'}
    await expect(room.onAuth(actor,credentials)).rejects.toThrow('Identidad de jugador no verificada')
    await expect(room.onAuth(actor,credentials)).resolves.toBe(true)
    expect(db.validateRecoveryIdentity).toHaveBeenCalledWith('local','usuario-a')
    await expect(room.onAuth(admin,{spectator:true})).resolves.toBe(true)
    expect(db.validateRecoveryIdentity).toHaveBeenCalledTimes(2)
  })
})

describe('Recibos administrativos y financieros',()=>{
  const plan = () => actors.map((player,i)=>({player,payout:95,rake:5,operationId:'premio-'+i}))

  it.each(['final','intermedio'])('conserva el último acuse si se pierde la mesa antes de publicar el pago %s',async mode=>{
    room.state.phase='SHOWDOWN'
    room.state.pot=300
    const publish=vi.fn()
    db.awardPot.mockResolvedValue({success:true})
    const confirm=payments.confirmPotAward.bind(payments)
    vi.spyOn(payments,'confirmPotAward').mockImplementation(async (...args)=>{
      const accepted=await confirm(...args)
      if(args[3]==='premio-2') room.recoveryLocked=true
      return accepted
    })
    if(mode==='final') await payments.runClosingAwards(plan(),publish)
    else expect(await payments.confirmInterimAwards(plan(),row=>row.player)).toBe(false)
    expect(db.awardPot.mock.calls.map(args=>args[5].operationId)).toEqual(['premio-0','premio-1','premio-2'])
    expect(publish).not.toHaveBeenCalled()
    expect(room.state.pot).toBe(300)
    expect(payments.ledgerWritesInFlight).toBe(0)
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    const metadata={confirmed:['premio-0','premio-1','premio-2'],unconfirmed:null,notSent:[]}
    expect(room.currentTimeline.at(-1)).toMatchObject({event:'closing_awards_unconfirmed',...metadata})
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({metadata,dedupe_key:'settlement-review:premio-0'}))
  })

  it('la revisión de un plan vacío no emite una alerta de cobro sin referencia',async()=>{
    room.recoveryLocked=true
    expect(await payments.confirmInterimAwards([],row=>row.player)).toBe(false)
    expect(room.currentTimeline.at(-1)).toMatchObject({
      event:'closing_awards_unconfirmed',confirmed:[],unconfirmed:null,notSent:[],
    })
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(alert.emitAsync).not.toHaveBeenCalled()
  })

  it('distingue una orden obsoleta, una pausa aplicada y una entrega de recibo fallida',async ()=>{
    room.state.phase='PIQUE'
    expect(await room.adminControlWithReceipt('anterior','pause',undefined,'orden1')).toBe(false)
    expect(room.state.adminPaused).toBe(false)
    db.finishRoomCommand.mockRejectedValueOnce(Error('acuse perdido'))
    expect(await room.adminControlWithReceipt('partida','pause',undefined,'orden2')).toBe(true)
    expect(room.state.adminPaused).toBe(true)
    expect(await room.adminControlWithReceipt('partida','resume',undefined,'orden3')).toBe(true)
    expect(room.state.adminPaused).toBe(false)
    expect(db.finishRoomCommand.mock.calls).toEqual([['orden1','rejected'],['orden2','applied'],['orden3','applied']])
  })

  it.each(['confirmado','sin acuse','mano distinta','sala cerrada','revisión'])(
    'el fin sin replay confirma la partida antes de volver al lobby: %s',async outcome=>{
      room.state.phase='APUESTA_4_CARTAS'
      room.state.pot=actors[0].totalMainBet=500
      actors[1].isFolded=actors[2].isFolded=true
      Object.assign(room,{recoveryGameSessionReady:true})
      const close=deferred<boolean>()
      db.finishGameSession.mockReturnValueOnce(close.promise)
      db.awardPot.mockResolvedValueOnce({success:true})
      const timer=vi.spyOn(room.clock,'setTimeout')
      await room.finishApuesta4WithoutOpponents([actors[0]],'fin')
      const cleanup=timer.mock.calls.find(([,delay])=>delay===3000)?.[0]
      if(typeof cleanup!=='function') throw Error('Falta el cierre visual')
      expect(actors[0].chips).toBe(1700)
      // Incluso si se destruye la sala y no queda un reloj, la petición ya salió.
      expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
      const elapsed=cleanup()
      expect(room.state.phase).toBe('APUESTA_4_CARTAS')
      expect(room.state.phase).toBe('APUESTA_4_CARTAS')
      expect(payments.ledgerWritesInFlight).toBe(1)
      expect(await room.adminControl('partida','close')).toBe(false)
      if(outcome==='mano distinta') room.currentGameId='otra'
      if(outcome==='sala cerrada') Object.assign(room,{roomDisposed:true})
      if(outcome==='revisión') room.financialReviewLocked=true
      close.resolve(outcome!=='sin acuse')
      await elapsed
      expect(room.closingAwardsInFlight).toBe(false)
      expect(payments.ledgerWritesInFlight).toBe(0)
      expect(room.state.phase).toBe(outcome==='confirmado'?'LOBBY':'APUESTA_4_CARTAS')
      if(outcome==='sin acuse'){
        expect(room.financialReviewLocked).toBe(true)
        expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
        db.finishGameSession.mockResolvedValueOnce(true)
        vi.spyOn(room,'disconnect').mockResolvedValue(undefined)
        const retry=room.adminControl('partida','close')
        expect(payments.ledgerWritesInFlight).toBe(1)
        expect(await retry).toBe(true)
        expect(payments.ledgerWritesInFlight).toBe(0)
        expect(room.state.phase).toBe('LOBBY')
      }
      expect(db.awardPot).toHaveBeenCalledOnce()
      expect(db.refundPlayer).not.toHaveBeenCalled()
      expect(db.cancelActiveHand).not.toHaveBeenCalled()
      expect(actors[0].chips).toBe(1700)
    },
  )

  it('el fin sin replay solicita el cierre del premio aunque la sala se destruya antes de los tres segundos',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.pot=actors[0].totalMainBet=500
    actors[1].isFolded=actors[2].isFolded=true
    Object.assign(room,{recoveryGameSessionReady:true})
    const close=deferred<boolean>()
    db.finishGameSession.mockReturnValueOnce(close.promise)
    db.awardPot.mockResolvedValueOnce({success:true})
    await room.endHandEarlyAfterFoldOut()
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(room.closingAwardsInFlight).toBe(true)
    await room.onDispose()
    close.resolve(true)
    await vi.waitFor(()=>expect(room.closingAwardsInFlight).toBe(false))
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(db.finishGameSession).toHaveBeenCalledOnce()
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
  })

  it('el fin sin replay conserva el acuse si el panel cierra durante la animación',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.pot=actors[0].totalMainBet=500
    actors[1].isFolded=actors[2].isFolded=true
    Object.assign(room,{recoveryGameSessionReady:true})
    db.finishGameSession.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    db.awardPot.mockResolvedValueOnce({success:true})
    const stop=vi.spyOn(room,'disconnect').mockResolvedValue(undefined)
    const timer=vi.spyOn(room.clock,'setTimeout')
    await room.finishApuesta4WithoutOpponents([actors[0]],'fin')
    const cleanup=timer.mock.calls.find(([,delay])=>delay===3000)?.[0]
    if(typeof cleanup!=='function') throw Error('Falta el cierre visual')
    await vi.waitFor(()=>expect(room.closingAwardsInFlight).toBe(false))
    expect(room.state.phase).toBe('APUESTA_4_CARTAS')
    expect(await room.adminControl('partida','close')).toBe(true)
    await cleanup()
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(room.state.phase).toBe('LOBBY')
    expect(stop).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(false)
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
  })

  it('rechaza la expulsión durante el premio y permite volver al lobby sin cancelar la mano pagada',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.pot=actors[0].totalMainBet=500
    actors[1].isFolded=actors[2].isFolded=true
    Object.assign(room,{recoveryGameSessionReady:true})
    db.finishGameSession.mockResolvedValueOnce(true)
    db.awardPot.mockResolvedValueOnce({success:true})
    db.cancelActiveHand.mockResolvedValueOnce({success:false,error:'game_not_in_progress'})
    const timer=vi.spyOn(room.clock,'setTimeout')
    await room.finishApuesta4WithoutOpponents([actors[0]],'fin')
    await vi.waitFor(()=>expect(room.closingAwardsInFlight).toBe(false))
    const cleanup=timer.mock.calls.find(([,delay])=>delay===3000)?.[0]
    if(typeof cleanup!=='function') throw Error('Falta el cierre visual')
    expect(actors[0].chips).toBe(1700)
    expect(room.handAwardsPublished).toBe(true)
    expect(await room.adminControl('partida','kick','a')).toBe(false)
    await cleanup()
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(false)
    expect(room.hasPendingHandCancellation()).toBe(false)
    expect(room.state.phase).toBe('LOBBY')
    expect(room.state.players.get('a')).toBe(actors[0])
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('un cierre incierto tras publicar premios exige revisión y no repite liquidaciones',async ()=>{
    room.state.phase='SHOWDOWN'
    Object.assign(room,{earlyAwardsPublished:true,recoveryGameSessionReady:true})
    db.finishGameSession.mockRejectedValueOnce(Error('interrumpido')).mockResolvedValueOnce(false)
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin avisos'))
    const close=()=>room.adminControlWithReceipt('partida','close',undefined,'cierre')
    expect(await close()).toBe('unconfirmed')
    expect(room.financialReviewLocked).toBe(true)
    expect(await close()).toBe('unconfirmed')
    expect(alert.recoveryManualReview).toHaveBeenCalledTimes(1)
    expect(db.finishRoomCommand.mock.calls).toEqual([['cierre','unconfirmed'],['cierre','unconfirmed']])
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.state.phase).toBe('SHOWDOWN')
  })

  it.each(['ledgerWritesInFlight','closingRefundInFlight','piqueSettlementInFlight','pendingPiqueSettlement'])(
    'impide el cierre con %s después de publicar el resultado',async field=>{
      room.state.phase='SHOWDOWN'
      Object.assign(room,{earlyAwardsPublished:true,recoveryGameSessionReady:true,[field]:true})
      expect(await room.adminControl('partida','close')).toBe(false)
      expect(db.finishGameSession).not.toHaveBeenCalled()
      expect(db.cancelActiveHand).not.toHaveBeenCalled()
    },
  )

  it.each(['closingAwardsInFlight','closingRefundInFlight','financialReviewLocked','recoveryLocked','roomDisposed'])(
    'una liquidación bloqueada por %s no publica ni transmite órdenes',async field=>{
      Object.assign(room,{[field]:true})
      const publish=vi.fn()
      await payments.runClosingAwards(plan(),publish)
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    },
  )

  it.each(['final','intermedio'])('en pago %s parcial distingue confirmado, incierto y no enviado',async mode=>{
    room.state.phase='SHOWDOWN'
    room.state.pot=300
    db.awardPot.mockResolvedValueOnce({success:true}).mockRejectedValueOnce(Error('respuesta perdida'))
    alert.emitAsync.mockRejectedValueOnce(Error('sin entrega'))
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin entrega'))
    const publish=vi.fn()
    if(mode==='final') await payments.runClosingAwards(plan(),publish)
    else expect(await payments.confirmInterimAwards(plan(),row=>row.player)).toBe(false)
    expect(publish).not.toHaveBeenCalled()
    expect(db.awardPot.mock.calls.map(args=>args[5].operationId)).toEqual(['premio-0','premio-1'])
    expect(room.financialReviewLocked).toBe(true)
    expect(payments.ledgerWritesInFlight).toBe(0)
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    const metadata={confirmed:['premio-0'],unconfirmed:'premio-1',notSent:['premio-2']}
    expect(room.currentTimeline.at(-1)).toMatchObject({event:'closing_awards_unconfirmed',...metadata})
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      metadata,category:'settlement',dedupe_key:'settlement-review:premio-0',
    }))
    expect(room.state.pot).toBe(300)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['pot','piquePot','phase','recipient','user','game','disposed'])(
    'al cambiar %s durante una orden no publica ni inicia otro pago',async change=>{
      room.state.phase='SHOWDOWN'
      const publish=vi.fn()
      db.awardPot.mockImplementationOnce(async ()=>{
        if(change==='phase') room.state.phase='PIQUE'
        if(change==='pot') room.state.pot+=1
        if(change==='piquePot') room.state.piquePot+=1
        if(change==='game') room.currentGameId='siguiente'
        if(change==='disposed') Object.assign(room,{roomDisposed:true})
        if(change==='recipient') room.state.players.delete('b')
        if(change==='user') actors[1].supabaseUserId='ajeno'
        return {success:true}
      })
      alert.recoveryManualReview.mockRejectedValue(Error('sin canal'))
      await payments.runClosingAwards(plan(),publish)
      expect(publish).not.toHaveBeenCalled()
      expect(db.awardPot).toHaveBeenCalledTimes(1)
      expect(payments.ledgerWritesInFlight).toBe(0)
      if(change==='game'||change==='disposed') {
        expect(room.currentTimeline).toHaveLength(0)
        expect(alert.emitAsync).not.toHaveBeenCalled()
      } else {
        expect(room.financialReviewLocked).toBe(true)
        expect(room.currentTimeline.at(-1)).toMatchObject({
          confirmed:['premio-0'],unconfirmed:null,notSent:['premio-1','premio-2'],
        })
      }
    },
  )

  it('un destinatario retirado antes del primer pago deja todos los recibos pendientes',async ()=>{
    room.state.players.delete('a')
    alert.recoveryManualReview.mockRejectedValueOnce(Error('no disponible'))
    const publish=vi.fn()
    await payments.runClosingAwards(plan(),publish)
    expect(room.financialReviewLocked).toBe(true)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      dedupe_key:'settlement-review:premio-0',
      metadata:{confirmed:[],unconfirmed:null,notSent:['premio-0','premio-1','premio-2']},
    }))
  })

  it('al perder un destinatario intermedio registra lo que queda sin repetir el primer crédito',async ()=>{
    db.awardPot.mockResolvedValue({success:true})
    expect(await payments.confirmInterimAwards(plan(),row=>row.player.id==='b'?undefined:row.player)).toBe(false)
    expect(db.awardPot).toHaveBeenCalledTimes(1)
    expect(room.currentTimeline.at(-1)).toMatchObject({
      confirmed:['premio-0'],unconfirmed:null,notSent:['premio-1','premio-2'],
    })
  })

  it('al recibir dos órdenes durante una escritura el motor publica una sola vez tras el último acuse',async ()=>{
    const first=deferred<{success:boolean}>()
    db.awardPot.mockReturnValueOnce(first.promise).mockResolvedValue({success:true})
    const publish=vi.fn()
    const running=payments.runClosingAwards(plan(),publish)
    await payments.runClosingAwards(plan(),publish)
    expect(db.awardPot).toHaveBeenCalledTimes(1)
    expect(publish).not.toHaveBeenCalled()
    first.resolve({success:true})
    await running
    expect(publish).toHaveBeenCalledOnce()
    expect(db.awardPot.mock.calls.map(args=>args[5].operationId)).toEqual(['premio-0','premio-1','premio-2'])
    expect(payments.ledgerWritesInFlight).toBe(0)
  })

  it.each(['closingRefundInFlight','pendingPiqueSettlement','aportante','ganador'])(
    'sin canal de alertas conserva el asiento al salir con %s pendiente', field=>{
      room.state.phase='GUERRA'
      const actor=actors[0]
      room.state.pot=100
      actor.totalMainBet=100
      if(field==='closingRefundInFlight') Object.assign(room,{closingRefundInFlight:true})
      if(field==='pendingPiqueSettlement') Object.assign(room,{pendingPiqueSettlement:{winnerUserId:'usuario-a'}})
      if(field==='ganador') {
        room.state.phase='SHOWDOWN'
        room.forcedShowdownRevealWinnerId='a'
      }
      alert.recoveryManualReview.mockRejectedValueOnce(Error('sin entrega'))
      room.removePlayer('a')
      expect(room.financialReviewLocked).toBe(true)
      expect(alert.recoveryManualReview).toHaveBeenCalledWith('partida','mesa')
      expect(room.state.players.get('a')).toBe(actor)
      expect(actor.chips).toBe(1200)
      expect(room.state.pot).toBe(100)
      expect(db.releaseTableSeats).not.toHaveBeenCalled()
    },
  )
})


describe('Durabilidad y cambios de propietario de una mano',()=>{
  const identity={gameId:'partida',recoveredRoomId:'mesa',ownerId:'propietario',fence:8}
  function lease(){
    return (room as unknown as {renewResumedLease(id:typeof identity):Promise<boolean>}).renewResumedLease(identity)
  }
  beforeEach(()=>{
    room.state.phase='PIQUE'
    room.state.turnPlayerId='b'
    Object.assign(room,{
      recoveryGameSessionReady:true,
      recoveryRosterUserIds:actors.map(p=>p.supabaseUserId),
      recoveredTurnBase:{gameId:'partida',version:4,hash:'anterior'},
      recoveryContext:{ownerId:'propietario',fence:8,checkpointVersion:4},
      currentTimeline:[{type:'PASS',playerId:'a'}],
    })
  })

  it.each([[],['a','a']].map(ids=>({ids})))('rechaza un roster incompleto o duplicado $ids', async ({ids})=>{
    Object.assign(room,{recoveryRosterUserIds:ids})
    expect(await room.persistRecoveryCheckpoint()).toBe(false)
    expect(db.saveRecoveryCheckpoint).not.toHaveBeenCalled()
  })

  it('ordena las escrituras, congela la mano y continúa tras el fallo del aviso',async ()=>{
    const first=deferred<{success:boolean,error:string}>()
    db.saveRecoveryCheckpoint.mockReturnValueOnce(first.promise).mockResolvedValueOnce({success:true})
    alert.emitAsync.mockRejectedValueOnce(Error('sin alertas'))
    room.state.pot=80
    const save1=room.persistRecoveryCheckpoint()
    room.state.pot=120
    const save2=room.persistRecoveryCheckpoint()
    room.state.pot=200
    await vi.waitFor(()=>expect(db.saveRecoveryCheckpoint).toHaveBeenCalledTimes(1))
    first.resolve({success:false,error:'conflicto'})
    expect(await Promise.all([save1,save2])).toEqual([false,true])
    const [a,b]=db.saveRecoveryCheckpoint.mock.calls.map(([data])=>data)
    expect(a.privateState.gameState.pot).toBe(80)
    expect(b.privateState.gameState.pot).toBe(120)
    expect(b.stateHash).not.toBe(a.stateHash)
    expect(b.checkpointVersion).toBe(a.checkpointVersion+1)
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      game_id:'partida',metadata:{checkpointVersion:a.checkpointVersion,error:'conflicto'},
    }))
  })

  it('omite al suplente de la siguiente mano, conservando al titular en espera',async ()=>{
    actors[2].isWaiting=true
    actors[1].isWaiting=true
    room.state.dealerId='c'
    room.state.activeManoId='a'
    Object.assign(room,{recoveryRosterUserIds:['usuario-a','usuario-b']})
    db.saveRecoveryCheckpoint.mockResolvedValue({success:true})
    expect(await room.persistRecoveryCheckpoint()).toBe(true)
    const {privateState}=db.saveRecoveryCheckpoint.mock.calls[0][0]
    expect(privateState.seatOrder).toEqual(['a','b'])
    expect(privateState.players.map((p:{sessionId:string})=>p.sessionId)).toEqual(['a','b'])
    expect(privateState.gameState.dealerId).toBe('a')
    expect(room.state.dealerId).toBe('c')
  })

  it('encadena versiones confirmadas y detiene el juego si se pierde la siguiente',async ()=>{
    db.recordRecoveryNextTurn.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin avisos'))
    await room.recordCompletedRecoveryTurn('partida','a',0)
    const first=db.recordRecoveryNextTurn.mock.calls[0][0]
    expect(first).toMatchObject({baseVersion:4,baseStateHash:'anterior',ownerId:'propietario',fence:8})
    room.state.turnPlayerId='c'
    room.recordEvent({type:'PASS',playerId:'b'},{checkpoint:false})
    await room.recordCompletedRecoveryTurn('partida','b',1)
    expect(db.recordRecoveryNextTurn.mock.calls[1][0]).toMatchObject({baseVersion:5,baseStateHash:first.stateHash})
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.recoveryManualReview).toHaveBeenCalledWith('partida','mesa')
    expect(db.saveRecoveryCheckpoint).not.toHaveBeenCalled()
  })

  it('una respuesta tardía del turno anterior no bloquea la nueva mano',async ()=>{
    const save=deferred<boolean>()
    db.recordRecoveryNextTurn.mockReturnValue(save.promise)
    const pending=room.recordCompletedRecoveryTurn('partida','a',0)
    room.currentGameId='nueva'
    save.resolve(false)
    await pending
    expect(db.recordRecoveryNextTurn).toHaveBeenCalledTimes(1)
    expect(room.financialReviewLocked).toBe(false)
    expect(alert.recoveryManualReview).not.toHaveBeenCalled()
  })

  it.each([4999,5000,5001])('el permiso de sala vence exactamente a los 5000 ms tras esperar %i ms',async elapsed=>{
    vi.useFakeTimers()
    const response=deferred<boolean>()
    db.renewResumedGameLease.mockReturnValueOnce(response.promise)
    const pending=lease()
    const signal=db.renewResumedGameLease.mock.calls[0][1] as AbortSignal
    await vi.advanceTimersByTimeAsync(elapsed)
    response.resolve(true)
    expect(await pending).toBe(elapsed<5000)
    expect(signal.aborted).toBe(elapsed>=5000)
    expect(room.financialReviewLocked).toBe(elapsed>=5000)
    expect(alert.recoveryManualReview).toHaveBeenCalledTimes(elapsed>=5000?1:0)
    vi.clearAllTimers()
  })

  it('no renueva el permiso si la mano cambió antes o durante la petición',async ()=>{
    const response=deferred<boolean>()
    db.renewResumedGameLease.mockReturnValueOnce(response.promise)
    const pending=lease()
    room.currentGameId='otra'
    response.resolve(true)
    expect(await pending).toBe(false)
    expect(await lease()).toBe(false)
    expect(db.renewResumedGameLease).toHaveBeenCalledTimes(1)
    expect(room.financialReviewLocked).toBe(false)
  })
})


describe('Entrega de premios al asiento correcto',()=>{
  it.each([undefined,null,{success:1},{success:false},{balance_after:1300}])(
    'sin acuse positivo no acredita fichas al destinatario (%j)', async receipt=>{
      db.awardPot.mockResolvedValueOnce(receipt)
      const apply=vi.fn(()=>{ actors[0].chips+=100 })
      expect(await payments.confirmPotAward(actors[0],100,0,'premio-a',apply)).toBe(false)
      expect(apply).not.toHaveBeenCalled()
      expect(actors[0].chips).toBe(1200)
      expect(payments.ledgerWritesInFlight).toBe(0)
      expect(room.financialReviewLocked).toBe(true)
      expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
    },
  )

  it.each(['financialReviewLocked','recoveryLocked','roomDisposed'])('no inicia escrituras con %s',async lock=>{
    Object.assign(room,{[lock]:true})
    const apply=vi.fn()
    expect(await payments.confirmPotAward(actors[0],100,0,'premio-a',apply)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it('un acuse para el titular anterior no autoriza abonar al nuevo ocupante',async ()=>{
    const response=deferred<{success:boolean}>()
    db.awardPot.mockReturnValueOnce(response.promise)
    const apply=vi.fn()
    const pending=payments.confirmPotAward(actors[0],100,0,'premio-a',apply)
    room.state.players.set('a',Object.assign(new Player(),{id:'a',supabaseUserId:'otro',chips:90}))
    response.resolve({success:true})
    expect(await pending).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(room.state.players.get('a')?.chips).toBe(90)
    expect(room.financialReviewLocked).toBe(true)
  })

  it('exige un recibo individual con el contexto de mesa antes de publicar',async ()=>{
    Object.defineProperty(room,'metadata',{configurable:true,get:()=>undefined})
    db.awardPot.mockResolvedValueOnce({success:true})
    const publish=vi.fn()
    await payments.runClosingAwards([{player:actors[0],payout:95,rake:5,operationId:'premio-a'}],publish,true)
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',95,5,'partida',undefined,{
      operationId:'premio-a',requireReceipt:true,roomId:'mesa',tableName:'Mesa VIP',
      playersPresent:actors.map(p=>({odisplayName:p.nickname})),
    })
    expect(publish).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(false)
  })
})


describe('El vencimiento pertenece al turno que lo inició',()=>{
  beforeEach(()=>{
    room.state.phase='GUERRA'
    room.state.turnPlayerId='a'
  })

  it.each(['rearme','jugador','fase','partida','decisión','sin decisión','sala bloqueada','sin transporte','desconectado','revisión'])(
    'descarta la autoacción anterior al cambiar %s',change=>{
      const action=vi.spyOn(actions,'handlePlayerAction').mockResolvedValue(undefined)
      const schedule=vi.spyOn(room.clock,'setTimeout')
      if(change.includes('decisión')) {
        room.state.phase='GUERRA_LATERAL'
        room.state.lateralDecision=change==='decisión'?'d1':''
      }
      room.startTurnTimer()
      const [expire,ms]=schedule.mock.calls[0]
      expect(ms).toBe(120000)
      if(change==='rearme') room.startTurnTimer()
      if(change==='jugador') room.state.turnPlayerId='b'
      if(change==='fase') room.state.phase='DESCARTE'
      if(change==='partida') room.currentGameId='siguiente'
      if(change==='decisión') room.state.lateralDecision='d2'
      if(change==='sala bloqueada') room.recoveryLocked=true
      if(change==='sin transporte') room.clientMap.delete('a')
      if(change==='desconectado') actors[0].connected=false
      if(change==='revisión') room.financialReviewLocked=true
      expire()
      expect(action).not.toHaveBeenCalled()
      expect(db.recordBet).not.toHaveBeenCalled()
    },
  )

  it.each(['PIQUE','GUERRA','GUERRA_JUEGO','CANTICOS','APUESTA_4_CARTAS','DESCARTE','GUERRA_LATERAL'])(
    'conserva la acción prevista para el turno vigente en %s',phase=>{
      const action=vi.spyOn(actions,'handlePlayerAction').mockResolvedValue(undefined)
      const schedule=vi.spyOn(room.clock,'setTimeout')
      room.state.phase=phase
      if(phase==='GUERRA_LATERAL') room.state.lateralDecision='decisión'
      room.startTurnTimer()
      schedule.mock.calls[0][0]()
      const expected=phase==='DESCARTE'?{action:'discard',droppedCards:[]}
        :phase==='GUERRA_LATERAL'?{action:'paso',lateralDecision:'decisión'}:{action:'paso'}
      expect(action).toHaveBeenCalledExactlyOnceWith(room,room.clientMap.get('a'),expected)
    },
  )

  it.each(['recoveryLocked','financialReviewLocked','closingAwardsInFlight','closingRefundInFlight','desconectado'])(
    'al vencer el showdown con %s deja el bote intacto',lock=>{
      const schedule=vi.spyOn(room.clock,'setTimeout')
      room.state.phase='SHOWDOWN_WAIT'
      room.state.pot=900
      room.forcedShowdownRevealWinnerId='a'
      room.startShowdownAutoTimer()
      const [expire,ms]=schedule.mock.calls[0]
      expect(ms).toBe(30000)
      if(lock==='desconectado') actors[0].connected=false
      else Object.assign(room,{[lock]:true})
      expire()
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(room.state.pot).toBe(900)
      expect(room.forcedShowdownRevealWinnerId).toBe('a')
      expect(room.state.phase).toBe('SHOWDOWN_WAIT')
    },
  )
})


describe('Acceso durante la recuperación',()=>{
  beforeEach(()=>{
    room.recoveryLocked=true
    Object.assign(room,{recoveryRosterUserIds:['usuario-a','usuario-b']})
  })

  it.each([{}, {userId:'invitado'}])('no consulta credenciales de quien no pertenece al roster %j',async options=>{
    await expect(room.onAuth(client('x'),options)).rejects.toThrow('solo puede volver el roster original')
    expect(db.validateRecoveryIdentity).not.toHaveBeenCalled()
  })

  it('un identificador válido por sí solo no devuelve las cartas',async ()=>{
    const actor=client('otra-sesion')
    const options={userId:'usuario-a',accessToken:'credencial-sintética'}
    db.validateRecoveryIdentity.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await expect(room.onAuth(actor,options)).rejects.toThrow('identidad no verificada')
    expect(actor.send).not.toHaveBeenCalled()
    await expect(room.onAuth(actor,options)).resolves.toBe(true)
    expect(db.validateRecoveryIdentity).toHaveBeenLastCalledWith(options.accessToken,options.userId)
    expect(room.state.players.has(actor.sessionId)).toBe(false)
  })

  it.each([true,false])('bloquea al espectador durante y después de la restauración con bloqueo %s',async locked=>{
    room.recoveryLocked=locked
    Object.assign(room,{recoveryContext:{ownerId:'recovery',checkpointVersion:1,fence:7}})
    const viewer=client('nuevo-observador')
    await expect(room.onJoin(viewer,{spectator:true})).rejects.toThrow('Supervisión no disponible')
    expect(room.spectators.has(viewer.sessionId)).toBe(false)
    expect(viewer.send).not.toHaveBeenCalled()
  })

  it('rechaza propietarios vacíos, cercas inválidas y versiones sin sucesor seguro',async ()=>{
    const validate=(room as unknown as {isRecoveryRoomContext(ctx:unknown):boolean})
    const context={ownerId:'recovery',fence:1,checkpointVersion:42}
    for (const input of [null,'',[],{...context,ownerId:' '},{...context,fence:0},{...context,fence:0.5},
      {...context,fence:'1'},{...context,checkpointVersion:Number.MAX_SAFE_INTEGER}]){
      expect(validate.isRecoveryRoomContext(input)).toBe(false)
    }
    expect(validate.isRecoveryRoomContext(context)).toBe(true)
    expect(room.recoveryLocked).toBe(true)
  })
})

describe('La revelación mantiene el plazo al recuperar el asiento',()=>{
  it('retoma una revelación vencida durante la gracia al regresar el declarante',async()=>{
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    const discard=vi.spyOn(room,'advanceTurnPhaseDescarte').mockImplementation(()=>{})
    room.state.phase='PIQUE_REVEAL'
    room.state.turnPlayerId='a'
    actors[0].hasActed=true
    actors[0].cards='1-O,2-O,3-O,4-O'
    actors[0].revealedCards=actors[0].cards
    room.pendingLlevoJuegoPlayerId='a'
    room.startTurnTimer()
    const timer=room.turnTimer
    timer.tick(119999)
    actors[0].connected=false
    timer.tick(2)
    expect(discard).not.toHaveBeenCalled()
    expect(room.state.phase).toBe('PIQUE_REVEAL')
    await room.onJoin(client('nueva'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    expect(room.state.phase).toBe('DESCARTE')
    expect(room.state.players.get('nueva')?.revealedCards).toBe('')
    expect(room.pendingLlevoJuegoPlayerId).toBe('')
    expect(discard).toHaveBeenCalledOnce()
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it.each([true,false])('restaura la sesión con retirada previa %s y avanza una sola vez',async folded=>{
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    const pique=vi.spyOn(room,'advanceTurnPhase2').mockImplementation(()=>{})
    const discard=vi.spyOn(room,'advanceTurnPhaseDescarte').mockImplementation(()=>{})
    room.state.phase='PIQUE_REVEAL'
    room.state.turnPlayerId='a'
    actors[0].isFolded=folded
    actors[0].hasActed=true
    actors[0].cards='1-O,2-O,3-O,4-O'
    actors[0].revealedCards=actors[0].cards
    if(!folded) room.pendingLlevoJuegoPlayerId='a'
    room.startTurnTimer()
    const timer=room.turnTimer
    timer.tick(75000)
    actors[0].connected=false
    await room.onJoin(client('nueva'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    expect(room.state.turnPlayerId).toBe('nueva')
    expect(room.state.players.has('a')).toBe(false)
    expect(room.turnTimer).toBe(timer)
    timer.tick(44999)
    expect(room.state.phase).toBe('PIQUE_REVEAL')
    timer.tick(1)
    await Promise.resolve()
    expect(room.state.phase).toBe(folded?'PIQUE':'DESCARTE')
    expect(room.state.players.get('nueva')?.revealedCards).toBe('')
    expect(pique).toHaveBeenCalledTimes(folded?1:0)
    expect(discard).toHaveBeenCalledTimes(folded?0:1)
    expect(db.awardPot).not.toHaveBeenCalled()
  })
})


it.each(['ausente','otra identidad','mismo asiento','otro asiento'])('un turno local distingue al jugador sin identificador, %s',mode=>{
  const action=vi.spyOn(actions,'handlePlayerAction').mockResolvedValue(undefined)
  room.state.turnPlayerId='a'
  room.state.phase='GUERRA'
  actors[0].supabaseUserId=''
  room.startTurnTimer()
  if(mode==='ausente') room.state.players.delete('a')
  if(mode==='otra identidad') actors[0].supabaseUserId='otro'
  if(mode==='otro asiento') {
    actors[1].supabaseUserId=''
    room.state.turnPlayerId='b'
  }
  room.turnTimer.tick(120000)
  expect(action).toHaveBeenCalledTimes(mode==='mismo asiento'?1:0)
})

describe('Asientos elegibles al empezar y reabrir el pique', () => {
  it.each([true, false])('deja fuera a quien no cubre el mínimo, con transporte %s', online => {
    vi.spyOn(room, 'startPhase1Sorteo').mockImplementation(() => {})
    room.state.isFirstGame = true
    room.state.minPique = 100
    actors[0].chips = 99
    actors[1].chips = 100
    actors[2].chips = 101
    const original = room.clientMap.get('a')!
    if (!online) room.clientMap.delete('a')
    room.startNewGame()
    expect(actors[0]).toMatchObject({isReady:false, isWaiting:true, isFolded:true, chips:99})
    expect(room.recoveryRosterUserIds).toEqual(['usuario-b','usuario-c'])
    expect(actors.slice(1).every(p => !p.isFolded && !p.isWaiting)).toBe(true)
    const notices = vi.mocked(original.send).mock.calls.filter(([type]) => type === 'insufficient-balance')
    expect(notices).toHaveLength(online ? 1 : 0)
    if (online) expect(notices[0][1]).toMatchObject({required:100,current:99})
    expect(db.createGameSession).not.toHaveBeenCalled()
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it.each(['recoveryLocked','financialReviewLocked'])('no borra aportes ni crea otra partida bajo %s', field => {
    Object.assign(room, {[field]:true})
    room.state.piquePot = 310
    room.piqueContributions.set('a',310)
    room.startNewGame()
    expect(room.currentGameId).toBe('partida')
    expect(room.state.piquePot).toBe(310)
    expect(room.piqueContributions.get('a')).toBe(310)
    expect(db.createGameSession).not.toHaveBeenCalled()
  })

  it.each([true,false])('nunca entrega el turno a quien está en espera aunque siga conectado (%s)', connected => {
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'a'
    actors[0].hasActed = true
    Object.assign(actors[1], {isWaiting:true, isFolded:false, connected})
    room.advanceTurnPhase2()
    expect(room.state.turnPlayerId).toBe('c')
    expect(room.turnTimer.active).toBe(true)
    expect(actors[1].hasActed).toBe(false)
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it.each([
    ['ausente','b','b'],
    ['ausente','inexistente','a'],
    [undefined,'c','c'],
    [undefined,'inexistente','a'],
  ])('no salta el pique si falta el asiento %s con Mano %s', (anchor,mano,first) => {
    room.state.phase = 'PIQUE'
    room.state.activeManoId = mano!
    room.state.turnPlayerId = 'ausente'
    const complete = vi.spyOn(room,'startPhase3CompletarMano').mockImplementation(()=>{})
    room.advanceTurnPhase2(anchor)
    expect(complete).not.toHaveBeenCalled()
    expect(room.state.turnPlayerId).toBe(first)
    expect(room.turnTimer.active).toBe(true)
  })

  it('restituye los pases al reinicio si nadie puede responder a la reapertura', () => {
    room.state.phase = 'PIQUE'
    actors[1].isWaiting = true
    actors[1].isFolded = true
    room.state.players.delete('c')
    room.piquePreBetPasserIds = new Set(['b','c'])
    const restart = vi.spyOn(room,'restartPique').mockImplementation(()=>{})
    room.reopenPiqueForPassers()
    expect(restart).toHaveBeenCalledOnce()
    expect(room.piquePassPlayerIds).toEqual(new Set(['b','c']))
    expect(room.piqueReopenPendingIds.size).toBe(0)
    expect(actors[1].isFolded).toBe(true)
    expect(room.turnTimer).toBeUndefined()
  })

  it('espera al primer asiento en gracia, aunque el siguiente esté conectado', () => {
    room.state.phase = 'PIQUE'
    actors[1].connected = false
    room.piquePreBetPasserIds = new Set(['c','b'])
    room.reopenPiqueForPassers()
    expect(room.state.turnPlayerId).toBe('b')
    expect(room.turnTimer).toBeUndefined()
    expect([...room.piqueReopenPendingIds]).toEqual(['b','c'])
    expect(db.settlePiqueRestart).not.toHaveBeenCalled()
  })
})


describe('Liquidación del pique durante cambios de asiento', () => {
  const confirmed = {
    status:'confirmed', refundCents:100_000, bandaTotalCents:220_000, pendingTotalCents:180_000,
  }
  beforeEach(() => {
    Object.assign(room,{recoveryGameSessionReady:true})
    room.recoveryRosterUserIds = actors.map(p=>p.supabaseUserId)
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'b'
    room.state.minPique = 100_000
    room.state.piquePot = 100_000
    room.piqueRoundNo = 2
    room.piqueContributions.set('a',100_000)
    room.piquePassPlayerIds = new Set(['b','c'])
    actors[0].chips = 400_000
    Object.assign(actors[1], {chips:500_000,isFolded:true})
    Object.assign(actors[2], {chips:20_000,isFolded:true})
    vi.spyOn(room,'startPhase2Pique').mockResolvedValue(undefined)
    db.saveRecoveryCheckpoint.mockResolvedValue({success:true})
    db.settlePiqueRestart.mockResolvedValue(confirmed)
  })

  it.each(['ganador','pagador','ausente','saldo','bote','sin ganador'])(
    'retiene la liquidación completa ante una incidencia de asiento o de saldo (%s)', async change => {
      const ack = deferred<typeof confirmed>()
      db.settlePiqueRestart.mockReturnValueOnce(ack.promise)
      const pending = room.restartPique()
      await vi.waitFor(()=>expect(db.settlePiqueRestart).toHaveBeenCalledOnce())
      const operation = room.pendingPiqueSettlement?.operationId
      if (change==='ganador') actors[0].supabaseUserId='nuevo'
      if (change==='pagador') actors[2].supabaseUserId='nuevo'
      if (change==='ausente') room.state.players.delete('b')
      if (change==='saldo') actors[1].chips=199_999
      if (change==='bote') room.state.piquePot++
      if (change==='sin ganador') room.state.players.delete('a')
      const pot=room.state.piquePot
      const balances = actors.map(p=>p.chips)
      ack.resolve(confirmed)
      await pending
      expect(actors.map(p=>p.chips)).toEqual(balances)
      expect(room.state.piquePot).toBe(pot)
      expect(room.financialReviewLocked).toBe(true)
      expect(room.pendingPiqueSettlement?.operationId).toBe(operation)
      expect(alert.settlementFailed).toHaveBeenCalledOnce()
      expect(room.startPhase2Pique).not.toHaveBeenCalled()
      expect(db.refundPlayer).not.toHaveBeenCalled()
    },
  )

  it('no inicia el cobro al perder la mesa durante la creación del registro de partida',async()=>{
    const gate=deferred<void>()
    Object.assign(room,{recoveryGameSessionReady:false,recoveryGameCreation:gate.promise})
    const payment=room.restartPique()
    const operation=room.pendingPiqueSettlement?.operationId
    expect(operation).toBeTruthy()
    // La creación se confirmó, pero la sala perdió su autoridad antes de persistir.
    Object.assign(room,{recoveryGameSessionReady:true})
    room.recoveryLocked=true
    gate.resolve()
    await payment
    expect(room.pendingPiqueSettlement).toMatchObject({operationId:operation,attempts:0})
    expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    expect(room.state.piquePot).toBe(100_000)
    expect(db.saveRecoveryCheckpoint).not.toHaveBeenCalled()
    expect(db.settlePiqueRestart).not.toHaveBeenCalled()
  })

  it('una banda sin identidad persistente deja intacto el saldo de los tres',async()=>{
    Object.assign(actors[2],{supabaseUserId:undefined})
    await room.restartPique()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.pendingPiqueSettlement).toBeNull()
    expect(room.state.piquePot).toBe(100_000)
    expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    expect(db.settlePiqueRestart).not.toHaveBeenCalled()
  })

  it('vuelve al lobby si solo queda conectado el cobrador tras el recibo',async()=>{
    room.state.dealerId='b'
    db.settlePiqueRestart.mockImplementationOnce(async()=>{
      actors[1].connected=actors[2].connected=false
      return confirmed
    })
    await room.restartPique()
    expect(room.state).toMatchObject({phase:'LOBBY',piquePot:0,activeManoId:'',dealerId:'b'})
    expect(actors.map(p=>p.chips)).toEqual([720_000,300_000,0])
    expect(room.startPhase2Pique).not.toHaveBeenCalled()
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
  })

  it.each([0,1])('la pérdida de identidad del asiento %i tras el acuse bloquea el lote completo',async index=>{
    db.settlePiqueRestart.mockImplementationOnce(async()=>{
      Object.assign(actors[index],{supabaseUserId:undefined})
      return confirmed
    })
    await room.restartPique()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.pendingPiqueSettlement?.attempts).toBe(1)
    expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    expect(room.state.piquePot).toBe(100_000)
    expect(room.startPhase2Pique).not.toHaveBeenCalled()
    expect(alert.settlementFailed).toHaveBeenCalledOnce()
  })

  it('un transporte cerrado al avisar de saldo bajo no interrumpe el reparto a los demás',async()=>{
    const receiver=room.clientMap.get('c')!
    vi.mocked(receiver.send).mockImplementation(type=>{
      if(type==='insufficient-balance') throw Error('transporte cerrado')
    })
    await room.restartPique()
    expect(receiver.send).toHaveBeenCalledWith('insufficient-balance',expect.objectContaining({current:0,required:100_000}))
    expect(room.startPhase2Pique).toHaveBeenCalledExactlyOnceWith(true)
    expect(actors.map(p=>p.chips)).toEqual([720_000,300_000,0])
    expect(room.state.activeManoId).toBe('b')
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
  })

  it.each(['ausente','duplicado','válido'])('comprueba el asiento en gracia antes de volver a repartir (%s)',async state=>{
    actors[2].chips=500_000
    db.settlePiqueRestart.mockImplementationOnce(async()=>{
      actors[2].connected=false
      if(state==='ausente') room.seatOrder=['a','b']
      if(state==='duplicado') room.seatOrder.push('c')
      return {...confirmed,bandaTotalCents:400_000,pendingTotalCents:0}
    })
    await room.restartPique()
    expect(room.financialReviewLocked).toBe(state!=='válido')
    expect(room.startPhase2Pique).toHaveBeenCalledTimes(state==='válido'?1:0)
    expect(actors.map(p=>p.chips)).toEqual([900_000,300_000,300_000])
    expect(room.state.piquePot).toBe(0)
    expect(room.state.players.get('c')).toBe(actors[2])
    expect(actors[2].isWaiting).toBe(false)
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
  })

  it.each([['a'],['a','b','b'],['b','b']])('no reparte otra mano con un orden incompleto o duplicado al recibir la banda (%s)',async(...seats)=>{
    db.settlePiqueRestart.mockImplementationOnce(async()=>{
      room.seatOrder=seats
      return confirmed
    })
    await room.restartPique()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.startPhase2Pique).not.toHaveBeenCalled()
    expect(room.state.turnPlayerId).toBe('')
    expect(room.state.piquePot).toBe(0)
    expect(actors.map(p=>p.chips)).toEqual([720_000,300_000,0])
    await room.restartPique()
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
    expect(alert.recoveryManualReview).toHaveBeenCalledOnce()
  })

  it('una recuperación bloqueada no toma posesión de una nueva liquidación', async () => {
    room.recoveryLocked = true
    await room.restartPique()
    expect(room.pendingPiqueSettlement).toBeNull()
    expect(room.state.turnPlayerId).toBe('b')
    expect(room.state.piquePot).toBe(100_000)
    expect(db.saveRecoveryCheckpoint).not.toHaveBeenCalled()
    expect(db.settlePiqueRestart).not.toHaveBeenCalled()
  })

  it.each(['a','b','c'])('concilia el asiento %s por titular si cambia la sesión durante el pago', async id => {
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    const started = deferred<void>()
    const ack = deferred<typeof confirmed>()
    db.settlePiqueRestart.mockImplementationOnce(() => {
      started.resolve()
      return ack.promise
    })
    const payment = room.restartPique()
    await started.promise
    const actor = room.state.players.get(id)!
    actor.connected = false
    const oldClient = room.clientMap.get(id)!
    const nextClient = client('nueva')
    await room.onJoin(nextClient,{userId:actor.supabaseUserId,nickname:actor.nickname,chips:actor.chips})
    expect(room.state.players.has(id)).toBe(false)
    expect(room.state.players.get('nueva')?.supabaseUserId).toBe('usuario-'+id)
    ack.resolve(confirmed)
    await payment
    if (id === 'c') {
      expect(vi.mocked(nextClient.send).mock.calls.filter(([event])=>event==='banda-pendiente')).toEqual([
        ['banda-pendiente',{owedCents:200_000,chargedCents:20_000,pendingCents:180_000}],
      ])
      expect(oldClient.send).not.toHaveBeenCalledWith('banda-pendiente',expect.anything())
    }
    expect(['a','b','c'].map(key=>room.state.players.get(key===id?'nueva':key)?.chips)).toEqual([720_000,300_000,0])
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
    expect(room.pendingPiqueSettlement).toBeNull()
    expect(room.startPhase2Pique).toHaveBeenCalledExactlyOnceWith(true)
    expect(alert.settlementFailed).not.toHaveBeenCalled()
  })

  it.each(['banda-pendiente','banda'])('un fallo al comunicar %s no interrumpe el pago confirmado', async event => {
    const broken = vi.fn().mockImplementation(() => { throw new Error('Transporte cerrado') })
    if (event === 'banda') vi.spyOn(room,'broadcast').mockImplementationOnce(broken)
    else vi.spyOn(room.clientMap.get('c')!, 'send').mockImplementationOnce(broken)
    await room.restartPique()
    expect(broken).toHaveBeenCalledWith(event,expect.any(Object))
    expect(actors.map(p=>p.chips)).toEqual([720_000,300_000,0])
    expect(room.state.piquePot).toBe(0)
    expect(room.pendingPiqueSettlement).toBeNull()
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
    expect(room.startPhase2Pique).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('reintenta con una sola referencia y carga solo el importe disponible', async () => {
    vi.useFakeTimers()
    db.settlePiqueRestart.mockResolvedValueOnce({status:'uncertain'})
    const first = room.restartPique()
    const second = room.restartPique()
    await vi.advanceTimersByTimeAsync(499)
    expect(db.settlePiqueRestart).toHaveBeenCalledOnce()
    expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    await vi.advanceTimersByTimeAsync(1)
    await Promise.all([first,second])
    const calls = db.settlePiqueRestart.mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0][0]).toMatchObject({
      winnerUserId:'usuario-a',gameId:'partida',roundNo:2,refundCents:100_000,
      payers:[
        {userId:'usuario-b',owedCents:200_000,chargedCents:200_000},
        {userId:'usuario-c',owedCents:200_000,chargedCents:20_000},
      ],
    })
    expect(calls[0]).toEqual(calls[1])
    expect(calls[0][0].operationId).toBe(db.saveRecoveryCheckpoint.mock.calls[0][0].privateState.runtime.pendingPiqueSettlement.operationId)
    expect(actors.map(p=>p.chips)).toEqual([720_000,300_000,0])
    expect(room.clientMap.get('c')?.send).toHaveBeenCalledWith('banda-pendiente',{
      owedCents:200_000,chargedCents:20_000,pendingCents:180_000,
    })
    expect(room.state.piquePot).toBe(0)
    expect(room.pendingPiqueSettlement).toBeNull()
    expect(room.startPhase2Pique).toHaveBeenCalledExactlyOnceWith(true)
    expect(room.state.activeManoId).toBe('b')
    expect(actors[2].isWaiting).toBe(true)

  })

  it.each(['cambio de mano','revisión','recuperación','descarte'])(
    'no ordena pagos al perder la sala durante el checkpoint por %s',async change=>{
      const saved = deferred<{success:boolean}>()
      db.saveRecoveryCheckpoint.mockReturnValueOnce(saved.promise)
      const pending = room.restartPique()
      await vi.waitFor(()=>expect(db.saveRecoveryCheckpoint).toHaveBeenCalledOnce())
      if (change==='cambio de mano') room.currentGameId='otra'
      if (change==='revisión') room.financialReviewLocked=true
      if (change==='recuperación') room.recoveryLocked=true
      if (change==='descarte') Object.assign(room,{roomDisposed:true})
      saved.resolve({success:true})
      await pending
      expect(db.settlePiqueRestart).not.toHaveBeenCalled()
      expect(room.state.piquePot).toBe(100_000)
      expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    },
  )

  it.each(['sin aporte','ganador anónimo','pagador anónimo','ronda ausente','pot distinto'])(
    'no envía un pago incompleto por %s',async cause=>{
      if (cause==='sin aporte') room.piqueContributions.clear()
      if (cause==='ganador anónimo') actors[0].supabaseUserId=' '
      if (cause==='pagador anónimo') actors[1].supabaseUserId=''
      if (cause==='ronda ausente') room.piqueRoundNo=0
      if (cause==='pot distinto') room.state.piquePot++
      await room.restartPique()
      expect(room.financialReviewLocked).toBe(true)
      expect(db.saveRecoveryCheckpoint).not.toHaveBeenCalled()
      expect(db.settlePiqueRestart).not.toHaveBeenCalled()
      expect(actors.map(p=>p.chips)).toEqual([400_000,500_000,20_000])
    },
  )
})

describe('Exceso no igualado y acuse del ledger', () => {
  beforeEach(() => {
    room.state.phase = 'APUESTA_4_CARTAS'
    room.state.pot = 1_400
    Object.assign(actors[0], {roundBet:900,totalMainBet:900,chips:0,isAllIn:true})
    Object.assign(actors[1], {roundBet:500,totalMainBet:500,chips:0,isAllIn:true})
    actors[2].isFolded = true
    alert.refundFailed.mockResolvedValue(undefined)
  })

  it.each([
    ['rechazo sin mensaje',{success:false,error:''}],
    ['éxito textual',{success:'false'}],
    ['sin recibo',undefined],
    ['rechazo explícito',{success:false}],
  ] as const)('bloquea la devolución ante %s', async (_,result) => {
    db.refundPlayer.mockResolvedValueOnce(result)
    expect(await room.refundUncalledBet()).toBeNull()
    expect(room.state.pot).toBe(1_400)
    expect(actors[0]).toMatchObject({chips:0,roundBet:900,totalMainBet:900,isAllIn:true})
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.refundFailed).toHaveBeenCalledOnce()
    expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(false)
    expect(payments.ledgerWritesInFlight).toBe(0)
  })

  it('abona el exceso una sola vez al titular reconectado con otra sesión',async()=>{
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    const ack=deferred<{success:true}>()
    db.refundPlayer.mockReturnValueOnce(ack.promise)
    const pending=room.refundUncalledBet()
    actors[0].connected=false
    await room.onJoin(client('otra'),{userId:'usuario-a',nickname:'Jugador a',chips:0})
    expect(room.state.players.has('a')).toBe(false)
    ack.resolve({success:true})
    expect(await pending).toBe(400)
    expect(room.state.players.get('otra')).toMatchObject({chips:400,roundBet:500,totalMainBet:500})
    expect(room.state.pot).toBe(1_000)
    expect(actors[0].chips).toBe(0)
    expect(await room.refundUncalledBet()).toBe(0)
    expect(db.refundPlayer).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(false)
  })

  it.each(['titular','aporte','apuesta','segunda apuesta','retirada','en espera','pozo','fase','mano','descarte'])(
    'no abona un exceso a un estado diferente tras cambiar %s', async change => {
      const ack = deferred<{success:true}>()
      db.refundPlayer.mockReturnValueOnce(ack.promise)
      const work = room.refundUncalledBet()
      expect(db.refundPlayer).toHaveBeenCalledExactlyOnceWith('usuario-a',400,'partida',
        expect.objectContaining({operationId:expect.stringMatching(/^uncalled-partida-usuario-a-/),requireReceipt:true}))
      expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(true)
      expect(await room.refundUncalledBet()).toBeNull()
      if (change==='titular') actors[0].supabaseUserId = 'otro'
      if (change==='aporte') actors[0].totalMainBet--
      if (change==='segunda apuesta') actors[1].roundBet--
      if (change==='retirada') actors[0].isFolded=true
      if (change==='en espera') actors[0].isWaiting=true
      if (change==='apuesta') actors[0].roundBet--
      if (change==='pozo') room.state.pot++
      if (change==='fase') room.state.phase = 'DESCARTE'
      if (change==='mano') room.currentGameId = 'segunda'
      if (change==='descarte') Object.assign(room,{roomDisposed:true})
      const pot = room.state.pot
      const stake = actors[0].totalMainBet
      const bet = actors[0].roundBet
      ack.resolve({success:true})
      expect(await work).toBeNull()
      expect(actors[0]).toMatchObject({chips:0,isAllIn:true,roundBet:bet,totalMainBet:stake})
      expect(room.state.pot).toBe(pot)
      expect(room.financialReviewLocked).toBe(!['mano','descarte'].includes(change))
      expect(alert.refundFailed).toHaveBeenCalledOnce()
      expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(false)
      expect(db.refundPlayer).toHaveBeenCalledOnce()
    },
  )

  it('un rechazo de transporte no libera el dinero aunque falle la alerta',async()=>{
    db.refundPlayer.mockRejectedValueOnce(Error('transporte'))
    alert.refundFailed.mockRejectedValueOnce(Error('sin canal'))
    expect(await room.refundUncalledBet()).toBeNull()
    expect(actors[0].chips).toBe(0)
    expect(room.state.pot).toBe(1_400)
    expect(room.financialReviewLocked).toBe(true)
    expect(payments.ledgerWritesInFlight).toBe(0)
  })

  it.each(['','   '])('exige un titular verificable para devolver un exceso (%s)',async id=>{
    actors[0].supabaseUserId=id
    alert.recoveryManualReview.mockRejectedValueOnce(Error('desconectado'))
    expect(await room.refundUncalledBet()).toBeNull()
    expect(room.financialReviewLocked).toBe(true)
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(actors[0].chips).toBe(0)
    expect(room.state.pot).toBe(1_400)
  })

  it('un aporte inferior a la apuesta no permite dejar fichas negativas',async()=>{
    actors[0].totalMainBet=300
    room.state.pot=800
    db.refundPlayer.mockResolvedValue({success:true})
    expect(await room.refundUncalledBet()).toBeNull()
    expect(room.financialReviewLocked).toBe(true)
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(actors[0].totalMainBet).toBe(300)
    expect(room.state.pot).toBe(800)
  })

  it('una cancelación pendiente impide acreditar también el exceso',async()=>{
    const ack=deferred<{success:true}>()
    db.refundPlayer.mockReturnValueOnce(ack.promise)
    const work=room.refundUncalledBet()
    Object.assign(room,{pendingHandCancellation:{gameId:'partida',operationId:'cancelar'}})
    ack.resolve({success:true})
    expect(await work).toBeNull()
    expect(db.refundPlayer).toHaveBeenCalledOnce()
    expect(actors[0].chips).toBe(0)
    expect(room.state.pot).toBe(1_400)
    expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(false)
  })

  it('no devuelve a quien ya se retiró aunque tenga la apuesta más alta',async()=>{
    actors[0].isFolded=true
    expect(await room.refundUncalledBet()).toBe(0)
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(room.state.pot).toBe(1_400)
  })

  it.each(['financialReviewLocked','recoveryLocked','roomDisposed','closingRefundInFlight'])(
    'no ordena operaciones de devolución bajo %s', async field => {
      Object.assign(room,{[field]:true})
      expect(await room.refundUncalledBet()).toBeNull()
      expect(db.refundPlayer).not.toHaveBeenCalled()
      expect(room.state.pot).toBe(1_400)
      expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(false)
    },
  )
})


describe('Principal reservado y cierre del lateral', () => {
  const close = () => room.getNextPhaseCallback('GUERRA_LATERAL')()

  beforeEach(() => {
    room.state.phase = 'DECLARAR_JUEGO'
    room.state.activeManoId = 'a'
    room.state.pot = 700_000
    const hands = ['1-O,2-O,3-O,4-O','5-C,6-C,7-C,1-B','3-C,4-C,2-B,1-E']
    actors.forEach((p,i) => Object.assign(p,{
      cards:hands[i],totalMainBet:i===0?100_000:300_000,chips:i===0?0:700_000,
      hasActed:true,declaredJuego:i===0,isAllIn:i===0,
    }))
    db.awardPot.mockResolvedValue({success:true})
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
    db.finishGameSession.mockResolvedValue(true)
    vi.spyOn(room,'persistRecoveryCheckpoint').mockResolvedValue(true)
  })

  function open() {
    room.advanceTurnDeclarar('a')
    expect(room.state.phase).toBe('GUERRA_LATERAL')
    expect(room.state.reservedMainPot).toBe(300_000)
    expect(room.state.turnPlayerId).toBe('b')
    actors[1].hasActed=actors[2].hasActed=true
  }

  it.each(['ausente','duplicado'])('exige la decisión del otro rival del lateral con asiento %s',state=>{
    room.seatOrder=state==='ausente'?['a','b']:['a','b','c','c']
    room.advanceTurnDeclarar('a')
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.turnPlayerId).toBe('')
    expect(room.state.pot).toBe(700_000)
    expect(room.state.reservedMainPot).toBe(0)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(alert.recoveryManualReview).toHaveBeenCalledOnce()
  })

  it('solo reconoce titulares del principal o lateral ya reservado',()=>{
    expect(room.resolveDeclarationLateralPlayer(actors[0])).toBeUndefined()
    open()
    expect(room.resolveDeclarationLateralPlayer(actors[0])).toBe(actors[0])
    for(const supabaseUserId of ['','ajeno']) {
      const copy=Object.assign(new Player(),actors[1],{supabaseUserId})
      expect(room.resolveDeclarationLateralPlayer(copy)).toBeUndefined()
    }
  })

  it('si la Mano anterior ya salió, asigna el primer asiento elegible del lateral',()=>{
    room.state.activeManoId='saliente'
    open()
    expect(room.state.activeManoId).toBe('b')
    expect(actors[0].chips).toBe(0)
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  function expectUnpublished() {
    expect(room.state.lateralAwards.length).toBe(0)
    expect(room.pendingShowdownData).toBeNull()
    expect(actors.map(p=>p.revealedCards)).toEqual(['','',''])
    expect(db.saveReplay).not.toHaveBeenCalled()
    expect(db.updatePlayerStats).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(false)
    expect(room.hasPendingApuesta4Credit('usuario-b')).toBe(false)
  }

  it.each([true,false])('el lateral de la mesa recuperada espera la confirmación de cierre %s',async ack=>{
    open()
    resumeHand()
    db.finishGameSession.mockResolvedValueOnce(ack)
    await close()
    expect(db.finishGameSession).toHaveBeenCalledWith('partida',expectedWriter)
    expect(room.state.phase==='SHOWDOWN').toBe(ack)
    expect(room.financialReviewLocked).toBe(!ack)
  })

  it.each(['reingreso','destruida','saldo','bloqueada','recuperación'])(
    'revalida la mesa y los asientos tras confirmar el cierre del lateral con %s', async change=>{
      open()
      resumeHand()
      const previous=actors[0]
      vi.mocked(room.setPrivate).mockImplementationOnce(async()=>{
        if(change==='destruida') Object.assign(room,{roomDisposed:true})
        if(change==='saldo') previous.chips++
        if(change==='bloqueada') room.lockForFinancialReview('En revisión')
        if(change==='recuperación') room.recoveryLocked=true
        if(change==='reingreso') {
          db.checkTableAccess.mockResolvedValue({blocked:false})
          db.upsertTableSeats.mockResolvedValue(true)
          db.renewTableSeats.mockResolvedValue(true)
          db.getExternalWalletMovements.mockResolvedValue([])
          previous.connected=false
          await room.onJoin(client('otra'),{userId:previous.supabaseUserId,nickname:previous.nickname,chips:previous.chips})
        }
      })
      await close()
      expect(db.awardPot).toHaveBeenCalledTimes(2)
      expect(previous.chips).toBe(change==='saldo'?1:0)
      if(change==='reingreso') {
        expect(room.state.players.get('otra')?.chips).toBe(290_000)
        expect(room.state.phase).toBe('SHOWDOWN')
        expect(db.saveReplay).toHaveBeenCalledOnce()
      } else {
        expect(room.state.phase).toBe('GUERRA_LATERAL')
        expect(db.saveReplay).not.toHaveBeenCalled()
        expect(room.financialReviewLocked).toBe(change!=='destruida')
      }
    },
  )

  it('la ventaja de Mano empata el lateral y conserva cada centésima sin duplicar premios',async()=>{
    // B suma 25 + 1 por Mano. C suma 26. Ninguno tiene combinación.
    actors[1].cards='2-C,3-C,1-B,5-E'
    actors[2].cards='2-E,4-E,3-B,5-C'
    open()
    await Promise.all([close(),close()])
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(room.state.lastAction).toBe('Pozo lateral dividido.')
    expect(db.awardPot.mock.calls.map(([id,net,fee,game,,options])=>
      [id,net,fee,game,options.operationId,options.requireReceipt])).toEqual([
      ['usuario-a',290_000,10_000,'partida','h2-partida-principal-usuario-a',true],
      ['usuario-b',200_000,0,'partida','h2-partida-lateral-usuario-b',true],
      ['usuario-c',200_000,0,'partida','h2-partida-lateral-usuario-c',true],
    ])
    expect(actors.map(p=>p.chips)).toEqual([290_000,900_000,900_000])
    expect(room.pendingShowdownData).toMatchObject({totalPayout:690_000,totalRake:10_000,persisted:true})
    expect(db.saveReplay).toHaveBeenCalledOnce()
    expect(db.updatePlayerStats).toHaveBeenCalledTimes(3)
  })

  it.each(['doble identidad','sin identidad','sin declaración','tercer nivel','pozo distinto','sin asientos',
    'pique negativo','pique fraccionario','pique textual','doble traza','pique excesivo'])(
    'rechaza la reserva sin respaldo por %s',change=>{
      if(change==='doble identidad') actors[2].supabaseUserId=actors[1].supabaseUserId
      if(change==='sin identidad') actors[2].supabaseUserId=''
      if(change==='sin declaración') actors[2].declaredJuego=null
      if(change==='tercer nivel') { actors[2].totalMainBet++; room.state.pot++ }
      if(change==='pozo distinto') room.state.pot++
      if(change==='sin asientos') room.seatOrder=['a']
      const trace=(piquePot:number|string)=>room.recordEvent({event:'pique_added_to_main_pot',piquePot},{checkpoint:false})
      if(change==='pique negativo') trace(-1)
      if(change==='pique fraccionario') trace(0.01)
      if(change==='pique textual') trace('0')
      if(change==='pique excesivo') trace(2_147_483_647)
      if(change==='doble traza') { trace(0); trace(0) }
      room.advanceTurnDeclarar('a')
      expect(room.financialReviewLocked).toBe(true)
      expect(room.hasDeclarationLateral).toBe(false)
      expect(db.awardPot).not.toHaveBeenCalled()
      expectUnpublished()
    },
  )

  it.each(['principal ausente','principal retirado','principal en espera','declaración revocada','rival ausente',
    'desconectado','pozo cambiado','sin lateral','pique abierto','aportes desiguales','premio sin respaldo','sin Mano','Mano principal','principal modificado','reserva distinta'])(
    'no intenta pagar un lateral inconsistente por %s',async change=>{
      open()
      if(change==='principal ausente') room.state.players.delete('a')
      if(change==='principal retirado') actors[0].isFolded=true
      if(change==='principal en espera') actors[0].isWaiting=true
      if(change==='declaración revocada') actors[0].declaredJuego=false
      if(change==='rival ausente') room.state.players.delete('c')
      if(change==='desconectado') actors[2].connected=false
      if(change==='pozo cambiado') room.state.pot++
      if(change==='sin lateral') { room.state.pot=300_000; actors[1].totalMainBet=actors[2].totalMainBet=100_000 }
      if(change==='pique abierto') room.state.piquePot=1
      if(change==='aportes desiguales') {actors[1].totalMainBet++; actors[2].totalMainBet--}
      if(change==='sin Mano') room.state.activeManoId='otra'
      if(change==='Mano principal') room.state.activeManoId='a'
      if(change==='principal modificado') {actors[0].totalMainBet++; room.state.pot++}
      if(change==='reserva distinta') room.state.reservedMainPot++
      if(change==='premio sin respaldo') room.piqueStaked.set('a',300_000)
      alert.recoveryManualReview.mockRejectedValueOnce(Error('canal caído'))
      await close()
      expect(room.financialReviewLocked).toBe(true)
      expect(alert.recoveryManualReview).toHaveBeenCalledOnce()
      expect(db.awardPot).not.toHaveBeenCalled()
      expectUnpublished()
    },
  )

  it.each([false,true])('descuenta el aporte completo del ganador si un retirado no cubrió la última subida (empate %s)',async tie=>{
    const retired=Object.assign(new Player(),{id:'d',supabaseUserId:'usuario-d',isFolded:true,totalMainBet:300_000})
    room.state.players.set('d',retired)
    room.seatOrder.push('d')
    room.state.pot=1_000_000
    if(tie) {
      actors[1].cards='2-C,3-C,1-B,5-E'
      actors[2].cards='2-E,4-E,3-B,5-C'
    }
    room.advanceTurnDeclarar('a')
    expect(room.state.reservedMainPot).toBe(400_000)
    for(const actor of actors.slice(1)) {
      actor.totalMainBet+=100_000
      actor.chips-=100_000
      actor.hasActed=true
    }
    room.state.pot=1_200_000
    await close()
    const main=['usuario-a',385_000,15_000]
    const side=tie?[['usuario-b',395_000,5_000],['usuario-c',395_000,5_000]]:[['usuario-b',775_000,25_000]]
    expect(db.awardPot.mock.calls.map(call=>call.slice(0,3))).toEqual([main,...side])
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(room.state.lateralAwards.reduce((n,row)=>n+row.payout+row.rake,0)).toBe(1_200_000)
  })

  it('una subida sin respuesta devuelve solo el exceso lateral y mantiene reservado el principal',async()=>{
    open()
    Object.assign(actors[1],{totalMainBet:400_000,chips:600_000,roundBet:100_000})
    room.state.pot=800_000
    db.refundPlayer.mockResolvedValue({success:true})
    expect(await room.refundUncalledBet()).toBe(100_000)
    expect(room.state.reservedMainPot).toBe(300_000)
    expect(actors[1]).toMatchObject({totalMainBet:300_000,chips:700_000,roundBet:0})
    expect(room.state.pot).toBe(700_000)
    expect(db.refundPlayer).toHaveBeenCalledExactlyOnceWith('usuario-b',100_000,'partida',
      expect.objectContaining({requireReceipt:true}))
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.state.phase).toBe('GUERRA_LATERAL')
    expect(room.pendingShowdownData).toBeNull()
  })

  it('valida el lateral al volver del último pago por cartas que cambiaron tras los recibos',async()=>{
    open()
    Object.assign(room,{recoveryGameSessionReady:true})
    db.awardPot.mockResolvedValue({success:true})
    const confirm=payments.confirmInterimAwards.bind(payments)
    vi.spyOn(payments,'confirmInterimAwards').mockImplementation(async(plan,resolve)=>{
      const paid=await confirm(plan,resolve)
      actors[2].cards=''
      return paid
    })
    await close()
    expect(db.awardPot).toHaveBeenCalledTimes(2)
    expect(db.finishGameSession).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({metadata:{
      confirmed:['h2-partida-principal-usuario-a','h2-partida-lateral-usuario-b'],unconfirmed:null,notSent:[],
    }}))
    expect(actors.map(p=>p.chips)).toEqual([0,700_000,700_000])
    expectUnpublished()
  })

  it.each(['reserva','pique','rival','inactivo','partida','descarte','cartas'])(
    'no publica un plan que perdió vigencia al recibir el último pago por %s',async change=>{
      open()
      const started=deferred<void>()
      Object.assign(room,{recoveryGameSessionReady:true})
      const last=deferred<{success:true}>()
      db.awardPot.mockResolvedValueOnce({success:true}).mockImplementationOnce(()=>{
        started.resolve()
        return last.promise
      })
      const work=close()
      await started.promise
      if(change==='cartas') actors[2].cards=''
      if(change==='reserva') room.state.reservedMainPot++
      if(change==='pique') room.state.piquePot=1
      if(change==='rival') room.state.players.delete('c')
      if(change==='inactivo') actors[2].isWaiting=true
      if(change==='partida') room.currentGameId='otra'
      if(change==='descarte') Object.assign(room,{roomDisposed:true})
      last.resolve({success:true})
      await work
      expect(db.finishGameSession).not.toHaveBeenCalled()
      if(change==='cartas') expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({metadata:{
        confirmed:['h2-partida-principal-usuario-a','h2-partida-lateral-usuario-b'],unconfirmed:null,notSent:[],
      }}))
      expect(db.awardPot).toHaveBeenCalledTimes(2)
      expect(room.financialReviewLocked).toBe(change!=='partida' && change!=='descarte')
      expect(actors.map(p=>p.chips)).toEqual([0,700_000,700_000])
      expectUnpublished()
    },
  )

  it.each(['a','b','c'])('recupera al titular %s sin repetir un premio durante el guardado', async id=>{
    open()
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    const saved=deferred<boolean>()
    vi.mocked(room.persistRecoveryCheckpoint).mockReturnValueOnce(saved.promise)
    const work=close()
    const original=room.state.players.get(id)!
    original.connected=false
    await room.onJoin(client('otra'),{userId:original.supabaseUserId,nickname:original.nickname,chips:original.chips})
    expect(room.state.players.has(id)).toBe(false)
    saved.resolve(true)
    await work
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(db.awardPot.mock.calls.map(call=>call[0])).toEqual(['usuario-a','usuario-b'])
    expect(['a','b','c'].map(k=>room.state.players.get(k===id?'otra':k)?.chips)).toEqual([290_000,1_090_000,700_000])
    expect(actors.find(p=>p.id===id)?.chips).toBe(id==='a'?0:700_000)
    expect(db.saveReplay).toHaveBeenCalledOnce()
  })

  it.each(['retirada','otra identidad','ausente','doble','apuesta','aporte','saldo','cartas','resto','declaración','turno','decisión'])(
    'rechaza una sustitución de transporte incompatible por %s',change=>{
      open()
      const previous=actors[1]
      const next:Player=Object.assign(new Player(),{id:'nueva',supabaseUserId:'usuario-b',chips:700_000,
        cards:previous.cards,totalMainBet:300_000,declaredJuego:false,hasActed:true,connected:true})
      if(change!=='doble') room.state.players.delete('b')
      if(change==='retirada') next.isFolded=true
      if(change==='otra identidad') next.supabaseUserId='otro'
      if(change==='apuesta') next.roundBet++
      if(change==='aporte') next.totalMainBet++
      if(change==='saldo') next.chips++
      if(change==='cartas') next.cards=''
      if(change==='resto') next.isAllIn=true
      if(change==='declaración') next.declaredJuego=true
      if(change==='turno') next.hasActed=false
      if(change==='decisión') next.declinedGuerraJuegoBet=true
      if(change!=='ausente') room.state.players.set('nueva',next)
      expect(room.resolveDeclarationLateralPlayer(previous)).toBeUndefined()
      expect(db.awardPot).not.toHaveBeenCalled()
    },
  )

  it.each(['partida','pozo','titular','aporte','cartas','bloqueo','fase','escritura rechazada','recuperación','descarte'])(
    'si cambia %s mientras guarda el plan no envía ningún premio',async change=>{
      open()
      const saved=deferred<boolean>()
      vi.mocked(room.persistRecoveryCheckpoint).mockReturnValueOnce(saved.promise)
      const work=close()
      expect(room.hasPendingApuesta4Credit('usuario-a')).toBe(true)
      if(change==='partida') room.currentGameId='otra'
      if(change==='pozo') room.state.pot++
      if(change==='titular') actors[1].supabaseUserId='otro'
      if(change==='aporte') actors[0].totalMainBet++
      if(change==='cartas') actors[2].cards='1-E,2-E,3-E,4-E'
      if(change==='bloqueo') room.financialReviewLocked=true
      if(change==='fase') room.state.phase='LOBBY'
      if(change==='recuperación') room.recoveryLocked=true
      if(change==='descarte') Object.assign(room,{roomDisposed:true})
      saved.resolve(change!=='escritura rechazada')
      await work
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(actors.map(p=>p.chips)).toEqual([0,700_000,700_000])
      if(change==='partida' || change==='descarte') expect(alert.recoveryManualReview).not.toHaveBeenCalled()
      else expect(room.financialReviewLocked).toBe(true)
      expectUnpublished()
    },
  )

  it.each(['pozo','cartas del rival','mano','identidad','aporte','saldo','decisión','participación','declaración'])(
    'no continúa con el segundo pago si se altera %s tras confirmar el principal',async change=>{
      open()
      const ack=deferred<{success:true}>()
      const started=deferred<void>()
      db.awardPot.mockImplementationOnce(()=>{started.resolve();return ack.promise})
      const work=close()
      await started.promise
      if(change==='pozo') room.state.pot++
      if(change==='cartas del rival') actors[2].cards='1-E,2-E,3-E,4-E'
      if(change==='mano') room.state.activeManoId='c'
      if(change==='identidad') actors[1].supabaseUserId='usuario-c'
      if(change==='aporte') actors[1].totalMainBet--
      if(change==='saldo') actors[1].chips++
      if(change==='decisión') actors[1].declinedGuerraJuegoBet=true
      if(change==='participación') actors[2].hasActed=false
      if(change==='declaración') actors[0].declaredJuego=false
      const balances=actors.map(p=>p.chips)
      ack.resolve({success:true})
      await work
      expect(db.awardPot).toHaveBeenCalledOnce()
      expect(room.financialReviewLocked).toBe(true)
      expect(actors.map(p=>p.chips)).toEqual(balances)
      expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({metadata:{
        confirmed:['h2-partida-principal-usuario-a'],unconfirmed:null,notSent:['h2-partida-lateral-usuario-b'],
      }}))
      expectUnpublished()
    },
  )
})

describe('Inicio de mano y confirmaciones atrasadas',()=>{
  beforeEach(()=>{
    vi.useFakeTimers()
    room.state.isFirstGame=false
    room.state.minPique=100
    vi.spyOn(room,'startPhase2Pique').mockImplementation(async()=>{room.state.phase='BARAJANDO'})
    vi.spyOn(room,'persistRecoveryCheckpoint').mockResolvedValue(true)
  })

  const creation=()=>(room as unknown as {recoveryGameCreation:Promise<void>}).recoveryGameCreation

  it.each(['otra mano','sala desechada','bloqueo financiero','recuperación'])(
    'descarta la confirmación de una apertura al pasar a %s',async change=>{
      const ack=deferred<boolean>()
      db.createGameSession.mockReturnValueOnce(ack.promise)
      room.startNewGame()
      const pending=creation()
      vi.mocked(room.persistRecoveryCheckpoint).mockClear()
      if(change==='otra mano') room.currentGameId='siguiente'
      if(change==='sala desechada') Object.assign(room,{roomDisposed:true})
      if(change==='bloqueo financiero') room.financialReviewLocked=true
      if(change==='recuperación') room.recoveryLocked=true
      ack.resolve(true)
      await pending
      expect(room.persistRecoveryCheckpoint).not.toHaveBeenCalled()
      expect(db.recordBet).not.toHaveBeenCalled()
      expect(db.createGameSession).toHaveBeenCalledOnce()
    },
  )

  it.each([true,false])('el reparto espera al alta durante el barajado, primera mano=%s',async first=>{
    vi.mocked(room.startPhase2Pique).mockRestore()
    const clock=vi.spyOn(room.clock,'setTimeout')
    const ack=deferred<boolean>()
    db.createGameSession.mockReturnValueOnce(ack.promise)
    room.state.isFirstGame=first
    room.references={room:'SAL-8',game:'MAN-1'}
    room.startNewGame()
    expect(room.references.game).toBeUndefined()
    if(first) clock.mock.calls.find(([,delay])=>delay===5000)![0]()
    expect(room.state.phase).toBe('BARAJANDO')
    const deal=clock.mock.calls.find(([,delay])=>delay===12000)![0]()
    expect(room.state.phase).toBe('BARAJANDO')
    expect(db.recordBet).not.toHaveBeenCalled()
    ack.resolve(true)
    await deal
    expect(room.state.phase).toBe(first?'SORTEO_MANO':'PIQUE_DEAL')
    expect(db.createGameSession).toHaveBeenCalledOnce()
  })

  it.each(['transporte','rechazo','demora'])('no reparte ante un fallo de apertura por %s',async cause=>{
    vi.mocked(room.startPhase2Pique).mockRestore()
    const clock=vi.spyOn(room.clock,'setTimeout')
    const ack=deferred<boolean>()
    if(cause==='transporte') db.createGameSession.mockRejectedValueOnce(Error('sin conexión'))
    if(cause==='rechazo') db.createGameSession.mockResolvedValueOnce(false)
    if(cause==='demora') db.createGameSession.mockReturnValueOnce(ack.promise)
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
    room.startNewGame()
    vi.mocked(room.persistRecoveryCheckpoint).mockClear()
    const pending=creation()
    const deal=clock.mock.calls.find(([,delay])=>delay===12000)![0]()
    if(cause==='demora'){
      await vi.advanceTimersByTimeAsync(15000)
      ack.resolve(true)
    }
    await pending
    await deal
    expect(room.state.phase).toBe('LOBBY')
    expect(actors.every(p=>!p.isReady && !p.cards && !p.cardCount)).toBe(true)
    expect(room.persistRecoveryCheckpoint).not.toHaveBeenCalled()
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith(room.currentGameId,room.roomId)
  })

  it('un rechazo después de salir de la fase no cancela la ronda actual',async()=>{
    const ack=deferred<boolean>()
    db.createGameSession.mockReturnValueOnce(ack.promise)
    room.startNewGame()
    room.state.phase='SHOWDOWN'
    ack.resolve(false)
    await creation()
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(alert.recoveryManualReview).not.toHaveBeenCalled()
    expect(room.canDealOpening).toBe(false)
  })

  it('termina la introducción sin crear una operación contable si aún no hubo reparto',async()=>{
    room.state.isFirstGame=true
    room.startNewGame()
    expect(room.state.phase).toBe('STARTING')
    expect(await room.cancelActiveHand(null,'fin')).toBe(true)
    expect(room.state.phase).toBe('LOBBY')
    expect(room.state.isFirstGame).toBe(true)
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(db.createGameSession).not.toHaveBeenCalled()
  })

  it('un alta puntual libera el reparto sin dejar una segunda espera',async()=>{
    vi.mocked(room.startPhase2Pique).mockRestore()
    const clock=vi.spyOn(room.clock,'setTimeout')
    db.createGameSession.mockResolvedValueOnce(true)
    room.startNewGame()
    await creation()
    expect(room.pendingGameCreation).toBeUndefined()
    await clock.mock.calls.find(([,delay])=>delay===12000)![0]()
    expect(room.state.phase).toBe('PIQUE_DEAL')
    expect(db.createGameSession).toHaveBeenCalledOnce()
  })

  it.each(['cartas','reveladas','contador','apuesta','aporte','descarte','transferencia','pique','ronda','sala libre'])(
    'no cancela un sorteo como limpio con estado de %s',async condition=>{
      room.state.phase='STARTING'
      room.state.isFirstGame=true
      vi.spyOn(room,'startPhase1Sorteo').mockImplementation(()=>{})
      room.startNewGame()
      if(condition!=='sala libre') registerDeal(room,'STARTING',actors)
      if(condition==='cartas') actors[2].cards='1-O'
      if(condition==='reveladas') actors[2].revealedCards='1-O'
      if(condition==='contador') actors[2].cardCount=1
      if(condition==='apuesta') actors[2].roundBet=1
      if(condition==='aporte') actors[2].totalMainBet=1
      if(condition==='descarte') actors[2].pendingDiscardCards.push('1-O')
      if(condition==='transferencia') room.transfersInFlight=1
      if(condition==='pique') room.state.piquePot=1
      if(condition==='ronda') room.state.currentMaxBet=1
      expect(await room.cancelActiveHand(null,'fin')).toBe(false)
      expect(room.state.phase).toBe('STARTING')
      expect(db.cancelActiveHand).not.toHaveBeenCalled()
      expect(db.refundPlayer).not.toHaveBeenCalled()
    },
  )

  it('usa la mesa predeterminada y guarda el control al confirmar la mano actual',async()=>{
    db.createGameSession.mockResolvedValue(true)
    room.startNewGame()
    vi.mocked(room.persistRecoveryCheckpoint).mockClear()
    await creation()
    expect(db.createGameSession).toHaveBeenCalledExactlyOnceWith(room.currentGameId,'Mesa VIP')
    expect(room.persistRecoveryCheckpoint).toHaveBeenCalledOnce()
  })
})


describe('Aportes durante la validación de juego',()=>{
  type Calls = {playerId:string; amount:number}[]
  const collect = (calls:Calls) => (room as unknown as {
    collectValidationCallerContributions(rows:Calls):Promise<Map<string,number>|null>
  }).collectValidationCallerContributions(calls)
  const calls = [{playerId:'a',amount:300},{playerId:'b',amount:400}]

  beforeEach(()=>{
    room.state.phase='JUEGO_VALIDACION'
    room.state.minPique=100
    room.state.activeManoId='a'
    room.juegoValidationPendingIds=new Set(['a','b'])
    db.recordBet.mockResolvedValue({success:true})
  })

  it.each(['pausa','finanzas','recuperación','libre'])('procesa solo la primera intención válida con la mesa en estado %s',mode=>{
    room.state.adminPaused=mode==='pausa'
    room.financialReviewLocked=mode==='finanzas'
    room.recoveryLocked=mode==='recuperación'
    const actor=room.clientMap.get('a')!
    send('juego-validation-response',actor,{action:'call',amount:99})
    expect(room.juegoValidationResponses.size).toBe(0)
    send('juego-validation-response',actor,{action:'call',amount:100})
    send('juego-validation-response',actor,{action:'call',amount:200})
    if(mode==='libre'){
      expect(room.juegoValidationResponses.get('a')).toEqual({action:'call',amount:100,userId:'usuario-a'})
      expect([...room.juegoValidationPendingIds]).toEqual(['b'])
    } else {
      expect(room.juegoValidationResponses.size).toBe(0)
      expect(room.juegoValidationPendingIds.size).toBe(2)
    }
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it.each(['ausente','vacío'])('no acepta una intención de validación con el titular %s',condition=>{
    if(condition==='ausente') room.state.players.delete('a')
    else actors[0].supabaseUserId=' '
    send('juego-validation-response',room.clientMap.get('a')!,{action:'pass'})
    expect(room.juegoValidationResponses.size).toBe(0)
    expect([...room.juegoValidationPendingIds]).toEqual(['a','b'])
  })

  it('impide que una respuesta previa cobre al sustituto al llegar la última',()=>{
    send('juego-validation-response',room.clientMap.get('a')!,{action:'call',amount:200})
    expect([...room.juegoValidationPendingIds]).toEqual(['b'])
    actors[0].supabaseUserId='sustituto'
    send('juego-validation-response',room.clientMap.get('b')!,{action:'pass'})
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.pot).toBe(0)
    expect(actors[0].chips).toBe(1200)
  })

  it.each(['saldo agotado','rechazo','sesión ausente'])('continúa al descarte sin inventar aportes por %s',async cause=>{
    const discard=vi.spyOn(room,'startPhaseDescarte').mockImplementation(()=>{})
    if(cause==='saldo agotado') actors[0].chips=0
    if(cause==='sesión ausente') room.state.players.delete('a')
    if(cause==='rechazo') db.recordBet.mockResolvedValueOnce({success:false,isBalanceError:true})
    room.juegoValidationResponses.set('a',{action:'call',amount:300})
    room.resolveJuegoValidation(actors,[])
    await vi.waitFor(()=>expect(discard).toHaveBeenCalledOnce())
    expect(db.recordBet).toHaveBeenCalledTimes(cause==='rechazo'?1:0)
    expect(room.state.pot).toBe(0)
    expect(actors[0].totalMainBet).toBe(0)
    expect(room.financialReviewLocked).toBe(false)
  })

  it.each(['sin titular','blanco','fracción','importe negativo','NaN','infinito','fracción superior'])('rechaza el aporte sin enviarlo por %s',async reason=>{
    if(reason==='sin titular') actors[0].supabaseUserId=''
    if(reason==='blanco') actors[0].supabaseUserId=' '
    const amount=reason==='infinito'?Infinity:reason==='fracción superior'?1200.5:reason==='fracción'?200.5:reason==='importe negativo'?-1:reason==='NaN'?NaN:300
    expect(await collect([{playerId:'a',amount}])).toBeNull()
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(actors[0].chips).toBe(1200)
    expect(room.state.pot).toBe(0)
  })

  it.each(['relevo ajeno','cliente ausente'])('no dirige un rechazo a un tercero por %s',async change=>{
    const ack=deferred<{success:false}>()
    db.recordBet.mockReturnValueOnce(ack.promise)
    const old=room.clientMap.get('a')!
    const other=client('a')
    const pending=collect(calls)
    if(change==='relevo ajeno'){
      actors[0].supabaseUserId='otro'
      room.clientMap.set('a',other)
    }else room.clientMap.delete('a')
    ack.resolve({success:false})
    expect(await pending).toEqual(new Map([['b',400]]))
    expect(old.send).not.toHaveBeenCalled()
    expect(other.send).not.toHaveBeenCalled()
    expect(actors.map(p=>p.chips)).toEqual([1200,800,1200])
    expect(room.state.pot).toBe(400)
  })

  it('no continúa con el siguiente aporte si llega un rechazo en otra fase',async()=>{
    const ack=deferred<{success:false}>()
    db.recordBet.mockReturnValueOnce(ack.promise)
    const pending=collect(calls)
    room.state.phase='DESCARTE'
    ack.resolve({success:false})
    expect(await pending).toBeNull()
    expect(db.recordBet).toHaveBeenCalledOnce()
    expect(room.state.pot).toBe(0)
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  })

  it.each(['transporte','recibo nulo','resultado textual','incierto','revisión'])(
    'retiene la ronda sin cobrar al siguiente ante %s',async reason=>{
      if(reason==='transporte') db.recordBet.mockRejectedValueOnce(Error('sin conexión'))
      if(reason==='recibo nulo') db.recordBet.mockResolvedValueOnce(null)
      if(reason==='resultado textual') db.recordBet.mockResolvedValueOnce({success:'false'})
      if(reason==='incierto') db.recordBet.mockResolvedValueOnce({success:false,uncertain:true})
      if(reason==='revisión') db.recordBet.mockResolvedValueOnce({success:true,requiresReview:true})
      alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
      expect(await collect(calls)).toBeNull()
      expect(room.financialReviewLocked).toBe(true)
      expect(payments.ledgerWritesInFlight).toBe(0)
      expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
      expect(room.state.pot).toBe(0)
      expect(db.recordBet).toHaveBeenCalledOnce()
    },
  )

  it.each(['titular','saldo','fase','bloqueo','partida','descarte','cancelación','pozo'])(
    'no descuenta de un estado incompatible tras cambiar %s',async reason=>{
      const ack=deferred<{success:true}>()
      db.recordBet.mockReturnValueOnce(ack.promise)
      const pending=collect(calls)
      if(reason==='titular') actors[0].supabaseUserId='otro'
      if(reason==='saldo') actors[0].chips--
      if(reason==='fase') room.state.phase='DESCARTE'
      if(reason==='bloqueo') room.financialReviewLocked=true
      if(reason==='partida') room.currentGameId='siguiente'
      if(reason==='descarte') Object.assign(room,{roomDisposed:true})
      if(reason==='cancelación') Object.assign(room,{pendingHandCancellation:{gameId:'partida'}})
      if(reason==='pozo') room.state.pot++
      const pot=room.state.pot
      const balances=actors.map(p=>p.chips)
      ack.resolve({success:true})
      expect(await pending).toBeNull()
      expect(actors.map(p=>p.chips)).toEqual(balances)
      expect(room.state.pot).toBe(pot)
      expect(db.recordBet).toHaveBeenCalledOnce()
      expect(payments.ledgerWritesInFlight).toBe(0)
      expect(room.financialReviewLocked).toBe(!['partida','descarte','cancelación'].includes(reason))
    },
  )

  it.each(['relevo','identidad cambiada','desaparición'])(
    'al esperar al primer jugador protege el asiento del segundo por %s',async reason=>{
      const ack=deferred<{success:true}>()
      db.recordBet.mockReturnValueOnce(ack.promise)
      const pending=collect(calls)
      if(reason==='desaparición') room.state.players.delete('b')
      if(reason==='identidad cambiada') actors[1].supabaseUserId='otro'
      if(reason==='relevo'){
        db.checkTableAccess.mockResolvedValue({blocked:false})
        db.upsertTableSeats.mockResolvedValue(true)
        db.renewTableSeats.mockResolvedValue(true)
        db.getExternalWalletMovements.mockResolvedValue([])
        actors[1].connected=false
        await room.onJoin(client('otra'),{userId:'usuario-b',nickname:'Jugador b',chips:1200})
      }
      ack.resolve({success:true})
      const result=await pending
      expect(actors[0].chips).toBe(900)
      expect(actors[1].chips).toBe(1200)
      if(reason==='relevo'){
        expect(result).toEqual(new Map([['a',300],['otra',400]]))
        expect(room.state.players.get('otra')?.chips).toBe(800)
        expect(room.state.pot).toBe(700)
        expect(db.recordBet.mock.calls.map(c=>c[0])).toEqual(['usuario-a','usuario-b'])
        expect(room.state.highestBetPlayerId).toBe('otra')
      }else{
        expect(result).toBeNull()
        expect(db.recordBet).toHaveBeenCalledOnce()
        expect(room.financialReviewLocked).toBe(true)
        expect(room.state.pot).toBe(300)
      }
    },
  )
})


describe('Guardas de cierre, desconexión y límites del pozo',()=>{
  it('con todos en gracia al empezar las apuestas congela el turno sin adelantar la mano',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.turnPlayerId='a'
    room.startTurnTimer()
    const timer=room.turnTimer
    actors.forEach(p=>{p.connected=false})
    const next=vi.fn()
    await room.advanceTurnBetting('a',next)
    expect(room.state.turnPlayerId).toBe('')
    expect(timer.active).toBe(false)
    expect(next).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['APUESTA_4_CARTAS','GUERRA','CANTICOS'])('bloquea un pozo sin participantes en %s',async phase=>{
    room.state.phase=phase
    actors.forEach(p=>{p.isFolded=true})
    room.state.piquePot=100
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
    await room.advanceTurnBetting()
    expect(room.state.piquePot).toBe(100)
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.recoveryManualReview).toHaveBeenCalledOnce()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['sin destinatario','rake superior','aporte excesivo','fuera del ledger'])(
    'rechaza el cierre de cuatro cartas por %s antes del primer movimiento',async reason=>{
      room.state.phase='APUESTA_4_CARTAS'
      room.state.piquePot=reason==='rake superior'?99:reason==='fuera del ledger'?2_147_483_648:300
      if(reason==='aporte excesivo') room.piqueStaked.set('a',301)
      const untouched=room.state.piquePot
      alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
      await room.finishApuesta4WithoutOpponents(reason==='sin destinatario'?[]:[actors[0]],'cierre',true)
      expect(room.financialReviewLocked).toBe(true)
      expect(room.state.piquePot).toBe(untouched)
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(actors[0].chips).toBe(1200)
      expect(room.pendingShowdownData).toBeNull()
    },
  )

  it('un plan de showdown no se acredita si un ganador ya no tiene asiento',async()=>{
    room.state.phase='SHOWDOWN_WAIT'
    room.state.pot=500
    await room.settleMainShowdown({
      overallWinnerId:'a',activePlayers:actors,totalPayout:400,totalRake:100,
      potWinners:[
        {winnerId:'a',potAmount:250,payout:200,rake:50},
        {winnerId:'ausente',potAmount:250,payout:200,rake:50},
      ],
    },'empate')
    expect(room.financialReviewLocked).toBe(true)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.pendingShowdownData).toBeNull()
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  })

  it.each([0,99,100,101])('solo considera resto implícito al desconectado con apuesta parcial de %i',amount=>{
    room.state.currentMaxBet=100
    Object.assign(actors[0],{roundBet:amount,connected:false})
    Object.assign(actors[1],{roundBet:99,connected:true})
    Object.assign(actors[2],{roundBet:99,connected:false,isFolded:true})
    room.markDisconnectedAsImplicitAllIn()
    expect(actors.map(p=>p.isAllIn)).toEqual([amount===99,false,false])
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  })

  it.each(['sin saldo','ausente','aporte fraccionario','sin titular'])('no redistribuye una devolución de pique inconsistente por %s',reason=>{
    room.state.phase='PIQUE'
    room.state.piquePot=300
    room.piqueContributions.set('a',reason==='sin saldo'?0:300)
    if(reason==='ausente') room.state.players.delete('a')
    if(reason==='aporte fraccionario') room.piqueContributions.set('b',0.5)
    if(reason==='sin titular') actors[0].supabaseUserId=''
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
    room.refundAllActiveBets()
    expect(room.state.piquePot).toBe(300)
    expect(room.financialReviewLocked).toBe(true)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('al vencer la revelación forzada entrega el pozo al titular una sola vez',()=>{
    room.state.phase='SHOWDOWN'
    room.forcedShowdownRevealWinnerId='b'
    const award=vi.spyOn(room,'awardPot').mockImplementation(()=>{})
    room.startShowdownAutoTimer()
    const timer=room.showdownAutoTimer
    timer.tick(29_999)
    expect(award).not.toHaveBeenCalled()
    timer.tick(1)
    expect(award).toHaveBeenCalledExactlyOnceWith('b')
    expect(room.forcedShowdownRevealWinnerId).toBe('')
  })
})


describe('Administración y conciliación al interrumpir una mano',()=>{
  it.each(['ledgerWritesInFlight','piqueSettlementInFlight','closingRefundInFlight'])(
    'rechaza la pausa durante %s y permite reintentar fuera de la escritura',async key=>{
      room.state.phase='PIQUE'
      Object.assign(room,{[key]:1})
      expect(await room.adminControl('partida','pause')).toBe(false)
      expect(room.state.adminPaused).toBe(false)
      Object.assign(room,{[key]:0})
      expect(await room.adminControl('partida','pause')).toBe(true)
      expect(room.state.adminPaused).toBe(true)
    },
  )

  it('mantiene el resultado incierto aunque se pierda el transporte al cancelar',async()=>{
    room.state.phase='PIQUE'
    db.cancelActiveHand.mockRejectedValueOnce(Error('cancelación interrumpida'))
    expect(await room.adminControlWithReceipt('partida','close',undefined,'orden')).toBe('unconfirmed')
    expect(db.finishRoomCommand).toHaveBeenCalledExactlyOnceWith('orden','unconfirmed')
    expect(room.hasPendingHandCancellation()).toBe(true)
    expect(room.financialReviewLocked).toBe(true)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('propaga la interrupción anterior a cualquier recibo y libera el control',async()=>{
    room.state.phase='LOBBY'
    const disconnect=vi.spyOn(room,'disconnect').mockRejectedValueOnce(Error('sin transporte')).mockResolvedValue(undefined)
    await expect(room.adminControl(room.adminHandId,'close')).rejects.toThrow('sin transporte')
    expect(await room.adminControl(room.adminHandId,'close')).toBe(true)
    expect(disconnect).toHaveBeenCalledTimes(2)
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
  })

  it.each(['partida','descarte'])('ignora el acuse de cierre ya pagado tras cambiar %s',async change=>{
    room.state.phase='SHOWDOWN'
    Object.assign(room,{earlyAwardsPublished:true,recoveryGameSessionReady:true})
    const ack=deferred<boolean>()
    db.finishGameSession.mockReturnValueOnce(ack.promise)
    const pending=room.adminControl('partida','close')
    if(change==='partida') room.currentGameId='siguiente'
    else Object.assign(room,{roomDisposed:true})
    ack.resolve(true)
    expect(await pending).toBe('unconfirmed')
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
  })

  it.each(['closingRefundInFlight','closingAwardsInFlight'])('la cancelación no interfiere con %s',async key=>{
    room.state.phase='PIQUE'
    Object.assign(room,{[key]:true})
    expect(await room.cancelActiveHand(null,'fin')).toBe(false)
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.hasPendingHandCancellation()).toBe(false)
  })

  it.each(['cancelación','limpieza','cierre','devolución','premio','abandono'])(
    'no deshace un principal reservado durante %s',async action=>{
      room.state.phase='GUERRA_LATERAL'
      room.state.pot=700_000
      room.state.reservedMainPot=300_000
      Object.assign(room,{declarationLateral:{principalUserId:'usuario-a',gameId:'partida',settled:false}})
      alert.recoveryManualReview.mockRejectedValueOnce(Error('canal caído'))
      if(action==='cancelación') expect(await room.cancelActiveHand(null,'cierre')).toBe(false)
      if(action==='limpieza') room.cleanupRound()
      if(action==='cierre') room.endHandEarly()
      if(action==='devolución') await room.refundAllActiveBets()
      if(action==='premio') await room.awardPot('a')
      if(action==='abandono') room.endHandEarlyAfterFoldOut()
      expect(room.financialReviewLocked).toBe(true)
      expect(room.state.pot).toBe(700_000)
      expect(room.state.reservedMainPot).toBe(300_000)
      expect(db.cancelActiveHand).not.toHaveBeenCalled()
      expect(db.refundPlayer).not.toHaveBeenCalled()
      expect(db.awardPot).not.toHaveBeenCalled()
    },
  )

  it('no borra el comprobante pendiente al reiniciar durante una liquidación de pique',()=>{
    room.state.phase='PIQUE'
    room.state.piquePot=500
    Object.assign(room,{pendingPiqueSettlement:{operationId:'en-curso'}})
    room.resetRoomState()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.pendingPiqueSettlement?.operationId).toBe('en-curso')
    expect(room.state.piquePot).toBe(500)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['antes','después'])('el descarte %s de enviar la cancelación no aplica saldos',async step=>{
    room.state.phase='PIQUE'
    const started=deferred<void>()
    const ack=deferred<{status:string;balances:{userId:string;balanceCents:number;sequence:number}[]}>()
    db.cancelActiveHand.mockImplementationOnce(()=>{started.resolve();return ack.promise})
    const run=room.cancelActiveHand(null,'cierre')
    if(step==='después') await started.promise
    Object.assign(room,{roomDisposed:true})
    ack.resolve({status:'cancelled',balances:[{userId:'usuario-a',balanceCents:800,sequence:10}]})
    expect(await run).toBe(false)
    expect(db.cancelActiveHand).toHaveBeenCalledTimes(step==='después'?1:0)
    expect(actors[0].chips).toBe(1200)
    expect(room.state.phase).toBe('PIQUE')
  })

  it('conserva la orden para el titular que cambió de sesión durante la espera',async()=>{
    room.state.phase='PIQUE'
    const gate=deferred<void>()
    Object.assign(room,{actionQueue:gate.promise})
    db.cancelActiveHand.mockResolvedValueOnce({status:'uncertain'})
    const pending=room.cancelActiveHand('b','moderación')
    room.state.players.delete('b')
    room.state.players.set('otra',Object.assign(new Player(),{id:'otra',supabaseUserId:'usuario-b'}))
    gate.resolve()
    expect(await pending).toBe(false)
    expect(db.cancelActiveHand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      gameId:'partida',offenderUserId:'usuario-b',reason:'moderación',
    }))
    expect(room.hasPendingHandCancellation()).toBe(true)
    expect(room.financialReviewLocked).toBe(true)
  })

  it.each(['','  '])('no convierte una sanción sin titular en un cierre general (%j)',async id=>{
    room.state.phase='PIQUE'
    actors[1].supabaseUserId=id
    db.cancelActiveHand.mockResolvedValue({status:'cancelled',balances:[]})
    expect(await room.cancelActiveHand('b','sanción')).toBe(false)
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.hasPendingHandCancellation()).toBe(false)
    expect(room.state.phase).toBe('PIQUE')
  })

  it('la cancelación no se redirige al nuevo titular al esperar una acción anterior',async()=>{
    room.state.phase='PIQUE'
    const gate=deferred<void>()
    Object.assign(room,{actionQueue:gate.promise})
    db.cancelActiveHand.mockResolvedValueOnce({status:'uncertain'})
    const pending=room.cancelActiveHand('b','moderación')
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    actors[1].supabaseUserId='otro'
    gate.resolve()
    expect(await pending).toBe(false)
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })
})

describe('Conciliación de los premios del pique de cuatro cartas',()=>{
  const pay=(ids=['a','b'])=>(room as unknown as {
    payApuesta4Pique(winners:string[]):Promise<boolean>
  }).payApuesta4Pique(ids)

  beforeEach(()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.piquePot=1001
    db.awardPot.mockResolvedValue({success:true})
  })

  it.each(['','  '])('no autoriza un crédito directo sin titular (%j)',async user=>{
    actors[0].supabaseUserId=user
    const apply=vi.fn()
    expect(await payments.confirmPotAward(actors[0],100,0,'solo',apply)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
  })

  it.each(['','  '])('detiene todo el cierre antes del primer premio si falta un titular (%j)',async user=>{
    actors[1].supabaseUserId=user
    const publish=vi.fn()
    await payments.runClosingAwards(actors.slice(0,2).map((player,i)=>({
      player,payout:500,rake:0,operationId:'parte-'+i,
    })),publish)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(payments.ledgerWritesInFlight).toBe(0)
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      metadata:{confirmed:[],unconfirmed:null,notSent:['parte-0','parte-1']},
    }))
  })

  it.each(['titular','saldo','pozo','cartas','retirado','asiento ausente','espera','aporte'])(
    'no confirma la segunda parte si cambia el estado de %s mientras paga la primera',async reason=>{
      const ack=deferred<{success:true}>()
      db.awardPot.mockReturnValueOnce(ack.promise)
      const task=pay()
      expect(db.awardPot).toHaveBeenCalledOnce()
      if(reason==='titular') actors[1].supabaseUserId='otro'
      if(reason==='saldo') actors[0].chips++
      if(reason==='pozo') room.state.piquePot++
      if(reason==='cartas') actors[1].cards='3-O'
      if(reason==='retirado') actors[1].isFolded=true
      if(reason==='asiento ausente') room.state.players.delete('b')
      if(reason==='espera') actors[0].isWaiting=true
      if(reason==='aporte') room.piqueStaked.set('a',25)
      ack.resolve({success:true})
      expect(await task).toBe(false)
      expect(db.awardPot).toHaveBeenCalledOnce()
      expect(room.state.piquePot).toBe(reason==='pozo'?1002:1001)
      expect(actors.map(p=>p.chips)).toEqual([reason==='saldo'?1201:1200,1200,1200])
      expect(room.financialReviewLocked).toBe(true)
      expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
        metadata:{confirmed:['pique-split-partida-a'],unconfirmed:null,notSent:['pique-split-partida-b']},
      }))
    },
  )

  it.each(['sin identidad','identidad repetida','ausente','inválido','negativo'])(
    'retiene el bote completo si un beneficiario es %s',async reason=>{
      if(reason==='sin identidad') actors[1].supabaseUserId=''
      if(reason==='identidad repetida') actors[1].supabaseUserId='usuario-a'
      if(reason==='ausente') room.state.players.delete('b')
      if(reason==='inválido') room.state.piquePot=1.5
      if(reason==='negativo') room.state.piquePot=-100
      expect(await pay()).toBe(false)
      expect(room.financialReviewLocked).toBe(true)
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    },
  )

  it('sin bote no intenta pagar ni cambia el estado de la mesa',async()=>{
    room.state.piquePot=0
    expect(await pay()).toBe(true)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(false)
  })

  it('conserva la centésima del primer asiento y publica solo tras el último acuse',async()=>{
    const ack=deferred<{success:true}>()
    db.awardPot.mockResolvedValueOnce({success:true}).mockReturnValueOnce(ack.promise)
    const task=pay()
    await vi.waitFor(()=>expect(db.awardPot).toHaveBeenCalledTimes(2))
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.state.piquePot).toBe(1001)
    ack.resolve({success:true})
    expect(await task).toBe(true)
    const entries=db.awardPot.mock.calls.map(([id,payout,rake])=>[id,payout,rake])
    expect(entries).toEqual([['usuario-a',451,50],['usuario-b',450,50]])
    expect(actors.map(p=>p.chips)).toEqual([1651,1650,1200])
    expect(room.state.piquePot).toBe(0)
    expect(await pay()).toBe(true)
    expect(db.awardPot).toHaveBeenCalledTimes(2)
  })

  it.each(['titular','saldo','principal','pique'])('no libera fichas de un premio individual al cambiar %s',async reason=>{
    const ack=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(ack.promise)
    const apply=vi.fn()
    const task=payments.confirmPotAward(actors[0],200,0,'solo',apply)
    if(reason==='titular') actors[0].supabaseUserId='otro'
    if(reason==='saldo') actors[0].chips--
    if(reason==='principal') room.state.pot++
    if(reason==='pique') room.state.piquePot++
    ack.resolve({success:true})
    expect(await task).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect((room as unknown as {apuesta4CreditsInFlight:Set<string>}).apuesta4CreditsInFlight.size).toBe(0)
  })

  it('el reclamante retirado del principal recupera su premio al volver con otra sesión',async()=>{
    room.state.phase='SHOWDOWN'
    actors[0].isFolded=true
    room.piqueStaked.set('a',300)
    const ack=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(ack.promise)
    const task=pay(['a'])
    expect(db.awardPot).toHaveBeenCalledOnce()
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    actors[0].connected=false
    await room.onJoin(client('nueva'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    ack.resolve({success:true})
    expect(await task).toBe(true)
    expect(actors[0].chips).toBe(1200)
    expect(room.state.players.get('nueva')?.chips).toBe(2101)
    expect(db.awardPot.mock.calls[0][5].operationId).toBe('pique-apuesta4-partida-a')
    expect(room.state.piquePot).toBe(0)
    expect(room.piqueStaked.size).toBe(0)
    expect(room.financialReviewLocked).toBe(false)
    expect(room.currentTimeline.at(-1)).toMatchObject({winner:'nueva',winners:['nueva']})
  })

  it.each(['antes','después'])('retiene el pique al perder el titular %s de confirmar la lista',async when=>{
    const original=payments.confirmInterimAwards.bind(payments)
    vi.spyOn(payments,'confirmInterimAwards').mockImplementation(async(plan,resolve)=>{
      if(when==='antes') actors[1].supabaseUserId='otro'
      const confirmed=await original(plan,resolve)
      if(when==='después') actors[1].supabaseUserId='otro'
      return confirmed
    })
    expect(await pay()).toBe(false)
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.piquePot).toBe(1001)
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    const ids=['pique-split-partida-a','pique-split-partida-b']
    expect(db.awardPot).toHaveBeenCalledTimes(when==='antes'?0:2)
    expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      metadata:{confirmed:when==='antes'?[]:ids,unconfirmed:null,notSent:when==='antes'?ids:[]},
    }))
  })

  it('con un único rival cobra una sola comisión al integrar el pique',async()=>{
    room.state.phase='SHOWDOWN'
    actors[1].isFolded=actors[2].isFolded=true
    actors[0].totalMainBet=300
    room.state.pot=300
    room.piqueStaked.set('a',100)
    await room.finishApuesta4WithoutOpponents([actors[0]],'único',true)
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',1201,100,'partida',undefined,{
      requireReceipt:true,operationId:'único-partida-a',
    })
    expect(room.state.lastAction).toBe('Jugador a gana el pozo')
    expect(actors[0].chips).toBe(2401)
    expect(room.piqueStaked.size).toBe(0)
    expect(room.state.pot).toBe(0)
    expect(room.state.piquePot).toBe(0)
  })

  it.each(['espera','retiro','reconexión'])('al devolver el principal verifica el asiento tras %s',async reason=>{
    room.state.phase='SHOWDOWN'
    room.state.piquePot=0
    room.state.pot=300
    actors[0].totalMainBet=300
    actors[1].isFolded=actors[2].isFolded=true
    const ack=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(ack.promise)
    const task=room.finishApuesta4WithoutOpponents([actors[0]],'devolución')
    expect(db.awardPot).toHaveBeenCalledOnce()
    if(reason==='espera') actors[0].isWaiting=true
    if(reason==='retiro') actors[0].isFolded=true
    if(reason==='reconexión'){
      db.checkTableAccess.mockResolvedValue({blocked:false})
      db.upsertTableSeats.mockResolvedValue(true)
      db.renewTableSeats.mockResolvedValue(true)
      db.getExternalWalletMovements.mockResolvedValue([])
      actors[0].connected=false
      await room.onJoin(client('nueva'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    }
    ack.resolve({success:true})
    await task
    expect(actors[0].chips).toBe(1200)
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',300,0,'partida',undefined,{
      requireReceipt:true,operationId:'devolución-partida-a',
    })
    if(reason==='reconexión'){
      expect(room.financialReviewLocked).toBe(false)
      expect(room.state.players.get('nueva')?.chips).toBe(1500)
      expect(room.state.pot).toBe(0)
    }else{
      expect(room.financialReviewLocked).toBe(true)
      expect(room.state.pot).toBe(300)
    }
  })

  it.each(['previa','durante el pago','reingreso'])(
    'no liquida el principal de un rival en gracia por desconexión %s',async when=>{
      room.state.phase='JUEGO_VALIDACION'
      room.state.activeManoId='b'
      room.state.pot=200
      actors[1].totalMainBet=actors[2].totalMainBet=100
      actors[0].cards='1-O,3-O,5-O,7-O'
      actors[2].connected=when==='durante el pago'
      room.juegoValidationResponses.set('a',{action:'claim-juego'})
      room.resolveJuegoValidation(actors,[actors[0]])
      expect(room.state.phase).toBe('SHOWDOWN')
      const ack=deferred<{success:true}>()
      db.awardPot.mockReturnValueOnce(ack.promise)
      const task=room.finalizeApuesta4PiqueShowdown()
      expect(db.awardPot).toHaveBeenCalledOnce()
      actors[2].connected=when==='reingreso'
      ack.resolve({success:true})
      await task
      expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',901,100,'partida',undefined,{
        requireReceipt:true,operationId:'pique-apuesta4-partida-a',
      })
      expect(room.financialReviewLocked).toBe(false)
      expect(room.state.phase).toBe('DESCARTE')
      expect(room.state.pot).toBe(200)
      expect(actors.map(p=>p.chips)).toEqual([2101,1200,1200])
      expect(actors.map(p=>p.totalMainBet)).toEqual([0,100,100])
    },
  )
})

describe('Devoluciones por origen al interrumpir la mesa',()=>{
  beforeEach(()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.pot=300
    actors[0].totalMainBet=300
    room.state.piquePot=200
    room.piqueContributions.set('b',200)
    db.refundPlayer.mockResolvedValue({success:true})
    alert.refundFailed.mockResolvedValue(undefined)
  })

  it.each(['cierre', 'desconexión', 'reinicio'])('cierra la partida persistida tras los dos recibos en %s',async path=>{
    Object.assign(room,{recoveryGameSessionReady:true})
    const ack=deferred<boolean>()
    db.finishGameSession.mockReturnValueOnce(ack.promise)
    const task=path==='cierre'?room.onDispose():path==='reinicio'?room.resetRoomState():room.refundAllActiveBets()
    await vi.waitFor(()=>expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida'))
    expect(db.refundPlayer).toHaveBeenCalledTimes(2)
    expect(db.refundPlayer.mock.invocationCallOrder[1]).toBeLessThan(db.finishGameSession.mock.invocationCallOrder[0])
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.state.phase).toBe('APUESTA_4_CARTAS')
    expect(room.refundAllActiveBets()).toBeUndefined()
    ack.resolve(true)
    await task
    expect(actors.map(p=>p.chips)).toEqual([1500,1400,1200])
    expect(room.state.pot).toBe(0)
    expect(room.state.piquePot).toBe(0)
    expect(room['recoveryGameSessionReady']).toBe(false)
    expect(room['closedGameId']).toBe('partida')
    expect(alert.recoveryManualReview).not.toHaveBeenCalled()
  })

  it.each(['rechazo', 'respuesta perdida', 'cambió la mano'])('no vuelve al lobby sin cierre confirmado tras devolver (%s)', async outcome=>{
    Object.assign(room,{recoveryGameSessionReady:true})
    db.finishGameSession.mockImplementationOnce(async()=>{
      if(outcome==='respuesta perdida') throw Error('sin acuse')
      if(outcome==='cambió la mano') room.currentGameId='siguiente'
      return outcome==='cambió la mano'
    })
    await room.refundAllActiveBets()
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(room.state.phase).toBe('APUESTA_4_CARTAS')
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.financialReviewLocked).toBe(outcome!=='cambió la mano')
    expect(room['closedGameId']).toBeUndefined()
    expect(db.refundPlayer).toHaveBeenCalledTimes(2)
  })

  it.each(['aporte distinto','revisión'])('no cierra si cambia la mano en el último recibo (%s)',async cause=>{
    Object.assign(room,{recoveryGameSessionReady:true})
    // Si se omitiera la revisión, la base aceptaría cerrar la partida.
    db.finishGameSession.mockResolvedValue(true)
    db.refundPlayer.mockResolvedValueOnce({success:true}).mockImplementationOnce(async()=>{
      if(cause==='revisión') room.financialReviewLocked=true
      else actors[0].totalMainBet++
      return {success:true}
    })
    await room.refundAllActiveBets()
    expect(db.refundPlayer).toHaveBeenCalledTimes(2)
    expect(db.finishGameSession).not.toHaveBeenCalled()
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.financialReviewLocked).toBe(true)
  })

  it('cierra el reparto sin apuestas al abandonar la sala y omite cualquier crédito',async()=>{
    room.state.pot=room.state.piquePot=actors[0].totalMainBet=0
    room.piqueContributions.clear()
    Object.assign(room,{recoveryGameSessionReady:true})
    db.finishGameSession.mockResolvedValueOnce(true)
    await room.onDispose()
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('deja en revisión el lote parcial de una partida real sin cerrarla',async()=>{
    Object.assign(room,{recoveryGameSessionReady:true})
    db.refundPlayer.mockResolvedValueOnce({success:true}).mockResolvedValueOnce({success:false})
    await room.onDispose()
    expect(db.finishGameSession).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
  })

  it.each(['duplicado','sin titular','aporte principal','aporte pique','otra partida','descarte','revisión'])(
    'no publica la devolución parcial si cambia %s durante el primer acuse',async change=>{
      const ack=deferred<{success:true}>()
      db.refundPlayer.mockReturnValueOnce(ack.promise)
      const work=room.refundAllActiveBets()
      expect(db.refundPlayer).toHaveBeenCalledOnce()
      expect(room.refundAllActiveBets()).toBeUndefined()
      if(change==='duplicado') actors[2].supabaseUserId='usuario-b'
      if(change==='sin titular') room.state.players.delete('b')
      if(change==='aporte principal') actors[0].totalMainBet++
      if(change==='aporte pique') room.piqueContributions.set('b',201)
      if(change==='otra partida') room.currentGameId='siguiente'
      if(change==='descarte') Object.assign(room,{roomDisposed:true})
      if(change==='revisión') room.financialReviewLocked=true
      ack.resolve({success:true})
      await work
      const both=change==='aporte principal'
      expect(db.refundPlayer).toHaveBeenCalledTimes(both?2:1)
      expect(room.financialReviewLocked).toBe(change!=='otra partida')
      if(change==='otra partida'){
        expect(alert.emitAsync).not.toHaveBeenCalled()
      }else{
        const refs=['refund-main-partida-usuario-a','refund-pique-partida-usuario-b']
        expect(alert.emitAsync).toHaveBeenCalledWith(expect.objectContaining({metadata:{
          confirmed:refs.slice(0,both?2:1),unconfirmed:null,notSent:refs.slice(both?2:1),
        }}))
      }
      expect(payments.ledgerWritesInFlight).toBe(0)
      expect(room.state.pot).toBe(300)
      expect(room.state.piquePot).toBe(200)
      expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    },
  )

  it.each([null,{success:false},{success:'true'}])('conserva la operación incierta si falla además el canal de alertas (%j)',async result=>{
    db.refundPlayer.mockResolvedValueOnce({success:true}).mockResolvedValueOnce(result)
    alert.refundFailed.mockRejectedValueOnce(Error('canal no disponible'))
    await room.refundAllActiveBets()
    expect(alert.refundFailed).toHaveBeenCalledExactlyOnceWith('usuario-b',200,'partida','sin acuse','mesa')
    expect(room.currentTimeline.at(-1)).toMatchObject({
      confirmed:['refund-main-partida-usuario-a'],unconfirmed:'refund-pique-partida-usuario-b',notSent:[],
    })
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.financialReviewLocked).toBe(true)
  })

  it('retiene el asiento que aportó solo al pique hasta conciliar el cierre',async()=>{
    const ack=deferred<{success:true}>()
    db.refundPlayer.mockReturnValueOnce(ack.promise)
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
    const work=room.refundAllActiveBets()
    room.removePlayer('b')
    ack.resolve({success:true})
    await work
    expect(room.state.players.get('b')).toBe(actors[1])
    expect(actors[1].chips).toBe(1200)
    expect(db.releaseTableSeats).not.toHaveBeenCalled()
    expect(db.refundPlayer).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(true)
  })

  it('devuelve principal y pique al mismo titular por dos referencias distintas, incluso tras reingreso',async()=>{
    room.piqueContributions.clear()
    room.piqueContributions.set('a',200)
    const ack=deferred<{success:true}>()
    db.refundPlayer.mockReturnValueOnce(ack.promise)
    const work=room.refundAllActiveBets()
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    actors[0].connected=false
    await room.onJoin(client('otra'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    ack.resolve({success:true})
    await work
    expect(db.refundPlayer.mock.calls.map(([id,amount,game,opts])=>[id,amount,game,opts.operationId,opts.requireReceipt])).toEqual([
      ['usuario-a',300,'partida','refund-main-partida-usuario-a',true],
      ['usuario-a',200,'partida','refund-pique-partida-usuario-a',true],
    ])
    expect(room.state.phase).toBe('LOBBY')
    expect(room.state.players.get('otra')?.chips).toBe(1700)
    expect(actors[0].chips).toBe(1200)
    expect(room.state.pot+room.state.piquePot).toBe(0)
    expect(room.piqueContributions.size).toBe(0)
    expect(room.financialReviewLocked).toBe(false)
  })
})

describe('Salidas durante decisiones y pausas',()=>{
  it.each(['DESCARTE','COMPLETAR_DESCARTE'])('si sale el último rival en %s sin importe pendiente, limpia solo una vez',phase=>{
    room.state.phase=phase
    actors[1].isFolded=true
    actors[2].isWaiting=true
    const cleanup=vi.spyOn(room,'cleanupRound').mockImplementation(()=>{})
    room.removePlayer('a')
    expect(room.seatOrder).toEqual(['b','c'])
    expect(cleanup).toHaveBeenCalledOnce()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['GUERRA','CANTICOS','GUERRA_JUEGO'])('descarta el canto de quien sale en %s y mantiene el orden',async phase=>{
    room.state.phase=phase
    room.state.turnPlayerId='a'
    room.pendingPasoJuegoPlayerId='a'
    room.pendingPasoJuegoPhase='GUERRA'
    const inventory=[...room.deck].sort()
    actors[0].cards=room.deck.splice(-2).join(',')
    expect(actors[0].cards.split(',')).toHaveLength(2)
    const next=vi.spyOn(room,'advanceTurnBetting').mockResolvedValue(undefined)
    room.removePlayer('a')
    expect(room.pendingPasoJuegoPlayerId).toBe('')
    expect(room.pendingPasoJuegoPhase).toBe('')
    expect(next).toHaveBeenCalledExactlyOnceWith('b',expect.any(Function))
    expect([...room.deck].sort()).toEqual(inventory)
    expect(room.state.players.has('a')).toBe(false)
  })

  it('mantiene el asiento y la evidencia si hay un aporte sin conciliar durante un canto',()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.pendingPasoJuegoPlayerId='b'
    actors[1].totalMainBet=350
    alert.recoveryManualReview.mockRejectedValueOnce(Error('sin canal'))
    room.removePlayer('b')
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.players.get('b')).toBe(actors[1])
    expect(actors[1].totalMainBet).toBe(350)
    expect(db.releaseTableSeats).not.toHaveBeenCalled()
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
  })

  it.each([false,true])('recupera al suplente por orden durante la pausa con asiento huérfano=%s',async orphan=>{
    room.state.phase='PIQUE'
    room.state.turnPlayerId='a'
    actors[1].supabaseUserId=''
    if(orphan) room.seatOrder.splice(0,1)
    const advance=vi.spyOn(room,'advanceTurnPhase2').mockImplementation(()=>{})
    expect(await room.adminControl('partida','pause')).toBe(true)
    room.removePlayer('a')
    expect(advance).not.toHaveBeenCalled()
    expect(await room.adminControl('partida','resume')).toBe(true)
    expect(advance).toHaveBeenCalledExactlyOnceWith('b')
    expect(room.state.adminPaused).toBe(false)
  })

  it('no reactiva temporizadores cancelados mientras la mesa seguía en pausa',async()=>{
    room.state.phase='PIQUE'
    const effect=vi.fn()
    const timer=room.clock.setTimeout(effect,100)
    expect(await room.adminControl('partida','pause')).toBe(true)
    expect(timer.paused).toBe(true)
    timer.clear()
    expect(await room.adminControl('partida','resume')).toBe(true)
    expect(timer.active).toBe(false)
    expect(effect).not.toHaveBeenCalled()
  })

  it.each([true,false])('recupera el dealer de un roster sin conexiones con orden disponible=%s',ordered=>{
    room.state.phase='PIQUE'
    room.state.dealerId='a'
    room.state.activeManoId='a'
    actors[1].connected=actors[2].connected=false
    actors[1].isWaiting=actors[2].isWaiting=true
    room.seatOrder=ordered?['a','c','b']:['a']
    room.removePlayer('a')
    expect(room.state.dealerId).toBe(ordered?'c':'b')
    expect(room.state.activeManoId).toBe(room.state.dealerId)
    expect(room.state.players.has('a')).toBe(false)
  })
})


it.each([null,{}, {version:1,gameState:{phase:'PIQUE'}}])('rechaza un estado de recuperación incompleto sin alterar los asientos (%j)',snapshot=>{
  const ids=[...room.seatOrder]
  expect(()=>room.restoreFromRecoverySnapshot(snapshot)).toThrow('Snapshot de recuperación inválido')
  expect([...room.seatOrder]).toEqual(ids)
  expect(room.state.players.size).toBe(3)
  expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  expect(db.refundPlayer).not.toHaveBeenCalled()
  expect(db.awardPot).not.toHaveBeenCalled()
})

describe('El asiento en gracia sigue disputando el principal',()=>{
  beforeEach(()=>{
    room.state.activeManoId='a'
    room.state.turnPlayerId='a'
    room.state.pot=200
    actors[0].totalMainBet=actors[1].totalMainBet=100
    actors[0].hasActed=true
    actors[2].isFolded=true
    db.getExternalWalletMovements.mockResolvedValue([])
    db.awardPot.mockResolvedValue({success:true})
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
  })

  it.each(['GUERRA','CANTICOS','GUERRA_JUEGO','DECLARAR_JUEGO'] as const)(
    '%s espera a quien aún no respondió y le devuelve el reloj al recuperar la conexión',async phase=>{
      room.state.phase=phase
      if(phase==='GUERRA_JUEGO') actors[0].declaredJuego=actors[1].declaredJuego=true
      const previous=room.clientMap.get('b')!
      const reservation=new Deferred<Client>()
      const allow=vi.spyOn(room,'allowReconnection').mockReturnValueOnce(reservation)
      const leaving=room.onLeave(previous,1006)
      try {
        expect(allow).toHaveBeenCalledExactlyOnceWith(previous,60)
        if(phase==='DECLARAR_JUEGO') room.advanceTurnDeclarar()
        else await room.advanceTurnBetting(undefined,room.getNextPhaseCallback(phase))
        expect(room.state.phase).toBe(phase)
        expect(room.state.turnPlayerId).toBe('b')
        expect(room.turnTimer).toBeUndefined()
        expect(db.refundPlayer).not.toHaveBeenCalled()
        expect(db.awardPot).not.toHaveBeenCalled()
      } finally {
        reservation.resolve(client('b'))
        await leaving
      }
      expect(room.state.turnPlayerId).toBe('b')
      expect(room.turnTimer?.active).toBe(true)
      expect(room.state.pot).toBe(200)
      expect(actors[1].connected).toBe(true)
      expect(room.financialReviewLocked).toBe(false)
    },
  )

  it('un cierre prematuro sin ganador único conserva el dinero aunque falle la alerta',async()=>{
    room.state.phase='SHOWDOWN_WAIT'
    actors[1].connected=false
    alert.recoveryManualReview.mockRejectedValueOnce(Error('fuera de línea'))
    await room.endHandEarlyAfterFoldOut()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(room.state.pot).toBe(200)
  })
})

describe('Decisiones tardías con la conexión reservada',()=>{
  beforeEach(()=>{
    room.state.phase='CANTICOS'
    room.state.pot=200
    room.state.activeManoId='b'
    actors[0].totalMainBet=actors[1].totalMainBet=100
    actors[1].connected=false
    actors[2].isFolded=true
    actors[0].cards='1-O,2-C,3-E,4-B'
    actors[1].cards='1-C,5-C,6-C,7-C'
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
    db.awardPot.mockResolvedValue({success:true})
  })

  it('abre la declaración con la Mano ausente sin exponer su opción al transporte antiguo',()=>{
    room.startPhaseDeclararJuego()
    expect(room.state.phase).toBe('DECLARAR_JUEGO')
    expect(room.state.turnPlayerId).toBe('b')
    expect(room.turnTimer).toBeUndefined()
    expect(room.clientMap.get('b')!.send).not.toHaveBeenCalled()
    expect(room.clientMap.get('a')!.send).toHaveBeenCalledWith('declarar-juego-option',{hasJuego:true,handType:'PRIMERA'})
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it('incluye al rival que ya igualó antes de perder la conexión al comparar las manos',async()=>{
    room.state.currentMaxBet=100
    actors[0].roundBet=actors[1].roundBet=100
    actors[0].hasActed=actors[1].hasActed=true
    await room.advanceTurnBetting('a',room.getNextPhaseCallback('CANTICOS'))
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(room.pendingShowdownData?.overallWinnerId).toBe('b')
    await vi.waitFor(()=>expect(db.saveReplay).toHaveBeenCalledOnce())
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-b',100,100,'partida',undefined,
      expect.objectContaining({operationId:'showdown-partida-b',requireReceipt:true}))
    expect(actors.map(p=>p.chips)).toEqual([1200,1300,1200])
  })

  it('no admite una orden de premio único con un rival en gracia',async()=>{
    room.state.phase='SHOWDOWN_WAIT'
    room.state.turnPlayerId='a'
    await room.awardPot('a')
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.pot).toBe(200)
    expect(db.saveReplay).not.toHaveBeenCalled()
  })
})

describe('La Mano y la liquidación siguen a la identidad aunque cambie el transporte',()=>{
  beforeEach(()=>{
    room.state.phase='CANTICOS'
    room.state.pot=200
    room.state.activeManoId='a'
    actors[0].totalMainBet=actors[1].totalMainBet=100
    actors[2].isFolded=true
    actors[0].cards='1-O,3-C,5-E,4-B'
    actors[1].cards='1-C,5-C,6-C,7-C'
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
    db.awardPot.mockResolvedValue({success:true})
  })

  it.each(['showdown','único','temprano'])('publica el premio %s una vez si cambia la sesión durante el recibo',async route=>{
    room.state.phase=route==='showdown'?'SHOWDOWN':'SHOWDOWN_WAIT'
    room.state.turnPlayerId='b'
    actors[0].isFolded=route!=='showdown'
    const receipt=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(receipt.promise)
    const task=route==='showdown'?room.settleMainShowdown({
      overallWinnerId:'b',activePlayers:actors.slice(0,2),totalPayout:100,totalRake:100,
      potWinners:[{winnerId:'b',potAmount:200,payout:100,rake:100}],
    },'Gana B'):route==='único'?room.awardPot('b'):room.endHandEarlyAfterFoldOut()
    expect(db.awardPot).toHaveBeenCalledOnce()
    actors[1].connected=false
    await room.onJoin(client('nueva'),{userId:'usuario-b',nickname:'Jugador b',chips:1200})
    expect(room.state.players.get('nueva')?.chips).toBe(1200)
    receipt.resolve({success:true})
    await task
    expect(room.financialReviewLocked).toBe(false)
    expect(room.state.players.get('nueva')?.chips).toBe(1300)
    expect(actors[1].chips).toBe(1200)
    const op=route==='showdown'?'showdown':route==='único'?'showdown-single':'early-end-pot'
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-b',100,100,'partida',undefined,
      expect.objectContaining({operationId:op+'-partida-b',requireReceipt:true}))
    if(route==='temprano'){
      expect(room.currentTimeline.at(-1)).toMatchObject({event:'pot_won_early',winner:'nueva',payout:100})
    }else{
      expect(db.saveReplay).toHaveBeenCalledOnce()
      expect(db.saveReplay.mock.calls[0][5].sidePots).toEqual([{winnerId:'nueva',potAmount:200,payout:100,rake:100}])
      expect(db.updatePlayerStats).toHaveBeenCalledWith('usuario-b',true,100,100,expect.anything())
    }
  })

  it.each([1,2])('al retirarse la Mano el siguiente titular en gracia conserva su punto con %i declarantes',count=>{
    room.state.phase='DECLARAR_JUEGO'
    room.state.turnPlayerId='c'
    actors[2].isFolded=false
    actors[2].totalMainBet=100
    room.state.pot=300
    actors.forEach((p,i)=>{p.hasActed=true;p.declaredJuego=i>0&&i<=count})
    actors[1].connected=false
    actors[2].cards='1-E,5-E,6-E,7-E'
    room.advanceTurnDeclarar()
    expect(room.state.activeManoId).toBe('b')
    if(count===1) {
      expect(room.forcedShowdownRevealWinnerId).toBe('b')
      expect(room.state.turnPlayerId).toBe('b')
      expect(room.state.phase).toBe('SHOWDOWN')
    }else{
      expect(room.state.phase).toBe('GUERRA_JUEGO')
      expect(room.state.turnPlayerId).toBe('b')
      expect(room.turnTimer).toBeUndefined()
    }
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it('tras desconexión nativa entrega la opción manual de resto únicamente al nuevo transporte',async()=>{
    room.state.phase='DECLARAR_JUEGO'
    room.state.turnPlayerId='b'
    Object.assign(actors[1],{chips:0,isAllIn:true})
    const previous=room.clientMap.get('b')!
    const reservation=new Deferred<Client>()
    vi.spyOn(room,'allowReconnection').mockReturnValueOnce(reservation)
    const leaving=room.onLeave(previous,1006)
    const restored=client('b')
    send('request-resync',restored)
    expect(restored.send).not.toHaveBeenCalledWith('declarar-juego-option',expect.anything())
    reservation.resolve(restored)
    await leaving
    expect(actors[1].connected).toBe(true)
    expect(restored.send).toHaveBeenCalledWith('declarar-juego-option',expect.objectContaining({hasJuego:true}))
    expect(previous.send).not.toHaveBeenCalledWith('declarar-juego-option',expect.anything())
    expect(admin.send).not.toHaveBeenCalled()
    expect(room.turnTimer).toBeUndefined()
  })

  it('al salir voluntariamente con aporte retiene el pozo antes de esperar a voz',async()=>{
    const removed=deferred<boolean>()
    vi.mocked(LiveKitModerationService.removeParticipant).mockReturnValueOnce(removed.promise)
    room.authorizeVoiceParticipant('usuario-b')
    room.state.currentMaxBet=100
    actors[0].roundBet=actors[1].roundBet=100
    actors[0].hasActed=actors[1].hasActed=true
    const leave=room.onLeave(room.clientMap.get('b')!,4000)
    try {
      await vi.waitFor(()=>expect(LiveKitModerationService.removeParticipant).toHaveBeenCalledOnce())
      await room.advanceTurnBetting('a',room.getNextPhaseCallback('CANTICOS'))
      expect(room.financialReviewLocked).toBe(true)
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(room.state.pot).toBe(200)
      expect(room.state.phase).toBe('CANTICOS')
    } finally {
      removed.resolve(true)
      await leave
    }
    expect(room.state.players.get('b')?.totalMainBet).toBe(100)
    expect(db.saveReplay).not.toHaveBeenCalled()
  })
})

describe('Límites del cierre y conservación del comprobante',()=>{
  beforeEach(()=>{
    room.state.phase='SHOWDOWN_WAIT'
    room.state.turnPlayerId='a'
    room.state.pot=200
    actors[0].totalMainBet=actors[1].totalMainBet=100
    actors[1].isFolded=actors[2].isFolded=true
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
    db.awardPot.mockResolvedValue({success:true})
  })

  it.each(['espera','retiro','sin asiento'])('rechaza el premio directo por %s sin consumir el pozo',async state=>{
    if(state==='espera') actors[0].isWaiting=true
    if(state==='retiro') actors[0].isFolded=true
    await room.awardPot(state==='sin asiento'?'x':'a')
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.state.phase).toBe('SHOWDOWN_WAIT')
    expect(room.state.pot).toBe(200)
    expect(db.saveReplay).not.toHaveBeenCalled()
    expect(actors[0].chips).toBe(1200)
  })

  it('un cierre duplicado durante el recibo no liquida ni publica hasta confirmar el primero',async()=>{
    const receipt=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(receipt.promise)
    const data={
      activePlayers:[actors[0]],overallWinnerId:'a',totalPayout:100,totalRake:100,
      potWinners:[{winnerId:'a',potAmount:200,payout:100,rake:100}],
    }
    const closing=room.settleMainShowdown(data,'Gana A')
    await room.settleMainShowdown({...data,overallWinnerId:'b'},'Gana B')
    await room.endHandEarlyAfterFoldOut()
    await room.awardPot('a')
    expect(room.pendingShowdownData).toBe(data)
    expect(actors[0].chips).toBe(1200)
    expect(db.saveReplay).not.toHaveBeenCalled()
    receipt.resolve({success:true})
    await closing
    await room.endHandEarlyAfterFoldOut()
    await room.awardPot('a')
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(db.saveReplay).toHaveBeenCalledOnce()
    expect(actors[0].chips).toBe(1300)
    expect(room.state.lastAction).toBe('Gana A')
  })

  it.each(['cartas','saldo','apuesta','espera','retirado','duplicado'])(
    'si cambia el estado del ganador por %s entre envío y recibo, conserva el acuse para conciliar',async change=>{
      const receipt=deferred<{success:true}>()
      db.awardPot.mockReturnValueOnce(receipt.promise)
      const task=room.awardPot('a')
      if(change==='cartas') actors[0].cards='1-O,2-O'
      if(change==='saldo') actors[0].chips+=1
      if(change==='apuesta') actors[0].roundBet+=10
      if(change==='espera') actors[0].isWaiting=true
      if(change==='retirado') actors[0].isFolded=true
      if(change==='duplicado') Object.assign(actors[2],{supabaseUserId:'usuario-a',isFolded:false})
      receipt.resolve({success:true})
      await task
      expect(db.awardPot).toHaveBeenCalledOnce()
      expect(room.financialReviewLocked).toBe(true)
      expect(room.currentTimeline.at(-1)).toMatchObject({event:'closing_awards_unconfirmed',
        confirmed:['showdown-single-partida-a'],unconfirmed:null,notSent:[]})
      expect(actors[0].chips).toBe(change==='saldo'?1201:1200)
      expect(db.saveReplay).not.toHaveBeenCalled()
      expect(room.state.pot).toBe(200)
    },
  )

  it('si dos niveles válidos superan juntos el límite de la RPC no se envía un premio parcial',async()=>{
    room.state.pot=2_200_000_000
    actors[0].totalMainBet=actors[1].totalMainBet=1_000_000_000
    actors[2].totalMainBet=200_000_000
    expect(room.calculateSidePots([actors[0]]).map(p=>p.amount)).toEqual([600_000_000,1_600_000_000])
    await room.endHandEarlyAfterFoldOut()
    room.lockForUnpayablePot()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.state.pot).toBe(2_200_000_000)
    expect(actors[0].chips).toBe(1200)
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
  })

  it.each(['descuadre','pique abierto','nivel huérfano'])(
    'la revisión por %s conserva las fichas y no persiste una victoria si falla la notificación',async cause=>{
      alert.recoveryManualReview.mockRejectedValueOnce(Error('sin red'))
      if(cause==='descuadre') room.state.pot+=1
      if(cause==='nivel huérfano'){
        actors[1].totalMainBet=150
        actors[0].totalMainBet=50
      }
      if(cause==='pique abierto'){
        room.state.piquePot=300
        room.persistShowdownResults('a',[],200,0,[actors[0]])
        expect(room.ensurePiqueResolvedForClose()).toBe(false)
        expect(room.state.piquePot).toBe(300)
      }else await room.endHandEarlyAfterFoldOut()
      expect(room.financialReviewLocked).toBe(true)
      expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(db.saveReplay).not.toHaveBeenCalled()
      expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    },
  )

  it('un participante histórico sin usuario conserva la mano en el replay sin atribuirle estadísticas',()=>{
    actors[1].supabaseUserId=''
    actors[1].cards='1-C,5-C,6-C,7-C'
    room.persistShowdownResults('a',[{winnerId:'a',potAmount:200,payout:100,rake:100}],100,100,[actors[0]])
    const replay=db.saveReplay.mock.calls[0]
    expect(replay[3]).toContainEqual(expect.objectContaining({userId:'b',sessionId:'b',chips:1200}))
    expect(replay[6].b).toMatchObject({cards:actors[1].cards,isFolded:true})
    expect(db.updatePlayerStats.mock.calls.map(row=>row[0])).toEqual(['usuario-a','usuario-c'])
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it('el punto de la Mano desempata el pique aun si el primer asiento tiene las mismas cartas en otro palo',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.pot=0
    actors[0].totalMainBet=actors[1].totalMainBet=0
    room.state.piquePot=1000
    room.state.activeManoId='b'
    actors[1].isFolded=false
    actors[0].cards='1-O,5-O,6-O,7-O'
    actors[1].cards='1-C,5-C,6-C,7-C'
    await room.endHandEarlyAfterFoldOut()
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-b',900,100,'partida',undefined,
      expect.objectContaining({requireReceipt:true,operationId:'early-end-pique-partida-b'}))
    expect(actors.map(p=>p.chips)).toEqual([1200,2100,1200])
  })
})

describe('Aislamiento de las órdenes con una revisión en curso',()=>{
  beforeEach(()=>{
    room.state.phase='PIQUE'
    room.state.turnPlayerId='a'
    room.state.piquePot=300
    room.piqueContributions.set('a',300)
    alert.recoveryManualReview.mockRejectedValue(Error('canal no disponible'))
  })

  it.each(['recuperada','escritura en curso'])('conserva los aportes al pedir reinicio de una mano %s',reason=>{
    if(reason==='recuperada') Object.assign(room,{restoredGameId:room.currentGameId})
    else payments.ledgerWritesInFlight=1
    room.resetRoomState()
    expect(room.state.piquePot).toBe(300)
    expect(room.piqueContributions.get('a')).toBe(300)
    expect(room.financialReviewLocked).toBe(true)
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('el segundo cierre sin partida no hereda la respuesta del primero',async()=>{
    room.state.phase='LOBBY'
    room.state.piquePot=0
    room.piqueContributions.clear()
    const first=room.cancelActiveHand(null,'cierre')
    const other=room.cancelActiveHand('b','expulsión')
    expect(await Promise.all([first,other])).toEqual([true,false])
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(room.hasPendingHandCancellation()).toBe(false)
  })

  it.each([true,false])('un bloqueo posterior conserva la referencia solo si hubo una solicitud incierta (%s)',async retry=>{
    const reason='moderación'
    db.cancelActiveHand.mockResolvedValue({status:'uncertain'})
    if(retry) expect(await room.cancelActiveHand('b',reason)).toBe(false)
    const gate=deferred<void>()
    Object.assign(room,{actionQueue:gate.promise})
    const active=room.cancelActiveHand('b',reason)
    room.financialReviewLocked=true
    gate.resolve()
    expect(await active).toBe(false)
    expect(room.hasPendingHandCancellation()).toBe(retry)
    expect(db.cancelActiveHand).toHaveBeenCalledTimes(retry?1:0)
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.piquePot).toBe(300)
    expect(actors[0].chips).toBe(1200)
  })

  it.each(['financialReviewLocked','recoveryLocked'] as const)('no avanza ninguna decisión al bloquear por %s',async lock=>{
    room[lock]=true
    room.pendingPiqueWinnerId='a'
    await room.awardPiqueAndContinue('a')
    expect(room.pendingPiqueWinnerId).toBe('a')
    expect(room.state.piquePot).toBe(300)
    expect(db.awardPot).not.toHaveBeenCalled()
    for(const type of ['delete-room','admin:kick','admin:ban']){
      await send(type,admin,{playerId:'b',reason:'pendiente'})
    }
    expect(db.cancelActiveHand).not.toHaveBeenCalled()
    expect(admin.send).not.toHaveBeenCalled()
    expect(room.state.players.size).toBe(3)
    room.state.phase='DESCARTE'
    room.advanceTurnPhaseDescarte('b')
    expect(room.state.turnPlayerId).toBe('a')
    room.state.phase='DECLARAR_JUEGO'
    room.advanceTurnDeclarar('c')
    expect(room.state.turnPlayerId).toBe('a')
    expect(room.turnTimer).toBeUndefined()
  })

  it('no reactiva el relevo aplazado al caer al lobby con revisión pendiente',()=>{
    room.state.adminPaused=true
    room.state.phase='LOBBY'
    room.financialReviewLocked=true
    room.onBeforePatch()
    expect(room.state.adminPaused).toBe(false)
    expect(room.state.turnPlayerId).toBe('a')
    expect(room.turnTimer).toBeUndefined()
    expect(room.financialReviewLocked).toBe(true)
  })

  it.each(['pique','pique-showdown'] as const)('resuelve el premio de %s con la sesión verificada en vez de la caducada',async operation=>{
    room.state.phase='SHOWDOWN'
    if(operation==='pique') room.pendingPiqueWinnerId='a'
    else room.pendingLlevoJuegoPlayerId='a'
    const receipt=deferred<{success:true}>()
    const advance=vi.fn()
    db.awardPot.mockReturnValueOnce(receipt.promise)
    const task=room.confirmClaimedPique(actors[0],operation,advance)
    db.checkTableAccess.mockResolvedValue({blocked:false})
    db.upsertTableSeats.mockResolvedValue(true)
    db.renewTableSeats.mockResolvedValue(true)
    db.getExternalWalletMovements.mockResolvedValue([])
    actors[0].connected=false
    await room.onJoin(client('nueva'),{userId:'usuario-a',nickname:'Jugador a',chips:1200})
    expect(advance).not.toHaveBeenCalled()
    receipt.resolve({success:true})
    await task
    expect(advance).toHaveBeenCalledExactlyOnceWith(room.state.players.get('nueva'))
    expect(actors[0].chips).toBe(1200)
    expect(room.state.players.get('nueva')?.chips).toBe(1400)
    expect(room.state.piquePot).toBe(0)
    expect(room.currentTimeline.at(-1)).toMatchObject({event:'pique_won',winner:'nueva'})
  })

  it('la pérdida de la reserva durante el pago no habilita al sustituto',async()=>{
    room.pendingPiqueWinnerId='a'
    const advance=vi.fn()
    const receipt=deferred<{success:true}>()
    db.awardPot.mockReturnValueOnce(receipt.promise)
    const work=room.confirmClaimedPique(actors[0],'pique',advance)
    room.state.players.delete('a')
    room.pendingPiqueWinnerId='b'
    receipt.resolve({success:true})
    await work
    expect(room.financialReviewLocked).toBe(true)
    expect(advance).not.toHaveBeenCalled()
    expect(room.state.piquePot).toBe(300)
    expect(actors[1].chips).toBe(1200)
    expect(room.currentTimeline.at(-1)).toMatchObject({confirmed:['pique-partida-a'],notSent:[]})
  })
})

describe('Descarte sin transporte y pistas de repetición',()=>{
  it.each(['primer pendiente','completo','sucesor'])('sin conexiones y con descarte %s espera sin repartir al espectador',state=>{
    room.state.phase='DESCARTE'
    actors[0].connected=actors[1].connected=false
    actors[0].hasActed=true
    actors[1].hasActed=state==='completo'
    actors[2].isWaiting=true
    const persist=vi.spyOn(room,'persistRecoveryCheckpoint')
    room.advanceTurnPhaseDescarte(state==='sucesor'?'a':'ausente')
    expect(persist).toHaveBeenCalledOnce()
    expect(room.state.turnPlayerId).toBe(state==='primer pendiente'?'b':'a')
    expect(room.turnTimer).toBeUndefined()
    expect(room.state.phase).toBe('DESCARTE')
    expect(room.state.players.size).toBe(3)
  })

  it('sin participantes y sin aportes regresa al lobby sin iniciar reposiciones',()=>{
    room.state.phase='DESCARTE'
    actors.forEach(p=>p.isFolded=true)
    room.advanceTurnPhaseDescarte()
    expect(room.state.phase).toBe('LOBBY')
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it.each([null,0,'bote'])('un evento de replay incompleto %j no representa una retirada',bad=>{
    expect(room.deriveHint(bad)).toBeUndefined()
    expect(room.deriveHint({event:'action',action:'bote',player:'b'})).toEqual({kind:'fold',targetPlayerId:'b'})
  })
})

describe('Última decisión antes de la muestra',()=>{
  it('no reabre una declaración contra un único resto desconectado que ya cubrió la apuesta',async()=>{
    room.state.phase='CANTICOS'
    room.state.pot=600_000
    room.state.activeManoId='a'
    room.state.turnPlayerId='b'
    Object.assign(actors[0],{cards:'1-O,5-O,6-O,7-O',isAllIn:true,chips:0,connected:false,totalMainBet:300_000})
    Object.assign(actors[1],{cards:'2-O,3-O,4-B,5-B',hasActed:true,totalMainBet:300_000})
    actors[2].isFolded=true
    db.saveReplay.mockResolvedValue(true)
    db.updatePlayerStats.mockResolvedValue(true)
    db.awardPot.mockResolvedValueOnce({success:true})
    await room.advanceTurnBetting(undefined,room.getNextPhaseCallback('CANTICOS'))
    expect(room.state.phase).toBe('SHOWDOWN')
    await vi.waitFor(()=>expect(room.pendingShowdownData?.persisted).toBe(true))
    expect(room.pendingShowdownData?.overallWinnerId).toBe('a')
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',585_000,15_000,'partida',undefined,
      expect.objectContaining({requireReceipt:true,operationId:'showdown-partida-a'}))
    expect(actors.map(p=>p.chips)).toEqual([585_000,1200,1200])
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it('una continuación de apuesta obsoleta durante la muestra no descarta un principal sin titulares',async()=>{
    room.state.phase='SHOWDOWN'
    actors.forEach(p=>{p.isFolded=true})
    room.state.pot=actors[0].totalMainBet=100
    const advance=vi.fn()
    await room.advanceTurnBetting('a',advance)
    expect(advance).not.toHaveBeenCalled()
    expect(room.state.pot).toBe(100)
    expect(room.financialReviewLocked).toBe(true)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })
})

describe('Interrupciones en el registro y en el relevo',()=>{
  beforeEach(()=>{
    room.state.phase='PIQUE'
    room.state.turnPlayerId='b'
    room.recoveryRosterUserIds=actors.map(p=>p.supabaseUserId)
    Object.assign(room,{recoveryGameSessionReady:true})
    db.saveRecoveryCheckpoint.mockResolvedValue({success:true})
  })

  it('espera la última captura y conserva los tres asientos al cerrar el motor',async()=>{
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY','true')
    const stop=vi.spyOn(Room.prototype,'onBeforeShutdown').mockImplementation(()=>{})
    const allow=vi.spyOn(room,'allowReconnection')
    room.state.piquePot=200
    room.piqueContributions.set('a',200)
    const ack=deferred<{success:boolean}>()
    db.saveRecoveryCheckpoint.mockReturnValueOnce(ack.promise)
    const saved=room.persistRecoveryCheckpoint()
    room.onBeforeShutdown()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(room.isDisposedForJoin).toBe(true)
    for(const player of actors) await room.onLeave(room.clientMap.get(player.id)!,1001)
    expect(room.clientMap.size).toBe(0)
    expect(allow).not.toHaveBeenCalled()
    expect(room.state.players.size).toBe(3)
    expect(room.state.turnPlayerId).toBe('b')
    expect(await room.persistRecoveryCheckpoint()).toBe(false)
    const disposed=vi.fn()
    const closing=Promise.resolve(room.onDispose()).then(disposed)
    await vi.waitFor(()=>expect(db.saveRecoveryCheckpoint).toHaveBeenCalledTimes(1))
    expect(disposed).not.toHaveBeenCalled()
    ack.resolve({success:true})
    expect(await saved).toBe(true)
    await closing
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(db.releaseTableSeats).not.toHaveBeenCalled()
    expect(db.finishGameSession).not.toHaveBeenCalled()
    expect(alert.recoveryManualReview).not.toHaveBeenCalled()
  })

  it('no elimina al ausente cuando el apagado rechaza una reserva anterior de 60 s',async()=>{
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY','true')
    db.finishGameSession.mockResolvedValue(true)
    vi.spyOn(Room.prototype,'onBeforeShutdown').mockImplementation(()=>{})
    await room.persistRecoveryCheckpoint()
    const reservation=new Deferred<Client>()
    const allow=vi.spyOn(room,'allowReconnection').mockReturnValueOnce(reservation)
    const previous=room.clientMap.get('b')!
    const leaving=room.onLeave(previous,1006)
    expect(allow).toHaveBeenCalledExactlyOnceWith(previous,60)
    room.onBeforeShutdown()
    reservation.reject()
    await leaving
    await room.onDispose()
    expect(room.state.players.get('b')).toBe(actors[1])
    expect(room.state.turnPlayerId).toBe('b')
    expect(db.saveRecoveryCheckpoint).toHaveBeenCalledTimes(1)
    expect(db.finishGameSession).not.toHaveBeenCalled()
  })

  it.each(['confirmada','sin acuse'])('conserva las apuestas si falla la captura durante el apagado y la alerta queda %s',async status=>{
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY','true')
    vi.spyOn(Room.prototype,'onBeforeShutdown').mockImplementation(()=>{})
    db.saveRecoveryCheckpoint.mockRejectedValueOnce(Error('sin conexión'))
    if(status==='sin acuse') alert.recoveryManualReview.mockRejectedValueOnce(Error('servicio de alertas sin conexión'))
    db.finishGameSession.mockResolvedValue(true)
    const saved=room.persistRecoveryCheckpoint()
    room.onBeforeShutdown()
    await room.onDispose()
    expect(await saved).toBe(false)
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(db.finishGameSession).not.toHaveBeenCalled()
  })

  it.each(['desactivado','sin captura','fase no recuperable'])('mantiene el cierre normal con el relevo %s',async cause=>{
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY',cause==='desactivado'?'false':'true')
    const stop=vi.spyOn(Room.prototype,'onBeforeShutdown').mockImplementation(()=>{})
    if(cause!=='sin captura') await room.persistRecoveryCheckpoint()
    if(cause==='fase no recuperable') room.state.phase='STARTING'
    db.finishGameSession.mockResolvedValueOnce(true)
    room.onBeforeShutdown()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(room.isDisposedForJoin).toBe(false)
    await room.onDispose()
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(db.releaseTableSeats).toHaveBeenCalledTimes(1)
  })

  it('conserva la captura privada aunque aún no haya metadatos de la sala',async()=>{
    vi.spyOn(room,'metadata','get').mockReturnValue(undefined)
    expect(await room.persistRecoveryCheckpoint()).toBe(true)
    const [saved]=db.saveRecoveryCheckpoint.mock.calls[0]
    expect(saved.privateState).toMatchObject({recoveryProtocol:2,currentGameId:'partida',gameState:{phase:'PIQUE'}})
    expect(saved.privateState).not.toHaveProperty('table')
  })

  it.each(['antigua','sin reserva','reserva ajena'])('rechaza la creación pública con captura %s',async cause=>{
    const recovery=room['createRecoverySnapshot']()
    if(cause!=='antigua') recovery.recoveryProtocol=2
    const replacement=new MesaRoom()
    vi.spyOn(replacement,'setMetadata').mockResolvedValue(undefined)
    db.validateGameRecoveryClaim.mockResolvedValue(false)
    try {
      await expect(replacement.onCreate({recovery,requireRecoveryClaim:true,
        recoveryContext:cause==='sin reserva'?undefined:{ownerId:'otro',fence:2,checkpointVersion:5},
      })).rejects.toThrow(/autorización|permiso/)
      expect(db.verifyRecoveryFinancials).not.toHaveBeenCalled()
    } finally { replacement.clock.clear() }
  })

  it.each([true,false])('espera el transporte vivo y confirma la nueva generación, con metadatos %s',async withTable=>{
    room.state.activeManoId=room.state.dealerId='a'
    const recovery=room['createRecoverySnapshot']()
    recovery.recoveryProtocol=2
    if(withTable) recovery.table={tableName:'T',minEntry:100,minPique:10,disabledChips:[],isCustom:true}
    const next=new MesaRoom()
    next.roomId='nueva'
    vi.spyOn(next,'setMetadata').mockResolvedValue(undefined)
    vi.spyOn(next,'metadata','get').mockReturnValue(room.metadata)
    vi.spyOn(next,'setPrivate').mockResolvedValue(undefined)
    db.verifyRecoveryFinancials.mockResolvedValue({verified:true,gameId:'partida',digest:'válido'})
    db.validateGameRecoveryClaim.mockResolvedValue(true)
    db.resumeVerifiedGame.mockResolvedValue(true)
    db.renewVerifiedGame.mockResolvedValue(true)
    try {
      await next.onCreate({recovery, requireRecoveryClaim:true, recoveryContext:{ownerId:'dueño',fence:3,checkpointVersion:7}})
      expect(next.setPrivate).toHaveBeenCalledWith(true)
      if(withTable) expect(next.setMetadata).toHaveBeenCalledWith(recovery.table)
      for(const player of next.state.players.values()) player.connected=true
      for(const id of next.seatOrder) {
        const c=Object.assign(client(id),{ref:{}})
        await next.unlockRecoveryWhenRosterReturns()
        next.clientMap.set(id,c)
        await next.unlockRecoveryWhenRosterReturns()
        next.clients.push(c)
        await next.unlockRecoveryWhenRosterReturns()
        Object.assign(c.ref,{readyState:WebSocket.CLOSED})
        await next.unlockRecoveryWhenRosterReturns()
        expect(db.resumeVerifiedGame).not.toHaveBeenCalled()
        Object.assign(c.ref,{readyState:WebSocket.OPEN})
      }
      await next.unlockRecoveryWhenRosterReturns()
      const writer={roomId:'nueva',ownerId:'dueño',fence:3}
      expect(db.resumeVerifiedGame).toHaveBeenCalledWith(expect.objectContaining({...writer,baseVersion:7}))
      expect(next.state.recoveryLocked).toBe(false)
      expect(next.recoveryWriter).toEqual(writer)
      expect(db.renewVerifiedGame).toHaveBeenCalledWith('partida',writer,expect.any(AbortSignal))
      await next.recordCompletedRecoveryTurn('partida','a',0)
      expect(db.recordRecoveryNextTurn).not.toHaveBeenCalled()
      expect(db.saveRecoveryCheckpoint).toHaveBeenCalledWith(expect.objectContaining({recoveryWriter:writer,checkpointVersion:9}))
      next.currentGameId='otra'
      expect(next.recoveryWriter).toBeUndefined()
    } finally {
      clearTimeout(next['leaseTimer'])
      next.clock.clear()
    }
  })

  it('sin evidencia financiera conserva el código de fallo y no restaura las fichas',async()=>{
    room.state.activeManoId=room.state.dealerId='a'
    const recovery=room['createRecoverySnapshot']()
    const replacement=new MesaRoom()
    replacement.roomId='relevo'
    vi.spyOn(replacement,'setMetadata').mockResolvedValue(undefined)
    db.verifyRecoveryFinancials.mockResolvedValueOnce({verified:false,errorCode:'saldo_sin_evidencia'})
    const log=vi.spyOn(console,'error').mockImplementation(()=>{})
    try {
      await expect(replacement.onCreate({recovery})).rejects.toThrow('evidencia financiera durable')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('saldo_sin_evidencia'))
      expect(replacement.state.players.size).toBe(0)
      expect(db.awardPot).not.toHaveBeenCalled()
    } finally {
      replacement.clock.clear()
    }
  })

  it('un adaptador sin persistencia no confirma el registro ni da por guardado un turno',async()=>{
    const save=db.saveRecoveryCheckpoint
    try{
      Object.assign(db,{saveRecoveryCheckpoint:undefined})
      expect(await room.persistRecoveryCheckpoint()).toBe(false)
      expect(save).not.toHaveBeenCalled()
      expect(db.recordRecoveryNextTurn).not.toHaveBeenCalled()
    }finally{
      db.saveRecoveryCheckpoint=save
    }
  })

  it('una escritura fallida en la cola anterior no reemplaza la foto nueva',async()=>{
    const previous=deferred<boolean>()
    Object.assign(room,{recoveryCheckpointQueue:previous.promise.then(()=>{throw Error('sin transporte')})})
    const run=room.persistRecoveryCheckpoint()
    room.state.turnPlayerId='c'
    previous.resolve(true)
    expect(await run).toBe(true)
    expect(db.saveRecoveryCheckpoint).toHaveBeenCalledOnce()
    expect(db.saveRecoveryCheckpoint.mock.calls[0][0]).toMatchObject({
      gameId:'partida',roomId:'mesa',rosterUserIds:['usuario-a','usuario-b','usuario-c'],
      privateState:{gameState:{turnPlayerId:'b'}},
    })
  })

  it('al desechar la sala aborta la renovación actual aunque la solicitud anterior ya respondió',async()=>{
    vi.useFakeTimers()
    db.finishGameSession.mockResolvedValueOnce(true)
    const identity={gameId:'partida',recoveredRoomId:'mesa',ownerId:'propietario',fence:8}
    const context=room as unknown as {renewResumedLease(id:typeof identity):Promise<boolean>}
    const first=deferred<boolean>()
    const second=deferred<boolean>()
    db.renewResumedGameLease.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const early=context.renewResumedLease(identity)
    const late=context.renewResumedLease(identity)
    const [oldSignal,newSignal]=db.renewResumedGameLease.mock.calls.map(c=>c[1] as AbortSignal)
    first.resolve(true)
    expect(await early).toBe(true)
    expect(oldSignal.aborted).toBe(false)
    expect(newSignal.aborted).toBe(false)
    await room.onDispose()
    expect(newSignal.aborted).toBe(true)
    expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
    expect(await late).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(db.renewResumedGameLease).toHaveBeenCalledTimes(2)
    expect(alert.recoveryManualReview).not.toHaveBeenCalled()
  })

  it('una sala recuperada que se descarta conserva la evidencia si el canal de revisión está caído',async()=>{
    Object.assign(room,{restoredGameId:'partida'})
    room.state.piquePot=200
    room.piqueContributions.set('a',200)
    alert.recoveryManualReview.mockRejectedValueOnce(Error('no disponible'))
    await room.onDispose()
    await room.onDispose()
    expect(alert.recoveryManualReview).toHaveBeenCalledExactlyOnceWith('partida','mesa')
    expect(db.finishGameSession).not.toHaveBeenCalled()
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(room.piqueContributions.get('a')).toBe(200)
    expect(room.state.piquePot).toBe(200)
  })

  it('al terminar la recuperación fuera de una fase con decisión no instala un reloj',()=>{
    room.state.phase='LOBBY'
    const recovered=room as unknown as {resumeRecoveryTimer():void}
    recovered.resumeRecoveryTimer()
    expect(room.turnTimer).toBeUndefined()
    room.state.phase='PIQUE'
    recovered.resumeRecoveryTimer()
    expect(room.turnTimer?.active).toBe(true)
    expect(room.state.turnPlayerId).toBe('b')
  })

  it('sin conexión para un asiento con saldo insuficiente el aviso no se desvía al vecino',()=>{
    room.state.phase='LOBBY'
    room.state.minPique=1300
    room.clientMap.delete('b')
    db.getExternalWalletMovements.mockResolvedValue([])
    room.notifyInsufficientBalance()
    for(const id of ['a','c']){
      const notices=vi.mocked(room.clientMap.get(id)!.send).mock.calls.filter(([type])=>type==='insufficient-balance')
      expect(notices).toHaveLength(1)
      expect(notices[0][1]).toMatchObject({required:1300,current:1200})
    }
    expect(admin.send).not.toHaveBeenCalled()
  })

  it('sin configuración de entrada el panel muestra el mínimo por defecto y oculta las cartas',()=>{
    vi.spyOn(room,'metadata','get').mockReturnValueOnce({} as MesaRoom['metadata']).mockReturnValueOnce({} as MesaRoom['metadata'])
    actors[1].cards='7-O,6-O,5-O,1-O'
    const view=room.adminOverview()
    expect(view).toMatchObject({name:'Mesa',min_bet_cents:5_000_000,status:'playing'})
    expect(JSON.stringify(view)).not.toContain(actors[1].cards)
  })

  it('un envío tardío de cartas a un jugador que ya salió no se convierte en una difusión',()=>{
    room.state.players.delete('a')
    room.setPlayerCards('a','1-E,5-E,6-E,7-E',true)
    for(const socket of [...room.clientMap.values(),admin]) expect(socket.send).not.toHaveBeenCalled()
    expect(actors[0].cards).toBe('')
    expect(actors[0].revealedCards).toBe('')
  })

  it('una segunda salida de un jugador ausente conserva la posición del turno y el saldo del sucesor',()=>{
    room.state.activeManoId=room.state.dealerId='b'
    room.removePlayer('a')
    room.removePlayer('a')
    expect(room.seatOrder).toEqual(['b','c'])
    expect(room.state.turnPlayerId).toBe('b')
    expect(room.state.activeManoId).toBe('b')
    expect(room.state.players.get('b')?.chips).toBe(1200)
    expect(db.awardPot).not.toHaveBeenCalled()
  })
})

describe('La validación se detiene antes de un débito tardío',()=>{
  it.each(['bloqueo financiero','recuperación','cambio de fase'])('el vencimiento no decide por el jugador tras %s',change=>{
    room.state.activeManoId='a'
    actors[1].cards='1-O,5-O,6-O,7-O'
    const timer=vi.spyOn(room.clock,'setTimeout')
    room.startJuegoValidation(actors,[actors[1]])
    const timeout=timer.mock.calls.find(([,delay])=>delay===30_000)?.[0]
    if(typeof timeout!=='function') throw Error('Falta el vencimiento de validación')
    room.juegoValidationResponses.set('a',{action:'call',amount:100,userId:'usuario-a'})
    if(change==='bloqueo financiero') room.financialReviewLocked=true
    if(change==='recuperación') room.recoveryLocked=true
    if(change==='cambio de fase') room.state.phase='DESCARTE'
    timeout()
    expect(room.state.phase).toBe(change==='cambio de fase'?'DESCARTE':'JUEGO_VALIDACION')
    expect([...room.juegoValidationResponses.keys()]).toEqual(['a'])
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(actors[0].chips).toBe(1200)
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it.each(['recoveryLocked','roomDisposed','financialReviewLocked'])('durante %s no reabre apuestas ni debita la respuesta',async lock=>{
    room.state.phase='JUEGO_VALIDACION'
    room.state.turnPlayerId=''
    Object.assign(room,{[lock]:true})
    const validation=room as unknown as {
      reopenBettingAfterValidation():void
      collectValidationCallerContributions(rows:{playerId:string,amount:number}[]):Promise<Map<string,number>|null>
    }
    room.juegoValidationResponses.set('b',{action:'call',amount:100})
    room.resolveJuegoValidation(actors,[])
    validation.reopenBettingAfterValidation()
    expect(await validation.collectValidationCallerContributions([{playerId:'b',amount:100}])).toBeNull()
    expect(room.state.phase).toBe('JUEGO_VALIDACION')
    expect(room.state.turnPlayerId).toBe('')
    expect(db.recordBet).not.toHaveBeenCalled()
    expect(actors[1].chips).toBe(1200)
  })

  it('si el último en pasar se llevó juego se muestra su pique antes de cerrar el principal',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.piquePot=300
    actors[1].cards='1-O,5-O,6-O,7-O'
    actors[1].passedWithJuego=actors[1].isFolded=actors[2].isFolded=true
    await room.resolveAndStartDescarte()
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(room.pendingPiqueWinnerIds).toEqual(['b'])
    expect(actors[1].revealedCards).toBe(actors[1].cards)
    expect(room.state.piquePot).toBe(300)
    expect(db.awardPot).not.toHaveBeenCalled()
  })
})

describe('Integridad de los asientos antes del pique',()=>{
  beforeEach(()=>{
    room.state.phase='PIQUE'
    room.state.activeManoId='a'
    room.state.turnPlayerId='a'
    room.state.piquePot=300
    room.piqueContributions.set('a',300)
    room.piqueRoundNo=1
    actors[0].cards='1-O,5-O,6-O,7-O'
  })

  it.each(['sin oponentes','reapertura','dos activos'])(
    'si un titular pendiente no está en el orden de asientos, detiene el pique (%s)',async situation=>{
      actors[1].isFolded=situation!=='dos activos'
      actors[1].hasActed=actors[2].isFolded=true
      room.seatOrder=['b','c']
      if(situation==='reapertura') room.piquePreBetPasserIds.add('b')
      const complete=vi.spyOn(room,'startPhase3CompletarMano').mockImplementation(()=>{})
      const restart=vi.spyOn(room,'restartPique').mockImplementation(()=>{})
      room.advanceTurnPhase2()
      expect(room.financialReviewLocked).toBe(true)
      expect(room.state.turnPlayerId).toBe('')
      expect(room.state.piquePot).toBe(300)
      expect(room.piqueContributions.get('a')).toBe(300)
      expect(room.piqueReopenActive).toBe(false)
      expect(complete).not.toHaveBeenCalled()
      expect(restart).not.toHaveBeenCalled()
      expect(db.settlePiqueRestart).not.toHaveBeenCalled()
    },
  )

  it.each(['solo ausente','otro reclamante','en espera','retirado'])(
    'no elige un ganador incompleto ni revela cartas con un reclamante inválido (%s)',situation=>{
      room.state.phase='JUEGO_VALIDACION'
      const broadcast=vi.spyOn(room,'broadcast').mockImplementation(()=>{})
      if(situation!=='solo ausente') room.juegoValidationResponses.set('a',{action:'claim-juego'})
      if(situation==='en espera') actors[1].isWaiting=true
      else if(situation==='retirado') actors[1].isFolded=true
      else room.state.players.delete('b')
      room.juegoValidationResponses.set('b',{action:'claim-juego'})
      room.resolveJuegoValidation(actors,[actors[0],actors[1]])
      expect(room.financialReviewLocked).toBe(true)
      expect(room.state.phase).toBe('JUEGO_VALIDACION')
      expect(actors[0].isFolded).toBe(false)
      expect(actors[0].revealedCards).toBe('')
      expect(room.state.activeManoId).toBe('a')
      expect(room.state.piquePot).toBe(300)
      expect(room.pendingPiqueWinnerIds).toEqual([])
      expect(broadcast).not.toHaveBeenCalledWith('pique-fold-reveal',expect.anything())
      expect(db.awardPot).not.toHaveBeenCalled()
    },
  )

  it('al reclamar la Mano entrega la prioridad al sucesor antes de abrir la muestra',()=>{
    room.state.phase='JUEGO_VALIDACION'
    room.juegoValidationResponses.set('a',{action:'claim-juego',userId:'usuario-a'})
    room.resolveJuegoValidation(actors,[actors[0]])
    expect(room.state.phase).toBe('SHOWDOWN')
    expect(room.state.activeManoId).toBe('b')
    expect(room.state.turnPlayerId).toBe('a')
    expect(room.pendingPiqueWinnerIds).toEqual(['a'])
    expect(actors[0].revealedCards).toBe('1-O,5-O,6-O,7-O')
    expect(db.awardPot).not.toHaveBeenCalled()
  })
})

describe('El pique no consume la reserva de otro jugador',()=>{
  it.each(['muestra heredada','resolución'])('tras %s conserva al rival y su opción de igualar durante la gracia',async route=>{
    room.state.activeManoId='b'
    room.state.turnPlayerId='a'
    room.state.pot=200
    actors[0].totalMainBet=actors[1].totalMainBet=100
    actors[2].isFolded=true
    room.state.phase=route==='muestra heredada'?'PIQUE_REVEAL':'COMPLETAR'
    // La validación actual ya no produce esta marca. Se conserva la ruta de compatibilidad.
    if(route==='muestra heredada'){
      room.juegoValidationCallerId='a'
      room.state.currentMaxBet=100
      actors[0].hasActed=true
      actors[0].roundBet=100
    }
    const previous=room.clientMap.get('b')!
    const reservation=new Deferred<Client>()
    vi.spyOn(room,'allowReconnection').mockReturnValueOnce(reservation)
    db.awardPot.mockResolvedValue({success:true})
    db.getExternalWalletMovements.mockResolvedValue([])
    const leave=room.onLeave(previous,1006)
    try{
      expect(actors[1].connected).toBe(false)
      if(route==='muestra heredada') send('dismiss-reveal',room.clientMap.get('a')!)
      else await room.afterPiqueResolution()
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(room.state.phase).toBe('APUESTA_4_CARTAS')
      expect(room.state.turnPlayerId).toBe('b')
      expect(room.turnTimer).toBeUndefined()
      expect(room.state.pot).toBe(200)
    }finally{
      reservation.resolve(client('b'))
      await leave
    }
    expect(room.turnTimer?.active).toBe(true)
    expect(room.state.turnPlayerId).toBe('b')
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })
})

describe('Decisiones pendientes y cierres que ya cambiaron de mano',()=>{
  it('al desconectarse el titular se invalida Saldos y el regreso recibe una decisión nueva',()=>{
    Object.assign(room.state,{phase:'APUESTA_4_CARTAS',turnPlayerId:'a',activeManoId:'a'})
    room.startTurnTimer()
    const initial=room.state.saldosDecision
    expect(initial).not.toBe('')
    actors[0].connected=false
    room.onBeforePatch()
    expect(room.state.saldosDecision).toBe('')
    actors[0].connected=true
    room.onBeforePatch()
    expect(room.state.saldosDecision).not.toBe('')
    expect(room.state.saldosDecision).not.toBe(initial)
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it('el vencimiento cierra una muestra pagada una sola vez sin volver a acreditar',()=>{
    room.state.phase='SHOWDOWN'
    const schedule=vi.spyOn(room.clock,'setTimeout')
    const cleanup=vi.spyOn(room,'cleanupRound').mockImplementation(()=>{})
    const data={
      overallWinnerId:'a',totalPayout:185,totalRake:15,activePlayers:[actors[0]],
      potWinners:[{winnerId:'a',potAmount:200,payout:185,rake:15}],persisted:true,
    }
    room.pendingShowdownData=data
    const finish=vi.spyOn(room,'finalizeShowdown')
    room.startShowdownAutoTimer()
    const expire=schedule.mock.calls.find(([,delay])=>delay===30_000)?.[0]
    if(typeof expire!=='function') throw Error('Falta el temporizador de la muestra')
    expire()
    expire()
    expect(finish).toHaveBeenCalledExactlyOnceWith('a',data.potWinners,185,15,data.activePlayers)
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(room.pendingShowdownData).toBeNull()
    expect(room.showdownAutoTimer).toBeUndefined()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  })

  it.each(['rearmado','otra partida','desechada'])('ignora la expiración de una muestra anterior tras %s',state=>{
    room.state.phase='SHOWDOWN_WAIT'
    room.state.turnPlayerId='a'
    room.state.pot=actors[0].totalMainBet=200
    actors[1].isFolded=actors[2].isFolded=true
    const schedule=vi.spyOn(room.clock,'setTimeout')
    room.startShowdownAutoTimer()
    const expire=schedule.mock.calls.find(([,delay])=>delay===30_000)?.[0]
    if(typeof expire!=='function') throw Error('Falta el temporizador de la muestra')
    if(state==='rearmado') room.startShowdownAutoTimer()
    if(state==='otra partida') room.currentGameId='nueva'
    if(state==='desechada') Object.assign(room,{roomDisposed:true})
    const active=room.showdownAutoTimer
    db.awardPot.mockResolvedValue({success:true})
    expire()
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.showdownAutoTimer).toBe(active)
    expect(room.state.turnPlayerId).toBe('a')
    expect(actors[0].chips).toBe(1200)
  })

  it('si el reloj vence después de pasar a descarte no limpia el principal ni fuerza la muestra',()=>{
    room.state.phase='SHOWDOWN'
    room.state.pot=actors[0].totalMainBet=200
    const schedule=vi.spyOn(room.clock,'setTimeout')
    room.startShowdownAutoTimer()
    const expire=schedule.mock.calls.find(([,delay])=>delay===30_000)?.[0]
    if(typeof expire!=='function') throw Error('Falta el temporizador de la muestra')
    room.state.phase='DESCARTE'
    expire()
    expect(room.state.phase).toBe('DESCARTE')
    expect(room.state.pot).toBe(200)
    expect(db.awardPot).not.toHaveBeenCalled()
    expect(room.financialReviewLocked).toBe(false)
  })

  it('si no hay respuesta pendiente de apuesta, no inventa un exceso al quedar sin conexiones',()=>{
    actors.forEach(p=>{p.connected=false})
    expect(room.refundUncalledBet()).toBe(0)
    expect(db.refundPlayer).not.toHaveBeenCalled()
    expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
  })

  it('un turno huérfano de descarte conserva la prioridad de la Mano si existe',()=>{
    room.state.phase='DESCARTE'
    room.state.activeManoId='c'
    room.advanceTurnPhaseDescarte('perdido')
    expect(room.state.turnPlayerId).toBe('c')
    expect(room.turnTimer?.active).toBe(true)
  })

  it('sin ancla ni Mano en descarte se inicia una sola reposición al terminar todos',()=>{
    room.state.phase='DESCARTE'
    actors.forEach(p=>{p.hasActed=true})
    const replace=vi.spyOn(room,'startPhaseReemplazoDescarte').mockImplementation(()=>{})
    room.advanceTurnPhaseDescarte('perdido')
    expect(replace).toHaveBeenCalledOnce()
    expect(room.turnTimer).toBeUndefined()
  })

  it('la rotación ya consumida no salta otro asiento en la limpieza',async()=>{
    room.state.dealerId=room.state.activeManoId='a'
    room.state.phase='SHOWDOWN'
    room.attemptManoRotation('a','revelación')
    expect(room.state.dealerId).toBe('b')
    await room.cleanupRound()
    expect(room.state.dealerId).toBe('b')
    expect(room.state.phase).toBe('LOBBY')
  })

  it('sin sucesor sentado mantiene al repartidor actual',()=>{
    room.seatOrder=['a']
    room.state.dealerId='a'
    room.attemptManoRotation('a','retirada')
    expect(room.state.dealerId).toBe('a')
    expect(room.seatOrder).toEqual(['a'])
  })

  it('el cierre de un lateral no puede forzar el regreso al lobby sin liquidarlo',()=>{
    Object.assign(room,{declarationLateral:{gameId:'partida'}})
    room.state.phase='GUERRA_LATERAL'
    room.state.reservedMainPot=300
    room.state.pot=700
    room.restartLobby()
    expect(room.financialReviewLocked).toBe(true)
    expect(room.state.phase).toBe('GUERRA_LATERAL')
    expect(room.state.pot).toBe(700)
    expect(room.state.reservedMainPot).toBe(300)
    expect(db.awardPot).not.toHaveBeenCalled()
  })
})

describe('Titulares que ya decidieron y siguen en la mano',()=>{
  it.each(['voy','pasador con derecho a reabrir','duplicado'])(
    'con un asiento inválido de %s no completa cartas ni ordena el cobro de banda',state=>{
      room.state.phase='PIQUE'
      room.state.activeManoId='a'
      room.state.turnPlayerId='a'
      room.state.piquePot=100
      room.piqueContributions.set('a',100)
      room.piqueRoundNo=1
      actors.forEach(p=>{p.hasActed=true})
      actors[2].isFolded=true
      room.seatOrder=state==='duplicado'?['a','b','b','c']:['a','c']
      if(state==='pasador con derecho a reabrir'){
        actors[1].isFolded=true
        room.piquePassPlayerIds.add('b')
        room.piquePreBetPasserIds.add('b')
      }
      const complete=vi.spyOn(room,'startPhase3CompletarMano').mockImplementation(()=>{})
      const restart=vi.spyOn(room,'restartPique').mockImplementation(()=>{})
      room.advanceTurnPhase2()
      expect(room.financialReviewLocked).toBe(true)
      expect(complete).not.toHaveBeenCalled()
      expect(restart).not.toHaveBeenCalled()
      expect(room.state.piquePot).toBe(100)
      expect(db.settlePiqueRestart).not.toHaveBeenCalled()
      expect(actors.map(p=>p.chips)).toEqual([1200,1200,1200])
      if(state==='pasador con derecho a reabrir') expect(room.piquePreBetPasserIds.has('b')).toBe(true)
    },
  )
})

it('un cierre tardío de la primera muestra no oculta las cartas ni cancela el reloj de la segunda',async()=>{
  room.state.phase='PIQUE'
  room.state.activeManoId=room.state.turnPlayerId='a'
  room.state.players.set('d',Object.assign(new Player(),{id:'d',nickname:'D',supabaseUserId:'usuario-d',chips:1200,connected:true}))
  room.seatOrder.push('d')
  room.clientMap.set('d',client('d'))
  room.piqueFoldCount.set('a',1)
  room.piqueFoldCount.set('b',1)
  actors[0].cards='1-O,3-O'
  actors[1].cards='2-C,5-C'
  await send('action',room.clientMap.get('a')!,{action:'paso'})
  expect(room.state.phase).toBe('PIQUE_REVEAL')
  expect(actors[0].revealedCards).toBe('1-O,3-O')
  send('dismiss-reveal',room.clientMap.get('c')!,{playerId:'a'})
  expect(room.state.turnPlayerId).toBe('b')
  expect(actors[0].revealedCards).toBe('')
  await send('action',room.clientMap.get('b')!,{action:'paso'})
  expect(room.state.phase).toBe('PIQUE_REVEAL')
  const timer=room.turnTimer
  send('dismiss-reveal',room.clientMap.get('d')!,{playerId:'a'})
  expect(actors[1].revealedCards).toBe('2-C,5-C')
  expect(room.state.turnPlayerId).toBe('b')
  expect(room.turnTimer).toBe(timer)
  expect(timer.active).toBe(true)
  send('dismiss-reveal',room.clientMap.get('d')!,{playerId:'b'})
  expect(actors[1].revealedCards).toBe('')
  expect(room.state.phase).toBe('PIQUE')
  expect(room.state.turnPlayerId).toBe('c')
  expect(db.settlePiqueRestart).not.toHaveBeenCalled()
})

describe('El pago no da autoridad para actuar en otra sala o en otro turno',()=>{
  it.each(['bloqueo','salida','nueva mano','sin recibo'])('no desconecta la sala tras cancelar ante %s',async change=>{
    room.state.phase='PIQUE'
    const disconnect=vi.spyOn(room,'disconnect').mockResolvedValue(undefined)
    const cancel=room.cancelActiveHand.bind(room)
    db.cancelActiveHand.mockResolvedValueOnce({status:'cancelled',balances:[]})
    vi.spyOn(room,'cancelActiveHand').mockImplementation(async (...args)=>{
      if(change!=='sin recibo' && !await cancel(...args)) throw Error('No se confirmó la cancelación')
      if(change==='bloqueo') room.financialReviewLocked=true
      if(change==='salida') Object.assign(room,{roomDisposed:true})
      if(change==='nueva mano') room.state.phase='STARTING'
      return true
    })
    const result=await room.adminControlWithReceipt('partida','close',undefined,'orden')
    expect(result).toBe(change==='sin recibo'?false:'hand_cancelled')
    expect(db.finishRoomCommand).toHaveBeenCalledExactlyOnceWith('orden',change==='sin recibo'?'rejected':'hand_cancelled')
    expect(disconnect).not.toHaveBeenCalled()
    expect(db.cancelActiveHand).toHaveBeenCalledTimes(change==='sin recibo'?0:1)
    expect(db.refundPlayer).not.toHaveBeenCalled()
  })

  it.each(['financialReviewLocked','recoveryLocked','roomDisposed','closingAwardsInFlight','closingRefundInFlight'])(
    'no entrega el pique al reclamar con %s',async flag=>{
      room.state.piquePot=300
      const advance=vi.fn()
      Object.assign(room,{[flag]:true})
      await room.confirmClaimedPique(actors[0],'pique',advance)
      expect(room.state.piquePot).toBe(300)
      expect(actors[0].chips).toBe(1200)
      expect(db.awardPot).not.toHaveBeenCalled()
      expect(advance).not.toHaveBeenCalled()
    },
  )

  it.each(['roomDisposed','currentGameId','financialReviewLocked','recoveryLocked','apuesta4CleanupPending'])(
    'el acuse final no borra la vista ni programa limpieza al cambiar %s',async flag=>{
      room.state.phase='SHOWDOWN'
      room.state.pot=actors[0].totalMainBet=300
      actors[1].isFolded=actors[2].isFolded=true
      room.pendingPiqueWinnerIds=['a']
      const clock=vi.spyOn(room.clock,'setTimeout')
      const confirm=payments.confirmPotAward.bind(payments)
      vi.spyOn(payments,'confirmPotAward').mockImplementation(async (...args)=>{
        const accepted=await confirm(...args)
        Object.assign(room,{[flag]:flag==='currentGameId'?'otra':flag!=='apuesta4CleanupPending'})
        return accepted
      })
      db.awardPot.mockResolvedValueOnce({success:true})
      await room.finishApuesta4WithoutOpponents([actors[0]],'único')
      expect(db.awardPot).toHaveBeenCalledOnce()
      expect(actors[0].chips).toBe(1500)
      expect(room.state.pot).toBe(0)
      expect(room.pendingPiqueWinnerIds).toEqual(['a'])
      expect(clock).not.toHaveBeenCalled()
    },
  )

  it('evita el descarte mientras el pique siga en muestra después de una igualada rechazada',async()=>{
    room.state.phase='JUEGO_VALIDACION'
    room.state.piquePot=100
    Object.assign(actors[2],{isFolded:true,passedWithJuego:true,cards:'1-O,2-O,3-O,4-O'})
    db.recordBet.mockResolvedValueOnce({success:false,isBalanceError:true})
    room.juegoValidationResponses.set('a',{action:'call',amount:300})
    room.resolveJuegoValidation(actors.slice(0,2),[])
    await vi.waitFor(()=>expect(room.state.phase).toBe('SHOWDOWN'))
    expect(room.state.piquePot).toBe(100)
    expect(room.pendingPiqueWinnerIds).toEqual(['c'])
    expect(actors[2].revealedCards).toBe(actors[2].cards)
    expect(db.recordBet).toHaveBeenCalledOnce()
    expect(db.awardPot).not.toHaveBeenCalled()
  })

  it('una referencia obsoleta al perdedor no bloquea recoger las cartas del ganador',async()=>{
    room.state.phase='APUESTA_4_CARTAS'
    room.state.piquePot=1001
    room.state.activeManoId='a'
    Object.assign(actors[0],{cards:'1-O,2-O,3-O,4-O',isFolded:true,passedWithJuego:true})
    Object.assign(actors[1],{cards:'1-C,3-B,4-E,6-O',isFolded:true,passedWithJuego:true})
    room.resolvePiqueAfterApuesta4()
    expect(room.pendingPiqueWinnerIds).toEqual(['a'])
    db.awardPot.mockImplementationOnce(async()=>{
      // Simular una referencia huérfana en la vista, fuera de la salida normal
      // (removePlayer bloquearía al participante mientras haya fondos).
      room.state.players.delete('b')
      return {success:true}
    })
    await room.finalizeApuesta4PiqueShowdown()
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(room.state.players.has('b')).toBe(false)
    expect(actors[0].cards).toBe('')
    expect(actors[0].revealedCards).toBe('')
    expect(room.state.piquePot).toBe(0)
    expect(room.pendingPiqueWinnerIds).toEqual([])
  })
})

describe('Relevo de asientos y plazos agotados',()=>{
  it('el serializador sin estado de juego recibe un solo ciclo de parches',()=>{
    const patches=vi.fn().mockReturnValue(false)
    room.setSerializer({id:'none',reset:vi.fn(),getFullState:()=>new Uint8Array(),applyPatches:patches})
    expect(room.broadcastPatch()).toBe(false)
    expect(patches).toHaveBeenCalledExactlyOnceWith(room.clients,room.state,undefined)
    const players=actors.map(({id,nickname,connected})=>({id,nickname,connected}))
    expect(admin.send).toHaveBeenCalledExactlyOnceWith('admin:overview',{phase:'LOBBY',players})
  })

  it('no inicia una decisión al expirar un reloj fuera de las fases jugables',()=>{
    room.state.phase='BARAJANDO'
    room.state.turnPlayerId='a'
    const action=vi.spyOn(actions,'handlePlayerAction')
    room.startTurnTimer()
    room.turnTimer.tick(120_001)
    expect(room.state.turnPlayerId).toBe('a')
    expect(room.state.phase).toBe('BARAJANDO')
    expect(action).not.toHaveBeenCalled()
    expect(db.recordBet).not.toHaveBeenCalled()
  })

  it.each(['financialReviewLocked','recoveryLocked'])('no reanuda el pique al retirar un asiento con %s',flag=>{
    room.state.phase='PIQUE'
    room.state.turnPlayerId='a'
    Object.assign(room,{[flag]:true})
    const next=vi.spyOn(room,'advanceTurnPhase2')
    room.removePlayer('a')
    expect(room.seatOrder).toEqual(['b','c'])
    expect(room.state.turnPlayerId).toBe('')
    expect(next).not.toHaveBeenCalled()
  })

  it('recoge las cartas de la Mano entre siete sin perder ni repetir ninguna al barajarlas',()=>{
    for(const id of ['d','e','f','g']){
      room.state.players.set(id,Object.assign(new Player(),{id,connected:true,chips:1200,supabaseUserId:'usuario-'+id}))
      room.seatOrder.push(id)
    }
    room.state.phase='APUESTA_4_CARTAS'
    room.state.turnPlayerId=room.state.activeManoId=room.pendingPasoJuegoPlayerId='a'
    const cards=room.deck.splice(-4)
    actors[0].cards=cards.join(',')
    const random=vi.spyOn(Math,'random').mockReturnValue(0)
    const next=vi.spyOn(room,'advanceTurnBetting').mockResolvedValue(undefined)
    room.removePlayer('a')
    random.mockRestore()
    expect(room.deck.slice(-4)).toEqual([cards[1],cards[2],cards[3],cards[0]])
    expect(room.pendingPasoJuegoPlayerId).toBe('')
    expect(room.state.activeManoId).toBe('b')
    expect(next).toHaveBeenCalledExactlyOnceWith('b',expect.any(Function))
  })
})


it('al retirarse todos después del último reintegro cierra sin inventar un ganador',async()=>{
  room.state.phase='GUERRA'
  room.state.activeManoId=room.state.turnPlayerId='a'
  for(const p of actors) p.hasActed=true
  actors[0].totalMainBet=actors[0].roundBet=room.state.pot=300
  actors[0].chips-=300
  db.refundPlayer.mockResolvedValueOnce({success:true})
  const refund=room.refundUncalledBet.bind(room)
  vi.spyOn(room,'refundUncalledBet').mockImplementation(async()=>{
    const amount=await refund()
    // El acuse ya se aplicó y el cierre aún no ha tomado el control.
    for(const player of actors) player.isFolded=true
    return amount
  })
  const advance=vi.fn()
  await room.advanceTurnBetting('a',advance)
  expect(advance).not.toHaveBeenCalled()
  expect(db.refundPlayer).toHaveBeenCalledOnce()
  expect(actors[0].chips).toBe(1200)
  expect(room.state.phase).toBe('LOBBY')
  expect(room.state.pot).toBe(0)
  expect(db.awardPot).not.toHaveBeenCalled()
})


it('al terminar cuatro cartas mantiene el descarte de quien sigue en gracia',async()=>{
  room.state.phase='APUESTA_4_CARTAS'
  room.state.currentMaxBet=100
  room.state.activeManoId='a'
  actors[2].isFolded=true
  actors[1].connected=false
  actors[0].totalMainBet=actors[1].totalMainBet=100
  room.state.pot=200
  await room.resolveAndStartDescarte()
  expect(db.awardPot).not.toHaveBeenCalled()
  expect(room.state.phase).toBe('DESCARTE')
  expect(room.state.pot).toBe(200)
  expect(room.state.players.get('b')).toBe(actors[1])
  expect(actors[1].isFolded).toBe(false)
})

it('no ejecuta el cierre aplazado de un descarte que ya tiene relevo tras la pausa',async()=>{
  room.state.phase='COMPLETAR_DESCARTE'
  actors[1].isFolded=actors[2].isFolded=true
  expect(await room.adminControl('partida','pause')).toBe(true)
  const advance=vi.spyOn(room,'advanceTurnBetting')
  const cleanup=vi.spyOn(room,'cleanupRound')
  room.removePlayer('a')
  expect(room.seatOrder).toEqual(['b','c'])
  // Simular que el servidor restauró un participante antes de reanudar.
  actors[1].isFolded=false
  expect(await room.adminControl('partida','resume')).toBe(true)
  expect(room.state.phase).toBe('COMPLETAR_DESCARTE')
  expect(cleanup).not.toHaveBeenCalled()
  expect(advance).not.toHaveBeenCalled()
  expect(room.state.adminPaused).toBe(false)
})


it.each(['ausente','duplicado'])('no omite el descarte de un jugador con asiento %s',state=>{
  room.state.phase='DESCARTE'
  room.state.turnPlayerId=room.state.activeManoId='a'
  actors[0].hasActed=actors[2].hasActed=true
  actors[1].cards='1-O,2-O,3-O,4-O'
  room.seatOrder=state==='ausente'?['a','c']:['a','b','c','b']
  const replace=vi.spyOn(room,'startPhaseReemplazoDescarte').mockImplementation(()=>{})
  room.advanceTurnPhaseDescarte()
  expect(room.financialReviewLocked).toBe(true)
  expect(room.state.turnPlayerId).toBe('')
  expect(replace).not.toHaveBeenCalled()
  expect(actors[1].cards).toBe('1-O,2-O,3-O,4-O')
  expect(actors[1].hasActed).toBe(false)
  expect(alert.recoveryManualReview).toHaveBeenCalledOnce()
})


it('entrega el estado y sus parches únicamente al jugador, incluso con el observador conectado',async()=>{
  db.validateSupervisionToken.mockResolvedValueOnce({valid:true,adminId:'moderador'})
  await room.onJoin(admin,{spectator:true,supervisionToken:'supervisión-de-prueba'})
  const seat=room.clientMap.get('a')!
  for(const participant of [seat,admin]) Object.assign(participant,{raw:vi.fn(),state:ClientState.JOINED})
  room.state.phase='APUESTA_4_CARTAS'
  room.state.lastAction='acción reservada al juego'
  const serializer=new SchemaSerializer<GameState>()
  serializer.reset(room.state)
  room.setSerializer(serializer)
  const empty=new SchemaSerializer<GameState>()
  empty.reset(new GameState())
  expect(Buffer.from(serializer.getFullState(seat)).includes(room.state.lastAction)).toBe(true)
  expect(Buffer.from(serializer.getFullState(admin))).toEqual(Buffer.from(empty.getFullState()))
  serializer.applyPatches([],room.state)
  room.state.lastAction='jugada siguiente'
  expect(serializer.applyPatches([admin,seat],room.state)).toBe(true)
  expect(seat.raw).toHaveBeenCalledOnce()
  expect(Buffer.from(vi.mocked(seat.raw).mock.calls[0][0]).includes('jugada siguiente')).toBe(true)
  expect(admin.raw).not.toHaveBeenCalled()
  expect(Buffer.from(serializer.getFullState(admin))).toEqual(Buffer.from(empty.getFullState()))
})

describe('Cierre durante el alta', () => {
  it('descarta el relevo si el ledger responde después del cierre', async () => {
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'b'
    room.state.activeManoId = room.state.dealerId = 'a'
    room.recoveryRosterUserIds = actors.map(p => p.supabaseUserId)
    const recovery = room['createRecoverySnapshot']()
    const replacement = new MesaRoom()
    replacement.roomId = 'relevo'
    vi.spyOn(replacement, 'setMetadata').mockResolvedValue(undefined)
    vi.spyOn(replacement, 'metadata', 'get').mockReturnValue(room.metadata)
    const receipt = deferred<{ verified: boolean; gameId: string; digest: string }>()
    db.verifyRecoveryFinancials.mockReturnValueOnce(receipt.promise)
    const opening = replacement.onCreate({ recovery })
    try {
      expect(db.verifyRecoveryFinancials).toHaveBeenCalledOnce()
      await replacement.onDispose()
      receipt.resolve({ verified: true, gameId: recovery.currentGameId, digest: 'confirmado' })
      await expect(opening).rejects.toThrow('Sala cerrada')
      expect(replacement.state.players.size).toBe(0)
      expect(replacement.redisSub).toBeUndefined()
      expect(replacement.clock.delayed).toHaveLength(0)
      expect(db.refundPlayer).not.toHaveBeenCalled()
    } finally {
      replacement.clock.clear()
    }
  })

  it('una autorización de supervisión tardía no incorpora al espectador', async () => {
    const viewer = client('alta-tardía')
    const access = deferred<{ valid: boolean; adminId: string }>()
    db.validateSupervisionToken.mockReturnValueOnce(access.promise)
    const joining = room.onJoin(viewer, { spectator: true, supervisionToken: 'local' })
    expect(db.validateSupervisionToken).toHaveBeenCalledOnce()
    await room.onDispose()
    access.resolve({ valid: true, adminId: 'operador' })
    await expect(joining).rejects.toThrow('Sala cerrada')
    expect(room.spectators.has(viewer.sessionId)).toBe(false)
    expect(room.spectatorAdminIds.has(viewer.sessionId)).toBe(false)
    expect(viewer.send).not.toHaveBeenCalled()
  })

  it('no restaura la presencia ni reserva otra plaza al terminar el control de acceso', async () => {
    const visitor = client('incorporación')
    const access = deferred<{ blocked: boolean }>()
    db.checkTableAccess.mockReturnValueOnce(access.promise)
    const joining = room.onJoin(visitor, { userId: 'nuevo', chips: 1200 })
    expect(db.checkTableAccess).toHaveBeenCalledWith('nuevo')
    await room.onDispose()
    access.resolve({ blocked: false })
    await expect(joining).rejects.toThrow('Sala cerrada')
    expect(room.state.players.has(visitor.sessionId)).toBe(false)
    expect(room.seatOrder).not.toContain(visitor.sessionId)
    expect(room.clientMap.has(visitor.sessionId)).toBe(false)
    expect(db.upsertTableSeats).not.toHaveBeenCalled()
    expect(visitor.send).not.toHaveBeenCalled()
  })

  it.each(['nuevo', 'usuario-a'])('no difunde cartas ni registra el asiento tras cerrar durante la consulta de voz (%s)', async userId => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1')
    db.checkTableAccess.mockResolvedValue({ blocked: false })

    const voice = deferred<null>()
    redis.get.mockReturnValueOnce(voice.promise)
    room.mutedPlayerIds.add(userId)
    room.state.phase = 'PIQUE'
    room.setPlayerCards('a', '3-O,5-C')
    const incoming = client('nuevo-transporte')
    const joining = room.onJoin(incoming, { userId, chips: 1200 })
    await vi.waitFor(() => expect(redis.get).toHaveBeenCalledWith('voice-muted:mesa:' + userId))
    await room.onDispose()
    voice.resolve(null)
    await joining
    expect(incoming.send).not.toHaveBeenCalled()
    expect(incoming.leave).toHaveBeenCalledWith(4403, 'Player no longer in room')
    expect(room.clientMap.has(incoming.sessionId)).toBe(false)
    expect(db.upsertTableSeats).not.toHaveBeenCalled()
  })
})

describe('Reingreso con token agotado', () => {
  it('una solicitud de retorno sin reserva no crea una plaza pese al saldo suficiente', async () => {
    const incoming = client('regreso')
    db.checkTableAccess.mockResolvedValue({ blocked: false })
    await expect(room.onJoin(incoming, {
      userId: 'sin-reserva', chips: 1000, returnOnly: true,
    })).rejects.toThrow('No hay una reserva vigente')
    expect(room.state.players.size).toBe(3)
    expect(room.seatOrder).toEqual(['a', 'b', 'c'])
    expect(room.clientMap.has(incoming.sessionId)).toBe(false)
    expect(db.upsertTableSeats).not.toHaveBeenCalled()
    expect(incoming.send).not.toHaveBeenCalled()
  })

  it('la solicitud de retorno reasigna la plaza reservada aunque el saldo ya no alcance el mínimo', async () => {
    db.checkTableAccess.mockResolvedValue({ blocked: false })
    actors[1].connected = false
    actors[1].chips = 30
    const incoming = client('regreso')
    await room.onJoin(incoming, { userId: 'usuario-b', chips: 30, returnOnly: true })
    expect(room.state.players.size).toBe(3)
    expect(room.seatOrder).toEqual(['a', 'regreso', 'c'])
    expect(room.state.players.get('regreso')).toMatchObject({
      supabaseUserId: 'usuario-b', connected: true, chips: 30,
    })
    expect(room.clientMap.get('regreso')).toBe(incoming)
    expect(room.state.players.has('b')).toBe(false)
  })

  it('el reintento automático tardío no desconecta al titular que ya recuperó el turno', async () => {
    db.checkTableAccess.mockResolvedValue({ blocked: false })
    room.state.phase = 'PIQUE'
    room.state.turnPlayerId = 'b'
    room.setPlayerCards('b', '3-O,5-C')
    const active = room.clientMap.get('b')!
    room.clients.push(active)
    const incoming = client('antiguo')
    await expect(room.onJoin(incoming, {
      userId: 'usuario-b', chips: 1000, returnOnly: true,
    })).rejects.toThrow('No hay una reserva vigente')
    expect(active.leave).not.toHaveBeenCalled()
    expect(room.state.turnPlayerId).toBe('b')
    expect(room.state.players.get('b')).toBe(actors[1])
    expect(room.state.players.get('b')?.cards).toBe('3-O,5-C')
    expect(room.clientMap.get('b')).toBe(active)
    expect(room.seatOrder).toEqual(['a', 'b', 'c'])
    expect(db.upsertTableSeats).not.toHaveBeenCalled()
    expect(incoming.send).not.toHaveBeenCalled()
  })

  it('el retorno nativo pendiente de voz no reactiva la sala cerrada ni difunde la mano', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1')
    room.state.phase = 'PIQUE'
    room.setPlayerCards('b', '3-O,5-C')
    room.mutedPlayerIds.add('usuario-b')
    const voice = deferred<null>()
    redis.get.mockReturnValueOnce(voice.promise)
    const reservation = new Deferred<Client>()
    vi.spyOn(room, 'allowReconnection').mockReturnValueOnce(reservation)
    const leaving = room.onLeave(room.clientMap.get('b')!, 1006)
    const incoming = client('b')
    reservation.resolve(incoming)
    await vi.waitFor(() => expect(redis.get).toHaveBeenCalledWith('voice-muted:mesa:usuario-b'))
    await room.onDispose()
    const metadata = vi.spyOn(room, 'updateLobbyMetadata')
    voice.resolve(null)
    await leaving
    expect(incoming.send).not.toHaveBeenCalled()
    expect(incoming.leave).toHaveBeenCalledWith(4403, 'Player no longer in room')
    expect(actors[1].connected).toBe(false)
    expect(room.clientMap.get('b')).not.toBe(incoming)
    expect(metadata).not.toHaveBeenCalled()
  })
})


const expectedWriter={roomId:'mesa',ownerId:'propietario',fence:2}
function resumeHand() {
  Object.assign(room,{verifiedRecovery:true,restoredGameId:'partida',recoveryGameSessionReady:true,
    recoveryContext:{...expectedWriter,checkpointVersion:5}})
  vi.spyOn(room,'setPrivate').mockResolvedValue(undefined)
}

describe('Final de una mano recuperada',()=>{
  beforeEach(()=>{
    room.state.phase='GUERRA'
    resumeHand()
  })

  it.each(['éxito','falló','cambió'])('el cierre protege la publicación cuando el acuse %s',async mode=>{
    db.finishGameSession.mockImplementation(async()=>{
      if(mode==='cambió') room.state.phase='CANTICOS'
      return mode!=='falló'
    })
    db.awardPot.mockResolvedValue({success:true})
    const publish=vi.fn()
    await payments.runClosingAwards([{player:actors[0],payout:95,rake:5,operationId:'premio'}],publish,true)
    expect(db.finishGameSession).toHaveBeenCalledWith('partida',expectedWriter)
    expect(publish).toHaveBeenCalledTimes(Number(mode==='éxito'))
    expect(room.setPrivate).toHaveBeenCalledTimes(Number(mode!=='falló'))
  })

  it.each(['cerrada','fallida','destruida'])('limpia la mesa solo tras cierre verificado con sala %s',async mode=>{
    const cleanup=vi.spyOn(room,'cleanupRound')
    db.finishGameSession.mockResolvedValueOnce(mode!=='fallida')
    vi.mocked(room.setPrivate).mockImplementationOnce(async()=>{
      if(mode==='destruida') Object.assign(room,{roomDisposed:true})
    })
    room.cleanupRound()
    await vi.waitFor(()=>expect(room['closingAwardsInFlight']).toBe(false))
    expect(db.finishGameSession).toHaveBeenCalledWith('partida',expectedWriter)
    expect(cleanup).toHaveBeenCalledTimes(mode==='cerrada'?2:1)
  })

  it('resincroniza la decisión pendiente de paso solo al titular conectado con cartas',()=>{
    room.pendingPasoJuegoPlayerId='a'
    const c=room.clientMap.get('a')!
    send('request-resync',c)
    actors[0].cards='1-O,2-O,3-O,4-O'
    actors[0].connected=false
    send('request-resync',c)
    expect(c.send).not.toHaveBeenCalledWith('paso-juego-choice',expect.anything())
    actors[0].connected=true
    send('request-resync',c)
    expect(c.send).toHaveBeenCalledWith('paso-juego-choice',{hasJuego:true,handType:expect.any(String)})
  })
})

describe('Publicación de referencias de la mesa', () => {
  const refs={room:'SAL-8',table:'M-3',game:'MAN-2'}
  it.each(['LOBBY','PIQUE'] as const)('solo identifica a jugadores vigentes en %s',async phase=>{
    room.state.phase=phase
    const absent=client('ausente')
    room.clientMap.set(absent.sessionId,absent)
    room.spectators.set('b',room.clientMap.get('b')!)
    db.trackingRoom.mockResolvedValueOnce({...refs})
    await room['publishReferences'](room.currentGameId)
    expect(room.clientMap.get('a')!.send).toHaveBeenCalledWith('room-references',{
      ...refs,game:phase==='LOBBY'?undefined:refs.game,
    })
    expect(room.clientMap.get('b')!.send).not.toHaveBeenCalled()
    expect(absent.send).not.toHaveBeenCalled()
  })
  it.each(['otra mano','sala cerrada','respuesta del vestíbulo'])('descarta la consulta tardía de %s',async reason=>{
    db.trackingRoom.mockResolvedValueOnce({room:'SAL-1'})
    room.references=refs
    const pending=room['publishReferences'](reason==='respuesta del vestíbulo'?undefined:room.currentGameId)
    if(reason==='otra mano') room.currentGameId='otra'
    if(reason==='sala cerrada') Object.assign(room,{roomDisposed:true})
    await pending
    expect(room.references).toBe(refs)
    expect(room.clientMap.get('a')!.send).not.toHaveBeenCalled()
  })
  it('usa el nombre predeterminado y conserva la etiqueta de sala sin mano',async ()=>{
    vi.spyOn(room,'metadata','get').mockReturnValue(undefined)
    db.trackingRoom.mockResolvedValueOnce({room:refs.room})
    await room['publishReferences']()
    expect(db.trackingRoom).toHaveBeenCalledWith('mesa','Mesa VIP',undefined)
    expect(room.references).toEqual({room:refs.room})
  })
})
