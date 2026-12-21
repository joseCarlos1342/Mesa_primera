import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import type { MesaRoom } from '../apps/game-server/src/rooms/MesaRoom'

type Client = {
  emit: (name: string, data: unknown, reply?: (result: unknown) => void) => void
  on: (name: string, fn: (value: unknown) => void) => void
  disconnect: () => void
}
declare global {
  interface Window {
    io: (name: string, config: object) => Client
    community: Client
    updates: Record<string, unknown>
  }
}

async function connect(page: Page, origin: string, user: string, waiting = false) {
  await page.goto(origin)
  await page.evaluate(({ user, waiting }) => {
    window.updates = {}
    window.community = window.io('/community', { auth: { user, waiting } })
    for (const event of ['presence', 'message', 'history', 'notice', 'invitation', 'answered', 'join', 'connect_error']) {
      window.community.on(event, data => { window.updates[event] = event === 'connect_error' ? true : data })
    }
  }, { user, waiting })
}

function push(page: Page, name: string, value: unknown) {
  return page.evaluate(({ name, value }) => { window.community.emit(name, value) }, { name, value })
}
function directory(page: Page, filter: object) {
  return page.evaluate(value => new Promise(resolve => window.community.emit('directory', value, resolve)), filter)
}
function event(page: Page, name: string) {
  return page.evaluate(key => window.updates[key], name)
}

// Servidor de un solo uso. Solo se sustituyen las identidades y la consulta de saldo.
// Redis escucha en un socket privado, sin compartir la instancia de desarrollo.
test('comunidad con tres cuentas, dos pestañas, invitación y reserva @multiplayer', async ({ browser }) => {
  const dir = await mkdtemp(join(tmpdir(), 'mesa-chat-'))
  const path = join(dir, 'redis.sock')
  const child = spawn('redis-server', ['--port', '0', '--unixsocket', path, '--save', '', '--appendonly', 'no'])
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Redis local no respondió')), 5000)
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Redis local no pudo arrancar')))
    child.stdout.on('data', line => { if (/ready to accept connections/i.test(String(line))) { clearTimeout(timeout); resolve() } })
  })
  const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext()))
  const http = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<script src="/socket.io/socket.io.js"></script>')
  })
  const { Server } = createRequire(join(__dirname, '../apps/game-server/package.json'))('socket.io')
  const io = new Server(http)
  const previous = process.env.REDIS_URL
  process.env.REDIS_URL = path
  const { redis } = await import('../apps/game-server/src/services/redis')
  const { SupabaseService } = await import('../apps/game-server/src/services/SupabaseService')
  const { installCommunity } = await import('../apps/game-server/src/services/community')
  const { updateCommunityTable } = await import('../apps/game-server/src/services/community-tables')
  const { saveMessage, recentMessages } = await import('../apps/game-server/src/services/community-store')
  const originalProfile = SupabaseService.communityProfile
  const originalDirectory = SupabaseService.directoryPlayers
  const originalBalance = SupabaseService.getWalletBalance
  const seat = { supabaseUserId: 'Ana', connected: true }
  const room = { roomId: 'test', metadata: { tableName: 'Club', minEntry: 500_000 },
    state: { phase: 'LOBBY', countdown: -1, maxPlayers: 3, minPique: 100_000, players: new Map([['one', seat]]) } }
  const publish = (disposed = false) => updateCommunityTable(room as unknown as MesaRoom, disposed)
  try {
    await ready
    SupabaseService.communityProfile = async name => ({ name, avatar: null })
    SupabaseService.directoryPlayers = async (me, filter) =>
      ['Ana', 'Bob', 'Carla', 'Luis'].filter(id => id !== me && ('id' in filter ? filter.id === id : id.includes(filter.query)))
        .map(id => ({ id, name: id, avatar: null }))
    SupabaseService.getWalletBalance = async () => 1_000_000
    const channel = io.of('/community')
    channel.use((socket: { data: Record<string, unknown>; handshake: { auth: { user: string } } }, next: () => void) => {
      const user = socket.handshake.auth.user
      socket.data.identity = { userId: user, role: user === 'Admin' ? 'admin' : 'player', exp: 4_000_000_000 }
      next()
    })
    installCommunity(channel, () => true)
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('Puerto local no disponible')
    const origin = 'http://127.0.0.1:' + address.port
    const [ana, bob, carla] = await Promise.all(contexts.map(ctx => ctx.newPage()))
    const tab = await contexts[0].newPage()
    const admin = await contexts[2].newPage()
    await Promise.all([connect(ana, origin, 'Ana'), connect(tab, origin, 'Ana'), connect(bob, origin, 'Bob'),
      connect(carla, origin, 'Carla'), connect(admin, origin, 'Admin')])
    await expect.poll(() => event(admin, 'connect_error')).toBe(true)
    await expect.poll(() => event(carla, 'presence')).toMatchObject({ online: 3, seated: 0 })
    expect(await directory(ana, { page: 0, query: '' })).toMatchObject({ players: [
      { name: 'Bob', online: true }, { name: 'Carla', online: true }, { name: 'Luis', online: false },
    ] })
    await push(bob, 'search', true)
    await expect.poll(() => event(ana, 'presence')).toMatchObject({ available: [{ name: 'Bob' }] })
    const { available: [guest] } = await event(ana, 'presence') as { available: { key: string }[] }
    await push(ana, 'invite', { key: guest.key, roomId: 'test' })
    await expect.poll(() => event(ana, 'notice')).toMatch(/Solo puedes invitar/)
    await push(carla, 'say', '¿Vamos?')
    await expect.poll(() => event(ana, 'message')).toMatchObject({ text: '¿Vamos?', name: 'Carla' })
    publish()
    await expect.poll(() => event(tab, 'presence')).toMatchObject({ blocked: true, online: 3, seated: 1 })
    await push(bob, 'say', 'Vamos')
    await expect.poll(() => event(carla, 'message')).toMatchObject({ text: 'Vamos' })
    expect(await event(tab, 'message')).toMatchObject({ text: '¿Vamos?' })
    await connect(ana, origin, 'Ana', true)
    await expect.poll(() => event(ana, 'presence')).toMatchObject({ blocked: true })
    await push(ana, 'invite', { key: guest.key, roomId: 'test' })
    await expect.poll(() => event(bob, 'invitation')).toMatchObject({ table: 'Club', from: 'Ana', entry: 500_000 })
    const first = await event(bob, 'invitation') as { id: string }
    await push(bob, 'answer', { id: first.id, accept: false })
    await expect.poll(() => event(bob, 'answered')).toBe(first.id)
    expect(await event(bob, 'join')).toBeUndefined()
    await push(ana, 'invite', { key: guest.key, roomId: 'test' })
    await expect.poll(() => event(bob, 'invitation')).not.toMatchObject({ id: first.id })
    const second = await event(bob, 'invitation') as { id: string }
    room.state.maxPlayers = 1
    await push(bob, 'answer', { id: second.id, accept: true })
    await expect.poll(() => event(bob, 'notice')).toMatch(/ya no está disponible/)
    expect(await event(bob, 'join')).toBeUndefined()
    room.state.maxPlayers = 3
    await push(ana, 'invite', { key: guest.key, roomId: 'test' })
    await expect.poll(() => event(bob, 'invitation')).not.toMatchObject({ id: second.id })
    const invite = await event(bob, 'invitation') as { id: string }
    await push(bob, 'answer', { id: invite.id, accept: true })
    await expect.poll(() => event(bob, 'join')).toMatchObject({ roomId: 'test' })
    expect(await directory(carla, { roomId: 'test', seat: 'one' })).toBeNull()
    room.state.players.set('two', { supabaseUserId: 'Bob', connected: true })
    publish()
    expect(await directory(ana, { roomId: 'test', seat: 'two' })).toMatchObject({ players: [{ id: 'Bob' }] })
    expect(await directory(tab, { page: 0, query: '' })).toBeNull()
    room.state.players.delete('two')
    seat.connected = false
    publish()
    await expect.poll(() => event(carla, 'presence')).toMatchObject({ online: 2, seated: 0 })
    seat.connected = true
    publish()
    await expect.poll(() => event(carla, 'presence')).toMatchObject({ online: 3, seated: 1 })
    await bob.close()
    await expect.poll(() => event(carla, 'presence')).toMatchObject({ available: [], online: 2 })
    const now = Date.now()
    for (let i = 0; i < 51; i++) await saveMessage({ key: 'b', name: 'Bob', avatar: null }, String(i), now + i)
    expect(await recentMessages(now + 51)).toHaveLength(50)
    expect(await recentMessages(now + 900_050)).toEqual([])
  } finally {
    await Promise.all(contexts.map(ctx => ctx.close()))
    publish(true)
    io.close()
    redis.disconnect()
    SupabaseService.communityProfile = originalProfile
    SupabaseService.directoryPlayers = originalDirectory
    SupabaseService.getWalletBalance = originalBalance
    if (previous === undefined) delete process.env.REDIS_URL
    else process.env.REDIS_URL = previous
    if (child.kill()) await once(child, 'exit')
    await rmdir(dir)
  }
})
