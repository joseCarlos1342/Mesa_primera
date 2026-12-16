import assert from 'node:assert/strict'
import { test } from 'node:test'
import worker from '../coordination.mjs'

const url = 'https://redis-beta1.primerariveradalos4ases.com/v1/coordination'
const header = 'Cf-Access-Jwt-Assertion'
function request(target = url, method = 'POST', jwt = 'prueba') {
  return new Request(target, {
    method,
    headers: { [header]: jwt, 'Content-Type': 'application/json', 'X-Mesa-Signature': 'a'.repeat(64) },
    body: method === 'POST' ? '["prueba"]' : undefined,
  })
}

test('solo cuenta el contrato privado de coordinación', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw Error() })
  const limit = t.mock.fn()
  for (const req of [
    request(url, 'GET'), request(url + '?dato=1'), request(url + '/'), request(url, 'POST', ''),
    request(url.replace('https:', 'http:')), request('https://ejemplo.workers.dev/v1/coordination'),
  ]) {
    const res = await worker.fetch(req, { COORDINATION: { limit } })
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  assert.equal(limit.mock.callCount(), 0)
  assert.equal(upstream.mock.callCount(), 0)
})

test('un único contador para la ruta, sin registrar identidades ni modificar el cuerpo', async t => {
  const limit = t.mock.fn(async () => ({ success: true }))
  const upstream = t.mock.method(globalThis, 'fetch', async (req, opts) => {
    assert.equal(req.url, url)
    assert.equal(opts.redirect, 'manual')
    assert.equal(req.headers.get(header), 'prueba')
    assert.equal(await req.text(), '["prueba"]')
    return new Response('1', { headers: { 'X-Mesa-Signature': 'firmada' } })
  })
  const res = await worker.fetch(request(), { COORDINATION: { limit } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('X-Mesa-Signature'), 'firmada')
  assert.equal(await res.text(), '1')
  assert.deepEqual(limit.mock.calls.map(c => c.arguments), [[{ key: 'coordination' }]])
  assert.equal(upstream.mock.callCount(), 1)
})

test('cierra el paso con exceso, error o respuesta indeterminada del limitador', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw Error() })
  for (const [binding, status] of [
    [{ limit: async () => ({ success: false }) }, 429],
    [{ limit: async () => ({}) }, 503],
    [{ limit: async () => { throw Error('privado') } }, 503],
    [undefined, 503],
  ]) {
    const res = await worker.fetch(request(), { COORDINATION: binding })
    assert.equal(res.status, status)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(await res.text(), '')
  }
  assert.equal(upstream.mock.callCount(), 0)
})

test('no sigue redirecciones ni repite una operación incierta', async t => {
  const env = { COORDINATION: { limit: async () => ({ success: true }) } }
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://example.org'))
  assert.equal((await worker.fetch(request(), env)).status, 502)
  upstream.mock.mockImplementation(async () => { throw Error() })
  assert.equal((await worker.fetch(request(), env)).status, 503)
  assert.equal(upstream.mock.callCount(), 2)
})
