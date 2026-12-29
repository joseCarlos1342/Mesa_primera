import { Client, type Room } from '@colyseus/sdk'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  assertLocalTargetsOnly, createLocalAccount, createLocalPlayers, getLedgerForGame, getWallets, LOCAL_GAME_SERVER_URL,
  LOCAL_SUPABASE_URL, leaveTableByUI, psqlQuery, seatPlayerByUI, seedLocalTable,
} from './helpers/qa-etapa3'

type State = {
  phase: string
  turnPlayerId: string
  players: Map<string, { chips: number, connected: boolean, isReady: boolean }>
}
type Table = Room<State>
type Seat = { client: Client, userId: string, room: Table, cards: string[] }

async function until(name: string, ready: () => boolean, timeout = 45_000) {
  const limit = performance.now() + timeout
  while (!ready()) {
    if (performance.now() > limit) throw new Error('Tiempo agotado al ' + name)
    await delay(10)
  }
}

async function identity(tag: string, index: number) {
  const user = await createLocalAccount(tag, index)
  const response = await fetch(LOCAL_SUPABASE_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', apikey: process.env.E2E_SUPABASE_SERVICE_ROLE_KEY! },
    body: JSON.stringify({ phone: user.phoneE164, password: user.pin }),
  })
  if (!response.ok) throw new Error('Acceso de prueba rechazado (' + response.status + ')')
  const login = await response.json() as { access_token: string, user: { id: string } }
  expect(login.user.id).toBe(user.userId)
  return {
    userId: user.userId, nickname: user.username, deviceId: user.deviceId, accessToken: login.access_token,
  }
}

function listen(room: Table, seat: Seat) {
  room.reconnection.enabled = false
  room.onMessage('*', () => {})
  room.onMessage('private-cards', (cards: string[]) => { seat.cards = cards })
  room.onMessage('paso-juego-choice', () => room.send('paso-juego-response', { llevaJuego: false }))
}

const actor = (seats: Seat[]) => seats.find(s => s.room.sessionId === seats[0].room.state.turnPlayerId)!
const settled = (seats: Seat[], phase: string) => seats.every(s =>
  s.room.state?.phase === phase && s.room.state.players.size === 7 &&
  s.room.state.turnPlayerId === seats[0].room.state.turnPlayerId) && !!actor(seats)

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

test('dos jugadores vuelven desde pestañas nuevas a una mesa llena sin ceder plazas @multiplayer', async ({ browser }) => {
  test.setTimeout(150_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const { name } = await seedLocalTable('QA Lote 17 Regreso ' + tag)
  const players = await createLocalPlayers(browser, 2, tag)
  const peers: Table[] = []
  const users = players.map(player => player.userId)
  try {
    const id = await seatPlayerByUI(players[0], name)
    expect(await seatPlayerByUI(players[1], name)).toBe(id)
    const addresses = players.map(player => player.page.url())
    for (let i = 3; i <= 7; i++) {
      const options = await identity(tag, i)
      const client = new Client(LOCAL_GAME_SERVER_URL)
      const room = await client.joinById<State>(id, options)
      room.reconnection.enabled = false
      room.onMessage('*', () => {})
      peers.push(room)
      users.push(options.userId)
    }
    const view = () => Array.from(peers[0].state.players.values())
    await until('ocupar las siete plazas', () => peers.every(peer => peer.state?.players?.size === 7))
    const original = Array.from(peers[0].state.players.keys()).filter(key => !peers.some(peer => peer.sessionId === key))
    expect(original).toHaveLength(2)
    const before = getWallets(users)
    const extra = await identity(tag, 8)
    await Promise.all(players.map(player => player.page.close()))
    await until('reservar ambos puestos', () => view().length === 7 && view().filter(player => !player.connected).length === 2)
    await expect(new Client(LOCAL_GAME_SERVER_URL).joinById(id, extra)).rejects.toThrow(/mesa (llena|completa)/i)
    const returned = await Promise.all(players.map(async (player, index) => {
      // Una pestaña nueva comparte la sesión autenticada, pero no el token de la sala.
      const page = await player.context.newPage()
      await page.goto(addresses[index])
      await expect(page.locator('[data-testid^="waiting-player-"]')).toHaveCount(7, { timeout: 20_000 })
      await expect(page.locator('[data-testid^="waiting-player-"]').filter({ hasText: '(tú)' })).toContainText(player.username)
      return { ...player, page }
    }))
    await until('sustituir exclusivamente los dos transportes cerrados', () => peers.every(peer =>
      peer.state.players.size === 7 && original.every(old => !peer.state.players.has(old)) &&
      Array.from(peer.state.players.values()).every(player => player.connected)))
    expect(getWallets(users)).toEqual(before)
    // Salir voluntariamente evita dejar dos reservas en gracia entre repeticiones.
    await Promise.all(returned.map(leaveTableByUI))
    await until('liberar las dos plazas', () => peers.every(peer => peer.state.players.size === 5))
  } finally {
    await Promise.allSettled(peers.map(peer => peer.leave()))
    await Promise.allSettled(players.map(player => player.context.close()))
  }
})

test('el límite de sincronización deja volver al titular y conserva el saldo de ambos @multiplayer', async () => {
  test.setTimeout(90_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const { name } = await seedLocalTable('QA Lote 17 Sincronización ' + tag)
  const [one, two] = await Promise.all([identity(tag, 1), identity(tag, 2)])
  const users = [one.userId, two.userId]
  const before = getWallets(users)
  const owner = new Client(LOCAL_GAME_SERVER_URL)
  const first = await owner.create<State>('mesa', { ...one, tableName: name, maxPlayers: 7 })
  const connections = [first]
  first.reconnection.enabled = false
  first.onMessage('*', () => {})
  try {
    const peer = await new Client(LOCAL_GAME_SERVER_URL).joinById<State>(first.roomId, two)
    connections.push(peer)
    peer.reconnection.enabled = false
    peer.onMessage('*', () => {})
    await until('confirmar dos plazas', () => connections.every(r => r.state?.players?.size === 2))
    let responses = 0
    let otherResponses = 0
    first.onMessage('room-config', () => { responses++ })
    peer.onMessage('room-config', () => { otherResponses++ })
    // El rival observa el cambio de preparación enviado después de cada lote.
    // Así se comprueba la respuesta sin suponer cuánto tarda el transporte.
    for (let group=1; group<=3; group++) {
      if (group > 1) await delay(5100)
      for (let i=0; i<12; i++) first.send('request-resync')
      const ready = group !== 2
      first.send('toggleReady', {isReady:ready})
      await until('procesar el lote de solicitudes', () =>
        responses >= 10*group && peer.state.players.get(first.sessionId)?.isReady === ready)
      expect(responses).toBe(10*group)
    }
    peer.send('request-resync')
    await until('responder al segundo jugador', () => otherResponses > 0)
    const vars = { uid:one.userId }
    const signals = () => psqlQuery(`select count(*), count(*) filter (where
      severity='warning' and session_id='omitida' and room_id is null and game_id is null
      and phase is null and evidence='{"reason":"burst"}'::jsonb)
      from public.anti_cheat_events where player_id=:'uid' and signal_type='resync_abuse'`, vars)
    const alerts = () => psqlQuery(`select count(*), count(*) filter (where severity='warning'
      and room_id is null and game_id is null and metadata='{}'::jsonb)
      from public.server_alerts where player_id=:'uid'::uuid and category='anti_cheat'`, vars)
    await expect.poll(signals).toBe('1|1')
    await expect.poll(alerts).toBe('1|1')
    const token = first.reconnectionToken
    first.connection.close()
    await until('reservar la plaza', () => peer.state.players.get(first.sessionId)?.connected === false)
    const returned = await owner.reconnect<State>(token)
    connections.push(returned)
    returned.reconnection.enabled = false
    returned.onMessage('*', () => {})
    expect(returned.sessionId).toBe(first.sessionId)
    await until('confirmar la reconexión', () => peer.state.players.get(returned.sessionId)?.connected === true)
    let restored = false
    returned.onMessage('room-config', () => { restored = true })
    returned.send('request-resync')
    await until('recibir la configuración después de volver', () => restored, 5000)
    expect(peer.state.players.size).toBe(2)
    expect(responses).toBe(30)
    expect(signals()).toBe('1|1')
    expect(alerts()).toBe('1|1')
    expect(getWallets(users)).toEqual(before)
  } finally {
    await Promise.allSettled(connections.filter(r => r.connection.isOpen).map(r => r.leave(true)))
  }
})

test('tres mesas simultáneas con siete conexiones, reconexión y liquidación @multiplayer', async ({}, info) => {
  test.setTimeout(240_000)
  assertLocalTargetsOnly()
  const seats: Seat[] = []
  const latency: Record<string, number[]> = { entrada: [], reconexion: [], jugada: [] }
  async function open(index: number) {
    const tag = randomUUID().slice(0, 8)
    const { name, tableId } = await seedLocalTable(`QA Lote 17 Carga ${tag} ${index}`)
    const team: Seat[] = []
    for (let i = 0; i < 7; i++) {
      const options = await identity(tag, i + 1)
      const client = new Client(LOCAL_GAME_SERVER_URL)
      const start = performance.now()
      const room = i === 0
        ? await client.create<State>('mesa', { ...options, maxPlayers: 7, tableName: name })
        : await client.joinById<State>(team[0].room.roomId, options)
      latency.entrada.push(performance.now() - start)
      const seat = { client, room, userId: options.userId, cards: [] }
      listen(room, seat)
      team.push(seat)
      seats.push(seat)
    }
    return { team, tableId }
  }
  try {
    const tables = await Promise.all([0, 1, 2].map(open))
    expect(new Set(tables.map(t => t.team[0].room.roomId)).size).toBe(3)
    await until('sincronizar las 21 plazas', () => seats.every(s => s.room.state?.players?.size === 7))
    for (const seat of seats) seat.room.send('toggleReady', { isReady: true })
    await until('repartir en las tres mesas', () => tables.every(t => settled(t.team, 'PIQUE')) &&
      seats.every(s => s.cards.length === 2), 120_000)

    await Promise.all(tables.map(async ({ team }) => {
      const current = actor(team)
      const hand = [...current.cards]
      const previous = current.room
      const token = previous.reconnectionToken
      const peer = team.find(s => s !== current)!
      previous.connection.close()
      await until('detectar la pérdida del enlace', () =>
        peer.room.state.players.get(previous.sessionId)?.connected === false)
      const start = performance.now()
      current.cards = []
      current.room = await current.client.reconnect<State>(token)
      listen(current.room, current)
      current.room.send('request-resync')
      await until('recuperar el turno', () => current.cards.length === 2 && settled(team, 'PIQUE') &&
        team.every(s => s.room.state.players.get(current.room.sessionId)?.connected === true))
      latency.reconexion.push(performance.now() - start)
      expect(actor(team).userId).toBe(current.userId)
      expect(current.cards).toEqual(hand)
      expect(new Set(team.flatMap(s => s.cards)).size).toBe(14)
    }))

    await Promise.all(tables.map(async ({ team, tableId }) => {
      const game = psqlQuery("select id from public.games where status='in_progress' and table_id=:'t'::uuid", { t: tableId })
      expect(game).toMatch(/^[a-f0-9-]{36}$/)
      let opener = ''
      for (const phase of ['PIQUE', 'APUESTA_4_CARTAS']) {
        const turns = new Set<string>()
        for (let turn = 0; turn < 7; turn++) {
          // Catorce cartas, una cada tres segundos, más el cierre del reparto.
          const nextPhase = phase === 'APUESTA_4_CARTAS' && turn === 0
          await until('preparar ' + phase, () => settled(team, phase), nextPhase ? 75_000 : 15_000)
          const current = actor(team)
          if (nextPhase) {
            opener = current.userId
            await until('recibir las cuatro cartas', () => team.every(s => s.cards.length === 4))
            expect(new Set(team.flatMap(s => s.cards)).size).toBe(28)
          }
          turns.add(current.userId)
          const start = performance.now()
          current.room.send('action', phase === 'PIQUE' || turn === 0
            ? { action: 'voy', amount: 500_000 } : { action: 'paso' })
          await until('propagar ' + phase + ' en el turno ' + turn, () => team.every(s =>
            s.room.state.phase !== phase || s.room.state.turnPlayerId !== current.room.sessionId))
          latency.jugada.push(performance.now() - start)
        }
        expect(turns.size).toBe(7)
      }
      await expect.poll(() => psqlQuery("select status from public.games where id=:'game'::uuid", { game }),
        { timeout: 30_000 }).toBe('finished')
      const ledger = getLedgerForGame(game)
      // Siete piques y una apuesta principal sin rival. Se devuelve solo esa
      // apuesta. El ganador recibe el pique y paga la comisión de la mesa.
      expect(ledger).toHaveLength(11)
      expect(new Set(ledger.filter(r => r.reference_id).map(r => r.user_id + ':' + r.reference_id)).size)
        .toBe(ledger.filter(r => r.reference_id).length)
      const wallets = getWallets(team.map(s => s.userId))
      for (const { userId } of team) {
        const bets = ledger.filter(r => r.user_id === userId && r.type === 'bet' && r.direction === 'debit')
        expect(bets.map(r => r.amount_cents)).toEqual(userId === opener ? [500_000, 500_000] : [500_000])
        expect(wallets[userId]).toBe(userId === opener ? 12_850_000 : 9_500_000)
      }
      expect(ledger).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'refund', direction: 'credit', amount_cents: 500_000, user_id: opener }),
        expect.objectContaining({ type: 'win', direction: 'credit', amount_cents: 3_500_000, user_id: opener }),
        expect.objectContaining({ type: 'rake', direction: 'debit', amount_cents: 150_000, user_id: opener }),
      ]))
      await until('sincronizar las fichas de los siete clientes', () => team.every(view => team.every(s =>
        view.room.state.players.get(s.room.sessionId)?.chips === wallets[s.userId])))
    }))
    await info.attach('latencias-ms', { contentType: 'application/json', body: JSON.stringify(latency) })
  } finally {
    await Promise.allSettled(seats.map(s => s.room.leave(true)))
  }
})
