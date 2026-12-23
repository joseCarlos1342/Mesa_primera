import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from 'colyseus'
import { Room } from 'colyseus'
import * as actions from '../commands/PlayerActionCommand'
import { MesaRoom } from '../MesaRoom'
import { Player } from '../../schemas/GameState'

const db = vi.hoisted(() => ({
  checkTableAccess:vi.fn(),upsertTableSeats:vi.fn(),renewTableSeats:vi.fn(),getExternalWalletMovements:vi.fn(),
  trackingRoom:vi.fn(), saveReplay:vi.fn(), updatePlayerStats:vi.fn(),
  finishRoomCommand:vi.fn(), finishGameSession:vi.fn(), validateRecoveryIdentity:vi.fn(),
  settlePiqueRestart:vi.fn(), awardPot:vi.fn(), refundPlayer:vi.fn(), recordBet:vi.fn(), releaseTableSeats:vi.fn(),
  renewResumedGameLease:vi.fn(), saveRecoveryCheckpoint:vi.fn(), recordRecoveryNextTurn:vi.fn(), verifyRecoveryFinancials:vi.fn(),
  cancelActiveHand:vi.fn(), createGameSession:vi.fn(),
}))
const alert = vi.hoisted(() => ({
  recoveryManualReview:vi.fn(), emitAsync:vi.fn(), refundFailed:vi.fn(), settlementFailed:vi.fn(),
}))
const redis = vi.hoisted(() => ({setex:vi.fn(),call:vi.fn(),del:vi.fn()}))
vi.mock('../../services/SupabaseService',()=>({SupabaseService:db}))
vi.mock('../../services/AlertService',()=>({AlertService:alert}))
vi.mock('../../services/redis',()=>({redis,createRedisSubscriber:()=>({
  subscribe:vi.fn().mockResolvedValue(undefined), on:vi.fn(), unsubscribe:vi.fn().mockResolvedValue(undefined),disconnect:vi.fn(),
})}))
vi.mock('../../services/LiveKitModerationService',()=>({
  LiveKitModerationService:{unmuteParticipant:vi.fn().mockResolvedValue(true)},
}))

type Handler = (client:Client, message?:unknown)=>unknown
type Entry = {player:Player,payout:number,rake:number,operationId:string}
type PaymentOperations = {
  runClosingAwards(plan:Entry[], publish:()=>void, stage?:'pique'|'showdown'|'final'):Promise<void>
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
    await payments.runClosingAwards([{player:actors[0],payout:95,rake:5,operationId:'premio-a'}],publish,'showdown')
    expect(db.awardPot).toHaveBeenCalledExactlyOnceWith('usuario-a',95,5,'partida',undefined,{
      operationId:'premio-a',requireReceipt:true,roomId:'mesa',tableName:'Mesa VIP',
      playersPresent:actors.map(p=>({odisplayName:p.nickname})),
    })
    expect(publish).toHaveBeenCalledOnce()
    expect(room.financialReviewLocked).toBe(false)
  })
})

describe('Beta 1 y cierre durable de mano',()=>{
  it.each(['pique','final','showdown'] as const)('solo el pique intermedio continúa sin confirmar el cierre en %s',async stage=>{
    Object.assign(room,{recoveryGameSessionReady:true})
    room.state.phase='PIQUE'
    db.finishGameSession.mockResolvedValue(false)
    db.awardPot.mockResolvedValue({success:true})
    const publish=vi.fn()
    await payments.runClosingAwards([{player:actors[0],payout:90,rake:10,operationId:'premio-a'}],publish,stage)
    expect(db.awardPot).toHaveBeenCalledOnce()
    expect(db.finishGameSession).toHaveBeenCalledTimes(stage==='pique'?0:1)
    expect(publish).toHaveBeenCalledTimes(stage==='pique'?1:0)
    expect(room.financialReviewLocked).toBe(stage!=='pique')
    if(stage!=='pique') expect(room.currentTimeline.at(-1)).toMatchObject({
      confirmed:['premio-a'],unconfirmed:null,notSent:[],
    })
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

  it.each(['ganador','pagador','ausente','saldo','bote','sin ganador','cupo'])(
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
      if (change==='cupo') actors[1].handBetCents=9_800_001
      const pot=room.state.piquePot
      const balances = actors.map(p=>p.chips)
      const budgets = actors.map(p=>p.handBetCents)
      ack.resolve(confirmed)
      await pending
      expect(actors.map(p=>p.chips)).toEqual(balances)
      expect(actors.map(p=>p.handBetCents)).toEqual(budgets)
      expect(room.state.piquePot).toBe(pot)
      expect(room.financialReviewLocked).toBe(true)
      expect(room.pendingPiqueSettlement?.operationId).toBe(operation)
      expect(alert.settlementFailed).toHaveBeenCalledOnce()
      expect(room.startPhase2Pique).not.toHaveBeenCalled()
      expect(db.refundPlayer).not.toHaveBeenCalled()
    },
  )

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
    expect(actors.map(p=>p.handBetCents)).toEqual([0,200_000,200_000])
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

  it.each(['cierre sin acuse','cartas','recuperación','revisión','descarte','confirmación'])(
    'espera el cierre durable de Beta antes de mostrar las cartas (%s)',async change=>{
      open()
      Object.assign(room,{recoveryGameSessionReady:true})
      const closed=deferred<boolean>()
      const started=deferred<void>()
      db.finishGameSession.mockImplementationOnce(()=>{started.resolve();return closed.promise})
      const work=close()
      await started.promise
      expect(db.awardPot).toHaveBeenCalledTimes(2)
      expect(room.state.lateralAwards.length).toBe(0)
      expect(actors.map(p=>p.chips)).toEqual([0,700_000,700_000])
      expect(db.saveReplay).not.toHaveBeenCalled()
      if(change==='cartas') actors[2].cards=''
      if(change==='recuperación') room.recoveryLocked=true
      if(change==='revisión') room.financialReviewLocked=true
      if(change==='descarte') Object.assign(room,{roomDisposed:true})
      closed.resolve(change!=='cierre sin acuse')
      await work
      expect(db.finishGameSession).toHaveBeenCalledExactlyOnceWith('partida')
      if(change==='confirmación'){
        expect(room.state.phase).toBe('SHOWDOWN')
        expect(actors.map(p=>p.chips)).toEqual([290_000,1_090_000,700_000])
        expect(db.saveReplay).toHaveBeenCalledOnce()
      } else {
        expect(actors.map(p=>p.chips)).toEqual([0,700_000,700_000])
        expectUnpublished()
      }
    },
  )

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

  it.each(['pozo','cartas del rival','mano','identidad','aporte','saldo','decisión','participación','declaración','cupo'])(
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
      if(change==='cupo') actors[1].handBetCents++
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
