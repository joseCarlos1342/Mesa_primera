import { Client, type Room } from '@colyseus/sdk'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  assertLocalTargetsOnly, createLocalAccount, createLocalPlayers, getKnownGameIds, getLedgerForGame,
  getWallets, LOCAL_GAME_SERVER_URL, LOCAL_SUPABASE_URL, leaveTableByUI, psqlQuery, seatPlayerByUI,
  seedLocalTable, type WalletSnapshot,
} from './helpers/qa-etapa3'

type State = {
  phase: string
  turnPlayerId: string
  players: Map<string, { connected: boolean; nickname: string; chips: number; turnOrder: number; isReady: boolean }>
}
type Table = Room<State>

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
  const activated = await fetch(LOCAL_SUPABASE_URL + '/rest/v1/rpc/rotate_my_profile_device', {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', apikey: process.env.E2E_SUPABASE_SERVICE_ROLE_KEY!,
      Authorization: 'Bearer ' + login.access_token },
    body: '{}',
  })
  if (!activated.ok) throw new Error('No se confirmó la sesión (' + activated.status + ')')
  const activeDevice = await activated.json() as string

  return {
    userId: user.userId, nickname: user.username, deviceId: activeDevice, accessToken: login.access_token,
  }
}

type Identity = Awaited<ReturnType<typeof identity>>
type Peer = { account: Identity; room: Table; cards: string[] }

async function attach(account: Identity, name: string, id?: string, returning = false): Promise<Peer> {
  const client = new Client(LOCAL_GAME_SERVER_URL)
  const room = id
    ? await client.joinById<State>(id, { ...account, returnOnly: returning })
    : await client.create<State>('mesa', { ...account, tableName: name, maxPlayers: 7 })
  const peer: Peer = { account, room, cards: [] }
  room.reconnection.enabled = false
  room.onMessage('private-cards', (cards: string[]) => { peer.cards = cards })
  room.onMessage('paso-juego-choice', () => room.send('paso-juego-response', { llevaJuego: false }))
  room.onMessage('*', () => {})
  return peer
}

function agreedTurn(group: Peer[], phase: string, previous?: string) {
  const actor = group[0].room.state.turnPlayerId
  return !!actor && actor !== previous && group.every(({ room }) =>
    room.state?.phase === phase && room.state.turnPlayerId === actor && room.state.players.has(actor))
}

function actorOf(group: Peer[]) {
  const actor = group.find(({ room }) => room.sessionId === room.state.turnPlayerId)
  if (!actor) throw new Error('Falta el titular del turno')
  return actor
}

async function act(group: Peer[], phase: string, action: 'voy' | 'paso') {
  const { room } = actorOf(group)
  room.send('action', action === 'voy' ? { action, amount: 500_000 } : { action })
  await until('confirmar ' + action + ' en ' + phase, () =>
    agreedTurn(group, phase, room.sessionId) || group.every(p => p.room.state.phase !== phase))
}

async function checkDeal(group: Peer[], size: number, phase: string) {
  await until('recibir el reparto de ' + size + ' cartas', () =>
    agreedTurn(group, phase) && group.every(p => p.cards.length === size), 100_000)
  const cards = group.flatMap(p => p.cards)
  expect(cards.every(card => /^[1-7]-[OCEB]$/.test(card))).toBe(true)
  expect(new Set(cards).size).toBe(7 * size)
  for (const { room } of group) {
    expect(Array.from(room.state.players.values()).every(p => !('cards' in p))).toBe(true)
  }
}

async function occupancy(participants: string[], connected: number, reserved: number) {
  const count = reserved ? 3 : 0
  await expect.poll(async () => {
    const response = await fetch(LOCAL_GAME_SERVER_URL + '/health', { redirect: 'error' })
    if (!response.ok) return null
    const { activePlayers, activeRooms, activeGames, roomCountersReliable } = await response.json()
    return [activePlayers, activeRooms, activeGames, roomCountersReliable]
  }, { timeout: 12_000 }).toEqual([connected, count, count, true])
  await expect.poll(() => psqlQuery(
    "select count(*) from public.table_seats where user_id=any(:'ids'::uuid[])",
    { ids: `{${participants.join(',')}}` },
  )).toBe(String(reserved))
}

function verifySettlement(group: Peer[], winner: string, game: string, before: WalletSnapshot) {
  const ids = group.map(p => p.account.userId)
  expect(getKnownGameIds(ids)).toEqual([game])
  expect(psqlQuery("select status from public.games where id=:'game'", { game })).toBe('finished')
  const entries = getLedgerForGame(game)
  const after = getWallets(ids)
  expect(entries).toHaveLength(11)
  const references = new Set<string>()
  for (const entry of entries) {
    expect(ids.includes(entry.user_id)).toBe(true)
    expect(entry.reference_id).toBeTruthy()
    const change = entry.direction === 'credit' ? entry.amount_cents : -entry.amount_cents
    expect(entry.balance_after_cents - entry.balance_before_cents).toBe(change)
    references.add(entry.user_id + '/' + entry.reference_id)
  }
  expect(references.size).toBe(entries.length)
  for (const { account, room } of group) {
    const id = account.userId
    const rows = entries.filter(e => e.user_id === id)
    const bets = rows.filter(e => e.type === 'bet')
    expect(bets).toHaveLength(id === winner ? 2 : 1)
    expect(bets.every(e => e.direction === 'debit' && e.amount_cents === 500_000)).toBe(true)
    const net = rows.reduce((sum, row) => sum + (row.direction === 'credit' ? 1 : -1) * row.amount_cents, 0)
    expect(after[id]).toBe(before[id] + net)
    // El ganador recupera su aporte. La comisión del 5 % solo se cobra sobre los seis aportes rivales.
    expect(net).toBe(id === winner ? 2_850_000 : -500_000)
    expect(group.every(p => p.room.state.players.get(room.sessionId)?.chips === after[id])).toBe(true)
  }
  expect(entries.filter(e => e.type !== 'bet')).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'refund', user_id: winner, amount_cents: 500_000, direction: 'credit' }),
    expect.objectContaining({ type: 'win', user_id: winner, amount_cents: 3_500_000, direction: 'credit' }),
    expect.objectContaining({ type: 'rake', user_id: winner, amount_cents: 150_000, direction: 'debit' }),
  ]))
}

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

test('el límite de sincronización permite recuperar la plaza desde otra pestaña @multiplayer', async () => {
  test.setTimeout(90_000)
  assertLocalTargetsOnly()
  if (process.env.MESA_BETA_TARGET !== 'local') throw new Error('Se requiere el clon local de Beta 1')
  const tag = randomUUID().slice(0, 8)
  const { name } = await seedLocalTable('QA Lote 17 Sincronización ' + tag)
  const [one, two] = await Promise.all([identity(tag, 1), identity(tag, 2)])
  const users = [one.userId, two.userId]
  const before = getWallets(users)
  const { room: first } = await attach(one, name)
  const connections = [first]
  try {
    const { room: peer } = await attach(two, name, first.roomId)
    connections.push(peer)
    await until('ocupar dos plazas', () => connections.every(r => r.state?.players?.size === 2))
    let responses = 0
    first.onMessage('room-config', () => { responses++ })
    for (let group = 1; group <= 3; group++) {
      if (group > 1) await delay(5100)
      for (let i = 0; i < 12; i++) first.send('request-resync')
      // El rival confirma una acción posterior a la ráfaga en el mismo transporte.
      const ready = group !== 2
      first.send('toggleReady', { isReady: ready })
      await until('procesar las solicitudes y la acción', () =>
        responses >= 10 * group && peer.state.players.get(first.sessionId)?.isReady === ready)
      expect(responses).toBe(10 * group)
    }
    const vars = { uid: one.userId }
    const signals = () => psqlQuery(`select count(*), count(*) filter (where
      severity='warning' and session_id='omitida' and room_id is null and game_id is null
      and phase is null and evidence='{"reason":"burst"}'::jsonb)
      from public.anti_cheat_events where player_id=:'uid' and signal_type='resync_abuse'`, vars)
    const alerts = () => psqlQuery(`select count(*), count(*) filter (where severity='warning'
      and room_id is null and game_id is null and metadata='{}'::jsonb)
      from public.server_alerts where player_id=:'uid'::uuid and category='anti_cheat'`, vars)
    await expect.poll(signals).toBe('1|1')
    await expect.poll(alerts).toBe('1|1')
    first.connection.close()
    await until('reservar la plaza', () => peer.state.players.get(first.sessionId)?.connected === false)
    const { room: returned } = await attach(one, name, first.roomId, true)
    connections.push(returned)
    expect(returned.sessionId).not.toBe(first.sessionId)
    await until('sustituir el asiento anterior', () => peer.state.players.size === 2 &&
      !peer.state.players.has(first.sessionId) && peer.state.players.get(returned.sessionId)?.connected === true)
    for (const connection of [peer, returned]) {
      let confirmed = false
      connection.onMessage('room-config', () => { confirmed = true })
      connection.send('request-resync')
      await until('sincronizar ambas cuentas', () => confirmed, 5000)
    }
    expect(responses).toBe(30)
    expect(signals()).toBe('1|1')
    expect(alerts()).toBe('1|1')
    expect(getWallets(users)).toEqual(before)
  } finally {
    await Promise.allSettled(connections.filter(r => r.connection.isOpen).map(r => r.leave(true)))
  }
})

test('tres mesas llenas recuperan al titular del turno y liquidan 21 saldos @multiplayer', async () => {
  test.setTimeout(200_000)
  assertLocalTargetsOnly()
  if (process.env.MESA_BETA_TARGET !== 'local' || process.env.E2E_SCRIPTED_DEALS !== 'local') {
    throw new Error('La carga requiere el clon local de Beta 1')
  }
  const tag = randomUUID().slice(0, 8)
  const openings = [1, 3, 6]
  const tables = openings.map((): Peer[] => [])
  const peers = () => tables.flat()
  try {
    await test.step('Ocupar siete puestos en cada mesa', async () => {
      for (const [i, group] of tables.entries()) {
        const { name } = await seedLocalTable('QA Lote 17 Carga ' + tag + ' ' + i)
        for (let j = 1; j <= 7; j++) {
          const account = await identity(tag, 7 * i + j)
          group.push(await attach(account, name, group[0]?.room.roomId))
        }
      }
      await until('ver siete jugadores por mesa', () => peers().every(p => p.room.state?.players?.size === 7))
    })
    const ids = peers().map(p => p.account.userId)
    expect(new Set(ids).size).toBe(21)
    const before = getWallets(ids)
    await occupancy(ids, 21, 21)
    await test.step('Abrir tres piques simultáneos', async () => {
      for (const { room } of peers()) room.send('toggleReady', { isReady: true })
      await Promise.all(tables.map(group => checkDeal(group, 2, 'PIQUE')))
      await Promise.all(tables.map(async (group, i) => {
        for (let j = 0; j < openings[i]; j++) await act(group, 'PIQUE', 'voy')
      }))
    })
    const games = tables.map(group => {
      const known = getKnownGameIds(group.map(p => p.account.userId))
      expect(known).toHaveLength(1)
      return known[0]
    })
    expect(new Set(games).size).toBe(3)
    const entries = games.map(getLedgerForGame)
    for (const [i, opening] of entries.entries()) {
      expect(opening).toHaveLength(openings[i])
      expect(new Set(opening.map(e => e.user_id)).size).toBe(openings[i])
      expect(opening.every(e => e.type === 'bet' && e.direction === 'debit' && e.amount_cents === 500_000)).toBe(true)
    }
    const paid = getWallets(ids)
    const dropped = tables.map(actorOf)
    const seats = dropped.map(p => p.room.state.players.get(p.room.sessionId)!.turnOrder)
    const started = performance.now()
    await test.step('Conservar las tres reservas después del corte', async () => {
      await Promise.all(dropped.map(p => p.room.leave(false)))
      await until('observar la reserva en cada mesa', () => tables.every((group, i) => group.every(p =>
        p === dropped[i] || (p.room.state.players.size === 7 &&
          p.room.state.players.get(dropped[i].room.sessionId)?.connected === false))))
      await occupancy(ids, 18, 21)
    })
    await test.step('Volver al mismo turno con las mismas cartas y débitos', async () => {
      await Promise.all(tables.map(async (group, i) => {
        const old = dropped[i]
        const replacement = await attach(old.account, '', old.room.roomId, true)
        group[group.indexOf(old)] = replacement
        const id = replacement.room.sessionId
        await until('recuperar al titular', () => replacement.cards.length === 2 &&
          group.every(({ room }) => room.state?.phase === 'PIQUE' && room.state.turnPlayerId === id &&
            room.state.players.size === 7 && !room.state.players.has(old.room.sessionId) &&
            room.state.players.get(id)?.connected && room.state.players.get(id)?.turnOrder === seats[i] &&
            room.state.players.get(id)?.nickname === old.account.nickname))
        expect(replacement.cards.join() === old.cards.join()).toBe(true)
      }))
      expect(performance.now() - started).toBeLessThan(60_000)
      await occupancy(ids, 21, 21)
      expect(getWallets(ids)).toEqual(paid)
      expect(games.map(getLedgerForGame)).toEqual(entries)
    })
    await test.step('Completar las 28 cartas por mesa y cerrar con seis retiros', async () => {
      await Promise.all(tables.map(async (group, i) => {
        for (let j = openings[i]; j < 7; j++) await act(group, 'PIQUE', 'voy')
        await checkDeal(group, 4, 'APUESTA_4_CARTAS')
        const winner = actorOf(group).account.userId
        await act(group, 'APUESTA_4_CARTAS', 'voy')
        for (let j = 0; j < 6; j++) await act(group, 'APUESTA_4_CARTAS', 'paso')
        await until('volver al lobby', () => group.every(p => p.room.state.phase === 'LOBBY'))
        verifySettlement(group, winner, games[i], before)
      }))
    })
    await Promise.all(peers().map(p => p.room.leave()))
    await occupancy(ids, 0, 0)
  } finally {
    await Promise.allSettled(peers().filter(p => p.room.connection.isOpen).map(p => p.room.leave()))
  }
})
