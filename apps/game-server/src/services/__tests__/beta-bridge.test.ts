import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBridge, bridgeConfig } from '../beta-bridge'

const origin = 'https://redis-beta1.example.org'
const secret = 'a'.repeat(64)
const sign = (s: string) => createHmac('sha256', Buffer.from(secret, 'hex')).update(s).digest('hex')
const id = randomUUID()
const sms = 'beta_sms:register:' + id
const pin = 'beta_pin:recovery:' + id
const phone = '+570000000000'
const db = {
  set: vi.fn(), get: vi.fn(), getdel: vi.fn(), setex: vi.fn(), publish: vi.fn(), expire: vi.fn(), eval: vi.fn(),
}
let server: ReturnType<typeof createBridge>
let url: string

beforeEach(async () => {
  vi.resetAllMocks()
  db.set.mockResolvedValue('OK')
  server = createBridge(db, { origin, secret })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/coordination'
})
afterEach(() => { server.closeAllConnections(); server.close() })

function send(body: string, signature = sign('request:' + origin + ':' + body)) {
  return fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-mesa-signature': signature } })
}
function packet(...args: unknown[]) { return JSON.stringify([Date.now(), randomUUID(), ...args]) }

describe('servicio privado de coordinación de Beta 1', () => {
  it('solo arranca con identidad, origen y contraseña específicos', () => {
    const env = { MESA_BETA_TARGET: 'beta1-demo', MESA_BETA_REDIS_KEY: secret,
      MESA_BETA_REDIS_ORIGIN: origin, MESA_BETA_BRIDGE_PASSWORD: 'b'.repeat(64) }
    expect(bridgeConfig(env)).toMatchObject({ origin, secret })
    for (const invalid of [{ MESA_BETA_TARGET: 'main' }, { MESA_BETA_REDIS_KEY: '' }, { REDIS_URL: 'otro' },
      { MESA_BETA_REDIS_ORIGIN: 'https://otra.example.org' }, { MESA_BETA_BRIDGE_PASSWORD: secret }]) {
      expect(() => bridgeConfig({ ...env, ...invalid })).toThrow()
    }
  })

  it('rechaza rutas, cuerpo excesivo, firma incorrecta, fechas y repeticiones', async () => {
    expect((await fetch(url)).status).toBe(404)
    expect((await send('x'.repeat(4100))).status).toBe(413)
    expect((await send(packet('get', sms), '0'.repeat(64))).status).toBe(401)
    expect((await send(packet('get', sms), '')).status).toBe(401)
    expect((await send('{')).status).toBe(400)
    for (const delta of [-60000,60000]) {
      expect((await send(JSON.stringify([Date.now()+delta, id, 'get', sms]))).status).toBe(400)
    }
    expect(db.set).not.toHaveBeenCalled()
    db.set.mockResolvedValueOnce(null)
    expect((await send(packet('consume', pin))).status).toBe(409)
    expect(db.getdel).not.toHaveBeenCalled()
  })

  it('limita los comandos y separa contadores, voz, sesiones, supervisión y permisos', async () => {
    for (const op of [
      ['eval','script'], ['get',pin], ['get','bull:cola'], ['get',sms,'extra'], ['consume','voice-muted:sala:'+id],
      ['renew',sms,-1], ['renew',pin,600], ['put',sms,600,'invalido'], ['put',pin,600,phone],
      ['put','supervision:sala:'+id,60,JSON.stringify({roomId:'otra',adminId:id})],
      ['count','supervision:sala',60], ['count','auth:intento',0], ['publish','wallet_credit','{}'],
      ['publish','session_kick','{}'], ['publish','session_kick','{'], ['get',null],
    ]) expect((await send(packet(...op))).status).toBe(400)
    expect(db.set).not.toHaveBeenCalled()
  })

  it('firma el resultado para la petición y no filtra errores de Redis', async () => {
    db.get.mockResolvedValueOnce(phone).mockRejectedValueOnce(new Error('secreto'))
    const body = packet('get',sms)
    const response = await send(body)
    expect(await response.json()).toEqual(phone)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('x-mesa-signature')).toBe(sign('response:' + sign('request:' + origin + ':' + body) + ':' + JSON.stringify(phone)))
    const bad = await send(packet('get',sms))
    expect(bad.status).toBe(503)
    expect(await bad.text()).not.toContain('secreto')
  })

  it('acepta únicamente los contratos de la web', async () => {
    db.setex.mockResolvedValue('OK')
    db.getdel.mockResolvedValue(id)
    db.eval.mockResolvedValue(1)
    db.expire.mockResolvedValue(1)
    db.publish.mockResolvedValue(0)
    db.get.mockResolvedValue(null)
    for (const op of [
      ['put',sms,600,phone], ['put',pin,600,id], ['get','voice-muted:sala:'+id],
      ['put','supervision:sala:'+id,60,JSON.stringify({roomId:'sala',adminId:id})],
      ['renew',sms,600], ['consume',pin], ['count','beta1:support:write:ip:::1',60],
      ['count','rate_limit:admin-rooms:'+id,60],
      ['publish','session_kick',JSON.stringify({userId:id,deviceId:id})],
    ]) expect((await send(packet(...op))).status).toBe(200)
    expect(db.getdel).toHaveBeenCalledWith(pin)
    expect(db.set).toHaveBeenCalledWith(expect.stringMatching(/^bridge:nonce:/),'1','EX',35,'NX')
  })
})
