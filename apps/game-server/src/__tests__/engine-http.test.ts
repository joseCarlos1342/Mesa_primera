import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import express from 'express'
import { Server } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setDraining, setEngineReady } from '../runtime-state'
import configuration from '../app.config'

const deps = vi.hoisted(() => ({
  query:vi.fn(), list:vi.fn(), load:vi.fn(), cleanup:vi.fn(), send:vi.fn(),
  controller:{DEFAULT_CORS_HEADERS:{'Access-Control-Allow-Origin':'*'}, getCorsHeaders:vi.fn()},
}))
vi.mock('colyseus', () => ({
  matchMaker:{query:deps.query,controller:deps.controller}, LobbyRoom:class {},
  defineRoom:() => ({enableRealtimeListing:vi.fn()}), defineServer:(value:unknown) => value,
}))
vi.mock('@colyseus/ws-transport', () => ({
  WebSocketTransport:class { constructor(public options:unknown) {} },
}))
vi.mock('../rooms/BetaMesaRoom', () => ({BetaMesaRoom:class {}}))
vi.mock('../services/ReplayFileService', () => ({
  ReplayFileService:{startCleanupJob:deps.cleanup, list:deps.list, load:deps.load},
}))
vi.mock('../services/socket', () => ({emitBroadcastToClients:deps.send}))
vi.mock('../services/admin-rooms', () => ({adminRooms:vi.fn()}))
vi.mock('../services/LiveKitAuthorizationService', () => ({createLiveKitAuthorizationHandler:()=>vi.fn()}))

// Se sustituye el montaje de Colyseus. Peticiones, validación de cabeceras,
// parser de JSON y middleware de errores pasan por la aplicación Express real.
const config = configuration as unknown as {
  express:(app:express.Express)=>void
  transport:{options:{
    server?:Server
    verifyClient:(info:object, accept:(allowed:boolean,status?:number)=>void)=>void
  }}
}
const headers = {'x-internal-secret':randomUUID()}
let server:Server
let origin:string

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubEnv('INTERNAL_API_SECRET',headers['x-internal-secret'])
  const app = express()
  config.express(app)
  app.use((_error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction) => {
    res.status(400).json({error:'parser'})
  })
  server = config.transport.options.server ?? new Server()
  server.on('request',app)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Falta puerto de prueba')
  origin = 'http://127.0.0.1:'+address.port
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(()=>resolve()))
  server.removeAllListeners('request')
  setDraining(false)
  setEngineReady(false)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('una sesión de administrador sin autorización interna no puede listar ni leer archivos privados',async () => {
  for (const path of ['/api/replays','/api/replays/g1']) {
    const denied = await fetch(origin+path,{headers:{authorization:'Bearer admin-sintetico'}})
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ok:false,error:'Forbidden'})
  }
  expect(deps.list).not.toHaveBeenCalled()
  expect(deps.load).not.toHaveBeenCalled()
  deps.list.mockReturnValue([{gameId:'g1'}])
  const list = await fetch(origin+'/api/replays?roomId=mesa1&limit=501',{headers})
  expect(await list.json()).toEqual({ok:true,count:1,data:[{gameId:'g1'}]})
  expect(deps.list).toHaveBeenCalledWith({roomId:'mesa1',limit:500})
  await fetch(origin+'/api/replays',{headers})
  expect(deps.list).toHaveBeenLastCalledWith({roomId:undefined,limit:100})
  deps.load.mockReturnValueOnce(null).mockReturnValueOnce({gameId:'g1'})
  expect((await fetch(origin+'/api/replays/g0',{headers})).status).toBe(404)
  const game = await fetch(origin+'/api/replays/g1',{headers})
  expect(await game.json()).toEqual({ok:true,data:{gameId:'g1'}})
  expect(deps.load).toHaveBeenLastCalledWith('g1')
  expect(deps.cleanup).toHaveBeenCalledTimes(1)
})

it('el anuncio exige credencial y contenido completo, y conserva la fecha de emisión',async () => {
  const input = {broadcastId:'1',type:'info',title:'Mesa',body:'En pausa'}
  const post = (data:object, auth:Record<string,string>=headers) => fetch(origin+'/api/internal/broadcast',{
    method:'POST',headers:{'content-type':'application/json',...auth},body:JSON.stringify(data),
  })
  expect((await post(input,{})).status).toBe(403)
  for (const key of Object.keys(input)) {
    expect((await post({...input,[key]:''})).status).toBe(400)
  }
  expect(deps.send).not.toHaveBeenCalled()
  const createdAt = '2026-12-22T08:00:00.000Z'
  expect((await post({...input,createdAt})).status).toBe(200)
  expect(deps.send).toHaveBeenCalledWith({...input,createdAt})
  const before = Date.now()
  await post(input)
  expect(deps.send).toHaveBeenCalledTimes(2)
  expect(Date.parse(deps.send.mock.calls[1][0].createdAt)).toBeGreaterThanOrEqual(before)
  vi.stubEnv('INTERNAL_API_SECRET',undefined)
  expect((await post(input)).status).toBe(403)
  expect(deps.send).toHaveBeenCalledTimes(2)
})

it('LiveKit devuelve un error controlado ante JSON incompleto y las demás rutas delegan',async () => {
  for (const route of ['livekit/authorize','broadcast']) {
    const response = await fetch(origin+'/api/internal/'+route,{
      method:'POST',headers:{'content-type':'application/json',...headers},body:'{"dato":',
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual(route === 'broadcast' ? {error:'parser'} : {ok:false,error:'Invalid request'})
  }
  expect(deps.send).not.toHaveBeenCalled()
})

it('filtra el origen antes del enrutador y mantiene presupuestos separados para HTTP, matchmaking y WebSocket',async () => {
  vi.stubEnv('MESA_BETA_TARGET','local')
  const now = Date.now()
  vi.spyOn(Date,'now').mockReturnValue(Math.floor(now/60_000)*60_000+120_000)
  const trusted = 'http://localhost:3000'
  const other = 'https://otro.invalid'
  expect(deps.controller.DEFAULT_CORS_HEADERS).not.toHaveProperty('Access-Control-Allow-Origin')
  expect(deps.controller.getCorsHeaders(new Headers({origin:trusted}))).toEqual({Vary:'Origin','Access-Control-Allow-Origin':trusted})
  expect(deps.controller.getCorsHeaders(new Headers({origin:other}))).toEqual({Vary:'Origin'})
  expect(deps.controller.getCorsHeaders(new Headers())).toEqual({Vary:'Origin'})
  const denied = await fetch(origin+'/live',{headers:{origin:other}})
  expect(denied.status).toBe(403)
  for (let i=0;i<60;i++) {
    const live = await fetch(origin+'/live',{headers:{origin:trusted}})
    expect(live.status).toBe(200)
    await live.text()
  }
  const blocked = await fetch(origin+'/live')
  expect(blocked.status).toBe(429)
  expect(blocked.headers.get('Retry-After')).toBe('60')
  expect((await fetch(origin+'/matchmake/mesa')).status).toBe(404)
  const accept = vi.fn()
  const verify = (origin:string) => config.transport.options.verifyClient({req:{headers:{origin},socket:{remoteAddress:'127.0.0.1'}}},accept)
  verify(other)
  expect(accept).toHaveBeenLastCalledWith(false,403)
  for (let i=0;i<60;i++) {
    verify(trusted)
    expect(accept).toHaveBeenLastCalledWith(true)
  }
  verify(trusted)
  expect(accept).toHaveBeenLastCalledWith(false,429)
})

it('solo admite tráfico tras la recuperación y conserva como activa la mesa en gracia',async () => {
  vi.stubEnv('MESA_BETA_TARGET','local')
  deps.query.mockResolvedValue([{metadata:{activePlayers:0,totalReservedSeats:1}}])
  expect((await fetch(origin+'/ready')).status).toBe(503)
  setEngineReady(true)
  const ready = await fetch(origin+'/health')
  expect(ready.status).toBe(200)
  expect(await ready.json()).toMatchObject({activeGames:1,activePlayers:0,activeRooms:1,status:'ok'})
  setDraining(true)
  const draining = await fetch(origin+'/ready')
  expect(draining.status).toBe(503)
  expect(await draining.json()).toMatchObject({status:'draining'})
})
