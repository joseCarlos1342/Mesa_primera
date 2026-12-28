import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { CrashRecoveryService } from '../CrashRecoveryService'
import { IncompleteRecoveryBatch } from '../RecoveryCoordination'
import { stableJson } from '../RecoveryPolicy'
import { getRecoveryHealth, resetRecoveryHealth } from '../RecoveryObservability'
import type { PreparedRecoverySuccessor } from '../RecoverySuccessor'

const backend = vi.hoisted(() => ({
  loadPendingRecoveryCheckpoints:vi.fn(), createRecoveryIncident:vi.fn(),
  reserveExpiredResumedReviews:vi.fn(), materializeSuccessorDiscards:vi.fn(), reopenExpiredRecoveredGames:vi.fn(),
  claimRecoverySuccessor:vi.fn(), loadSuccessorDiscard:vi.fn(), acceptSuccessorCheck:vi.fn(),
  applyRecoveredDiscard:vi.fn(), applyNextRecoveredDiscard:vi.fn(), dealRecoveredReplacements:vi.fn(),
  markRecoveryIncidentManualReview:vi.fn(), deriveRecoveryRefunds:vi.fn(),
  expireRecoveryIncidentAndRefund:vi.fn(), claimRecoveryIncident:vi.fn(),
}))
const alerts = vi.hoisted(()=>({emitAsync:vi.fn(), recoveryManualReview:vi.fn()}))
const rooms = vi.hoisted(()=>({createRoom:vi.fn()}))
vi.mock('../SupabaseService',()=>({SupabaseService:backend}))
vi.mock('../AlertService',()=>({AlertService:alerts}))
vi.mock('colyseus',()=>({matchMaker:rooms}))

const observer = {record:vi.fn()}
const request = {gameId:'juego',roomId:'mesa',sourceFence:4,checkpointVersion:7}
const command = {gameId:'juego',roomId:'mesa',sourceFence:4,operationId:'paso',actorId:'a',
  baseVersion:7,connected:['a','b'],cards:['1-O']}
const privateState = {gameState:{phase:'APUESTA_4_CARTAS',turnPlayerId:'anterior'},rosterUserIds:['a','b'],
  players:[{sessionId:'anterior',serverState:{supabaseUserId:'a'}}]}
const stateHash = createHash('sha256').update(stableJson(privateState)).digest('hex')
const checkpoint = {...request,privateState,stateHash,rosterUserIds:['a','b']}

afterEach(()=>{
  vi.useRealTimers()
  vi.resetAllMocks()
  resetRecoveryHealth()
})

it('ante una lectura parcial degrada la salud, alerta por cada partida y reintenta sin publicar ni pagar', async () => {
  vi.useFakeTimers()
  const service = new CrashRecoveryService(undefined,observer)
  const affected = [request,{gameId:'otra',roomId:'otra-sala'}]
  backend.loadPendingRecoveryCheckpoints.mockRejectedValueOnce(new IncompleteRecoveryBatch(affected))
    .mockResolvedValueOnce([checkpoint])
  backend.reopenExpiredRecoveredGames.mockResolvedValue(0)
  backend.reserveExpiredResumedReviews.mockRejectedValueOnce(Error('dato privado'))
  backend.createRecoveryIncident.mockResolvedValue({success:true})
  backend.markRecoveryIncidentManualReview.mockResolvedValue({success:true,status:'manual_review'})
  try {
    expect(await service.start()).toEqual({})
    expect(getRecoveryHealth().status).not.toBe('ok')
    expect(alerts.emitAsync).toHaveBeenCalledWith(expect.objectContaining({severity:'critical',category:'recovery_infrastructure'}))
    expect(alerts.recoveryManualReview.mock.calls).toEqual([['juego','mesa'],['otra','otra-sala']])
    expect(observer.record).toHaveBeenCalledWith(expect.objectContaining({errCode:'resumed_lease_scan_failed'}))
    expect(JSON.stringify(observer.record.mock.calls)).not.toContain('dato privado')
    await vi.advanceTimersByTimeAsync(999)
    expect(backend.createRecoveryIncident).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(getRecoveryHealth().status).toBe('ok')
    expect(backend.createRecoveryIncident).toHaveBeenCalledWith(expect.objectContaining({
      gameId:'juego',roomId:'mesa',causeCode:'process_restart',detectedAt:new Date(),
    }))
    expect(backend.markRecoveryIncidentManualReview).toHaveBeenCalledWith({
      gameId:'juego',reason:expect.stringContaining('evidencia financiera durable'),
    })
    expect(backend.claimRecoveryIncident).not.toHaveBeenCalled()
    expect(rooms.createRoom).not.toHaveBeenCalled()
    expect(backend.deriveRecoveryRefunds).not.toHaveBeenCalled()
    expect(backend.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(14_000)
    expect(backend.reopenExpiredRecoveredGames).toHaveBeenCalledTimes(2)
    expect(backend.loadPendingRecoveryCheckpoints).toHaveBeenCalledTimes(2)
    expect(backend.materializeSuccessorDiscards).toHaveBeenCalledTimes(2)
  } finally {
    service.stop()
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('exige al actor del turno y a cada transporte vigente antes de confirmar el sucesor',async () => {
  const service = new CrashRecoveryService(undefined,observer)
  const capture = {...request,fence:5,ownerId:'externo',stateHash,privateState} as unknown as PreparedRecoverySuccessor
  backend.claimRecoverySuccessor.mockResolvedValue(capture)
  backend.acceptSuccessorCheck.mockResolvedValue(true)
  expect(await service.prepareRecoverySuccessor(request)).toBe(capture)
  const ownerId = backend.claimRecoverySuccessor.mock.calls[0][0].ownerId
  const a = {sessionId:'s1'}, b = {sessionId:'s2'}
  const players = new Map([['s1',{supabaseUserId:'a',connected:true}],['s2',{supabaseUserId:'b',connected:true}]])
  const room = {roomId:'mesa',currentGameId:'juego', clients:[a,b],
    clientMap:new Map([['s1',a],['s2',b]]),state:{players}}
  const check = (client=a) => service.acceptConnectedSuccessorCheck(capture,room,client,'paso')
  expect(await check({...a})).toBe(false)
  expect(await check(b)).toBe(false)
  room.clients.pop()
  expect(await check()).toBe(false)
  room.clients.push(b)
  for (const id of ['a','ajeno']) {
    players.set('s2',{supabaseUserId:id,connected:true})
    expect(await check()).toBe(false)
  }
  players.set('s2',{supabaseUserId:'b',connected:false})
  expect(await check()).toBe(false)
  expect(backend.acceptSuccessorCheck).not.toHaveBeenCalled()
  players.set('s2',{supabaseUserId:'b',connected:true})
  expect(await check()).toBe(true)
  expect(backend.acceptSuccessorCheck).toHaveBeenCalledWith({
    gameId:'juego',roomId:'mesa',fence:5,checkpointVersion:7,stateHash,ownerId,actorId:'a',operationId:'paso',
  },{connected:['a','b'],canonical:stableJson(privateState)})
  expect(await service.acceptSuccessorCheck(capture,'a','legado')).toBe(true)
  expect(backend.acceptSuccessorCheck.mock.calls[1][1]).toBeUndefined()
  service.stop()
  await expect(check()).rejects.toThrow('Sucesor no disponible')
  await expect(service.acceptSuccessorCheck(capture,'a','otro')).rejects.toThrow()
  expect(backend.acceptSuccessorCheck).toHaveBeenCalledTimes(2)
})

it.each(['applyRecoveredDiscard','applyNextRecoveredDiscard','dealRecoveredReplacements'] as const)(
  '%s descarta confirmaciones tardías y no reenvía tras detener el proceso', async method => {
    const service = new CrashRecoveryService(undefined,observer)
    backend[method].mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    expect(await service[method](command)).toBe(false)
    const call = service[method](command)
    service.stop()
    await expect(call).rejects.toThrow('No se confirmó')
    await expect(service[method](command)).rejects.toThrow('no disponible')
    expect(backend[method]).toHaveBeenCalledTimes(2)
    expect(backend[method].mock.calls[0]).toEqual(backend[method].mock.calls[1])
    expect(backend[method].mock.calls[0][0]).toEqual({...command,ownerId:expect.stringMatching(/^[a-f0-9-]{36}$/)})
  },
)

it('una lectura que termina después del cierre no puede entregar estado privado',async () => {
  const service = new CrashRecoveryService(undefined,observer)
  backend.loadSuccessorDiscard.mockResolvedValueOnce(null).mockResolvedValueOnce({privateState})
  expect(await service.loadSuccessorDiscard(request)).toBeNull()
  const loading = service.loadSuccessorDiscard(request)
  const preparing = service.prepareRecoverySuccessor(request)
  service.stop()
  await expect(loading).rejects.toThrow('Carga del descarte no disponible')
  await expect(preparing).rejects.toThrow('Preparación de sucesor no disponible')
  await expect(service.loadSuccessorDiscard(request)).rejects.toThrow()
  expect(backend.loadSuccessorDiscard).toHaveBeenCalledTimes(2)
})
