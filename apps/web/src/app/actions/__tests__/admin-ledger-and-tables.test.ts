import {
  getLedgerEntries,
  getUserLedger,
  getUserProfile,
  getUsersWithBalances,
} from '../admin-ledger'
import {
  cleanupStaleGames,
  createCustomTable,
  createTable,
  deleteTable,
  getActiveGames,
  getLobbyTables,
  getTableFinancials,
  getTablesList,
  kickPlayer,
  setGameStatus,
  toggleTableActive,
  updateTable,
} from '../admin-tables'
import { checkDistributedRateLimit } from '@/utils/redis'
import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { logAdminAction } from '../admin-audit'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/utils/redis', () => ({ checkDistributedRateLimit: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('../admin-audit', () => ({ logAdminAction: jest.fn() }))

const adminUser = { id: 'admin-123' }

function auth(user: { id: string } | null = adminUser, error: unknown = null) {
  return { mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user }, error }) }
}

function roleQuery(role = 'admin') {
  const single = jest.fn().mockResolvedValue({ data: { role }, error: null })
  const eq = jest.fn().mockReturnValue({ single })
  const select = jest.fn().mockReturnValue({ eq })
  return { select, eq, single }
}

function queuedSupabase(queues: Record<string, unknown[]>, rpc = jest.fn(), authMock = auth()) {
  return {
    auth: authMock,
    rpc,
    from: jest.fn((table: string) => {
      const query = queues[table]?.shift()
      if (!query) throw new Error(`Unexpected table query: ${table}`)
      return query
    }),
  }
}

function orderLimitQuery(data: unknown[], error: unknown = null) {
  const limit = jest.fn().mockResolvedValue({ data, error })
  const order = jest.fn().mockReturnValue({ limit })
  const select = jest.fn().mockReturnValue({ order })
  return { select, order, limit }
}

describe('admin ledger actions', () => {
  beforeEach(() => jest.clearAllMocks())

  it('rejects ledger reads for non-admin users', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery('player')] }))

    await expect(getLedgerEntries()).rejects.toThrow('Acceso denegado')
  })

  it('maps ledger entries and profile display names', async () => {
    const entries = [
      { id: 'l1', game_id: 'game-1', reference_id: 'bet-ref', user: [{ full_name: 'Ana Mesa', username: 'ana' }] },
      { id: 'l2', reference_id: null, user: { full_name: null, username: 'rivera' } },
      { id: 'l3', reference_id: 'ref-3', user: null },
    ]
    const ledger = orderLimitQuery(entries)
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], ledger: [{ select: ledger.select }] }))

    await expect(getLedgerEntries(25)).resolves.toEqual([
      expect.objectContaining({ id: 'l1', game_id: 'game-1', user: { display_name: 'Ana Mesa' } }),
      expect.objectContaining({ id: 'l2', game_id: null, user: { display_name: 'rivera' } }),
      expect.objectContaining({ id: 'l3', game_id: null, user: null }),
    ])
    expect(ledger.order).toHaveBeenCalledWith('sequence', { ascending: false })
    expect(ledger.limit).toHaveBeenCalledWith(25)
  })

  it('normalizes admin ledger summary rows', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: [{ id: 'u1', display_name: null, username: null }], error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, rpc))

    await expect(getUsersWithBalances()).resolves.toEqual([{ id: 'u1', display_name: 'Desconocido', username: null, balance: 0, total_credits: 0, total_debits: 0, last_activity: null }])
  })

  it('loads one user ledger and profile balance', async () => {
    const userLedger = {
      limit: jest.fn().mockResolvedValue({ data: [{ id: 'l1', game_id: 'game-1', reference_id: 'bet-ref' }], error: null }),
    }
    const order = jest.fn().mockReturnValue(userLedger)
    const eq = jest.fn().mockReturnValue({ order })
    const ledgerSelect = jest.fn().mockReturnValue({ eq })
    const profileSingle = jest.fn().mockResolvedValue({ data: { id: 'u1', full_name: 'Ana' }, error: null })
    const profileEq = jest.fn().mockReturnValue({ single: profileSingle })
    const profileSelect = jest.fn().mockReturnValue({ eq: profileEq })
    const walletMaybeSingle = jest.fn().mockResolvedValue({ data: { currency: 'DEMO', balance_cents: 12345 }, error: null })
    const walletEq = jest.fn().mockReturnValue({ maybeSingle: walletMaybeSingle })
    const walletSelect = jest.fn().mockReturnValue({ eq: walletEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      profiles: [roleQuery(), roleQuery(), { select: profileSelect }],
      ledger: [{ select: ledgerSelect }],
      wallets: [{ select: walletSelect }],
    }))

    await expect(getUserLedger('u1', 10)).resolves.toEqual([expect.objectContaining({ id: 'l1', game_id: 'game-1', user: null })])
    await expect(getUserProfile('u1')).resolves.toEqual({ id: 'u1', full_name: 'Ana', balance: 12345 })
    expect(walletSelect).toHaveBeenCalledWith('balance_cents, currency')
  })
})

describe('admin table actions', () => {
  beforeEach(() => jest.clearAllMocks())

  it('lists tables and computes active games count', async () => {
    const eq = jest.fn().mockResolvedValue({ data: [{ id: 't1', games: [{ count: 2 }] }], error: null })
    const order = jest.fn().mockReturnValue({ eq })
    const select = jest.fn().mockReturnValue({ order })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ select }] }))

    await expect(getTablesList('common')).resolves.toEqual([expect.objectContaining({ id: 't1', active_games: 2 })])
    expect(eq).toHaveBeenCalledWith('table_category', 'common')
  })

  describe('motor de salas', () => {
    const originalFetch = global.fetch
    const secret = process.env.INTERNAL_API_SECRET
    const origin = process.env.GAME_SERVER_URL
    const ticket = '00000000-0000-4000-8000-000000000111'
    const budget = jest.mocked(checkDistributedRateLimit)
    const authorize = jest.fn()
    const send = jest.fn()

    beforeEach(() => {
      budget.mockReset().mockResolvedValue({ success: true, limit: 60, remaining: 59, reset: 60 })
      authorize.mockReset().mockResolvedValue({ data: ticket, error: null })
      global.fetch = send.mockReset()
      process.env.INTERNAL_API_SECRET = 'local-test'
      process.env.GAME_SERVER_URL = 'http://127.0.0.1:2567'
    })

    afterEach(() => {
      global.fetch = originalFetch
      if (secret === undefined) delete process.env.INTERNAL_API_SECRET
      else process.env.INTERNAL_API_SECRET = secret
      if (origin === undefined) delete process.env.GAME_SERVER_URL
      else process.env.GAME_SERVER_URL = origin
    })

    it.each([
      ['listar', () => getActiveGames({ requireComplete: true })],
      ['pausar', () => setGameStatus('r1:g1', 'paused')],
      ['reanudar', () => setGameStatus('r1:g1', 'playing')],
      ['expulsar', () => kickPlayer('r1:g1', 'p1')],
      ['cerrar', () => setGameStatus('r1:g1', 'closed_by_admin')],
    ] as const)('usa el contador permitido por el puente y bloquea %s al agotar el cupo', async (_, run) => {
      const admin = { id: '58000000-0000-4000-8000-000000000003' }
      const db = queuedSupabase({ profiles: [roleQuery()] }, authorize, auth(admin))
      ;(createClient as jest.Mock).mockResolvedValue(db)
      budget.mockResolvedValueOnce({ success: false, limit: 60, remaining: 0, reset: 60 })

      await expect(run()).rejects.toThrow(/No se puede procesar/)
      expect(budget).toHaveBeenCalledTimes(1)
      expect(budget).toHaveBeenCalledWith(`rate_limit:admin-rooms:${admin.id}`, 60, 60)
      expect(authorize).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })

    it.each(['localhost', '127.0.0.1'])('acepta Supabase local en %s con la compilación de producción', async host => {
      const env = jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: 'http://' + host + ':54321' })
      try {
        ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
        send.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, rooms: [] }) })
        await expect(getActiveGames()).resolves.toEqual([])
      } finally {
        env.restore()
      }
    })

    it.each(['GAME_SERVER_URL', 'INTERNAL_API_SECRET'])('sin %s no pide ticket ni consulta el motor', async key => {
      delete process.env[key]
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
      await expect(getActiveGames()).rejects.toThrow('Motor de mesas no configurado')
      expect(authorize).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    })

    it('no presenta una lista ausente como una sala vacía', async () => {
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
      send.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, complete: true }) })
      await expect(getActiveGames()).rejects.toThrow('No se recibió la lista de salas')
    })

    it('no atribuye un fallo de auditoría a una cancelación registrada', async () => {
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
      send.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ ok: false, handCancelled: true, auditPending: false }) })
      const result = await kickPlayer('r1:g1', 'p1')
      expect(result).toMatchObject({ success: false, warning: expect.stringContaining('no se confirmó la expulsión') })
      expect(result.warning).not.toContain('auditoría está pendiente')
      expect(send).toHaveBeenCalledTimes(1)
    })

    it('exige HTTPS para el motor fuera del entorno local', async () => {
      process.env.GAME_SERVER_URL = 'http://motor.example.com'
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }))
      await expect(getActiveGames()).rejects.toThrow(/HTTPS/)
      expect(send).not.toHaveBeenCalled()
    })

    it('detiene el envío sin autorización y advierte de resultados parciales', async () => {
      const db = queuedSupabase({ profiles: [roleQuery(), roleQuery(), roleQuery()] }, authorize)
      ;(createClient as jest.Mock).mockResolvedValue(db)
      authorize.mockResolvedValueOnce({ data: null, error: {} })
      await expect(getActiveGames()).rejects.toThrow(/autorizar/)
      expect(send).not.toHaveBeenCalled()
      send.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, voicePending: true }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, auditPending: true }) })
      await expect(kickPlayer('r1:g1', 'p1')).resolves.toMatchObject({ success: true, warning: expect.stringMatching(/voz/) })
      await expect(setGameStatus('r1:g1', 'paused')).resolves.toMatchObject({ success: true, warning: expect.stringMatching(/auditoría/) })
    })

    it.each([false, undefined])('reserva el recuento en vivo para listados completos, confirmación %s', async complete => {
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery()] }, authorize))
      send.mockResolvedValue({ ok: true, json: async () => ({ ok: true, complete, rooms: [] }) })
      await expect(getActiveGames()).resolves.toEqual([])
      await expect(getActiveGames({ requireComplete: true })).rejects.toThrow(/incompleta/)
    })

    it('excluye los potes y los campos privados incluso ante una respuesta ampliada', async () => {
      const room = { id: 'r1', gameId: 'g1', status: 'playing', name: 'Mesa', max_players: 7,
        min_bet_cents: 5000000,
        players: [{ id: 'p1', display_name: 'Ana', status: 'Conectado', seat_number: 1 }] }
      send.mockResolvedValue({ ok: true, json: async () => ({ ok: true, rooms: [{
        ...room, main_pot_cents: 1500000, pique_pot_cents: 300000, lastAction: 'privada', players: [{ ...room.players[0], cards: 'privadas' }],
      }] }) })
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
      await expect(getActiveGames()).resolves.toEqual([room])
    })

    it('explica una cancelación confirmada sin dar por completado el cierre ni la expulsión', async () => {
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery()] }, authorize))
      send.mockResolvedValue({ ok: false, status: 409, json: async () => ({ ok: false, handCancelled: true, auditPending: true }) })
      await expect(kickPlayer('r1:g1', 'p1')).resolves.toMatchObject({
        success: false, warning: expect.stringMatching(/mano fue cancelada.*expulsión.*auditoría.*No repitas/i),
      })
      await expect(setGameStatus('r1:g1', 'closed_by_admin')).resolves.toMatchObject({
        success: false, warning: expect.stringMatching(/mano fue cancelada.*cierre.*No repitas/i),
      })
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('conserva la advertencia si se interrumpe la lectura del acuse', async () => {
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, authorize))
      send.mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('corte') } })
      await expect(setGameStatus('r1:g1', 'paused')).rejects.toThrow(/No repitas/)
    })

    it('reenvía órdenes a la mano correcta y audita únicamente las confirmadas', async () => {
      const db = queuedSupabase({ profiles: Array.from({ length: 5 }, () => roleQuery()) }, authorize)
      ;(createClient as jest.Mock).mockResolvedValue(db)
      send.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
      await expect(setGameStatus('r1:g1', 'paused')).rejects.toThrow(/no confirmada/)
      expect(logAdminAction).not.toHaveBeenCalled()
      await setGameStatus('r1:g1', 'paused')
      await setGameStatus('r1:g1', 'playing')
      await kickPlayer('r1:g1', 'p1')
      await setGameStatus('r1:g1', 'closed_by_admin')
      expect(send.mock.calls.map(([, options]) => JSON.parse(options.body))).toEqual([
        { action: 'pause', roomId: 'r1', gameId: 'g1' }, { action: 'pause', roomId: 'r1', gameId: 'g1' },
        { action: 'resume', roomId: 'r1', gameId: 'g1' }, { action: 'kick', roomId: 'r1', gameId: 'g1', playerId: 'p1' },
        { action: 'close', roomId: 'r1', gameId: 'g1' },
      ])
      expect(authorize).toHaveBeenCalledTimes(5)
      expect(authorize).toHaveBeenCalledWith('admin_issue_room_command', { p_command: { action: 'kick', roomId: 'r1', gameId: 'g1', playerId: 'p1' } })
      expect(send.mock.calls.every(([, options]) => options.headers['x-room-ticket'] === ticket)).toBe(true)
      expect(logAdminAction).not.toHaveBeenCalled()
      expect(db.from.mock.calls.every(([table]) => table === 'profiles')).toBe(true)
    })
  })

  it('creates common and custom tables with validation and revalidation', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: '00000000-0000-4000-8000-000000000113', error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery()] }, rpc))

    await expect(createTable({ name: 'Mesa 1', lobby_slot: 2 })).resolves.toEqual({ success: true })
    await expect(createCustomTable({ name: ' VIP ', max_players: 5, min_entry_cents: 1_000_000, min_pique_cents: 100_000, disabled_chips: [100000] })).resolves.toEqual({ success: true })
    expect(rpc).toHaveBeenCalledWith('admin_create_table', expect.objectContaining({ p_name: 'Mesa 1', p_category: 'common', p_lobby_slot: 2 }))
    expect(rpc).toHaveBeenCalledWith('admin_create_table', expect.objectContaining({ p_name: 'VIP', p_category: 'custom', p_max_players: 5 }))
    expect(revalidatePath).toHaveBeenCalledWith('/admin/tables')
  })

  it('rejects invalid custom tables before insert', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery(), roleQuery(), roleQuery(), roleQuery()], tables: [{ insert: jest.fn() }] }))

    await expect(createCustomTable({ name: '', max_players: 5, min_entry_cents: 1_000_000, min_pique_cents: 100_000, disabled_chips: [] })).rejects.toThrow('El nombre de la mesa es requerido.')
    await expect(createCustomTable({ name: 'Mesa', max_players: 2, min_entry_cents: 1_000_000, min_pique_cents: 100_000, disabled_chips: [] })).rejects.toThrow('La capacidad debe estar entre 3 y 7 jugadores.')
    await expect(createCustomTable({ name: 'Mesa', max_players: 5, min_entry_cents: 0, min_pique_cents: 100_000, disabled_chips: [] })).rejects.toThrow('El saldo mínimo de ingreso debe ser mayor a 0.')
    await expect(createCustomTable({ name: 'Mesa', max_players: 5, min_entry_cents: 1_000_000, min_pique_cents: 0, disabled_chips: [] })).rejects.toThrow('El pique mínimo debe ser mayor a 0.')
    await expect(createCustomTable({ name: 'Mesa', max_players: 5, min_entry_cents: 1_000_000, min_pique_cents: 100_000, disabled_chips: [100000, 200000, 500000, 1000000, 2000000, 5000000] })).rejects.toThrow('Debe haber al menos 1 ficha habilitada.')
  })

  it('prevents common table financial updates and toggles active state', async () => {
    const single = jest.fn().mockResolvedValue({ data: { id: 't1', table_category: 'common', is_active: true }, error: null })
    const eqFetch = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq: eqFetch })
    const eqUpdate = jest.fn().mockResolvedValue({ error: null, count: 1 })
    const update = jest.fn().mockReturnValue({ eq: eqUpdate })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery()], tables: [{ select }, { update }] }))

    await expect(updateTable('t1', { min_entry_cents: 5000 })).rejects.toThrow('No se pueden modificar los parámetros financieros de una mesa común.')
    await expect(toggleTableActive('t1', false)).resolves.toEqual({ success: true })
    expect(update).toHaveBeenCalledWith({ is_active: false }, { count: 'exact' })
  })

  it('actualiza la vista y distingue una operación aplicada si falla la auditoría', async () => {
    const eq = jest.fn().mockResolvedValue({ error: null, count: 1 })
    const update = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ update }] }))
    jest.mocked(logAdminAction).mockRejectedValueOnce(new Error('sin acuse'))
    await expect(toggleTableActive('t1', true)).resolves.toEqual({
      success: true, warning: expect.stringContaining('No repitas'),
    })
    expect(update).toHaveBeenCalledTimes(1)
    expect(revalidatePath).toHaveBeenCalledWith('/admin/tables')
    expect(revalidatePath).toHaveBeenCalledWith('/lobby')
  })

  it('updates custom table parameters', async () => {
    const single = jest.fn().mockResolvedValue({ data: { id: 't1', table_category: 'custom', is_active: true, min_entry_cents: 4000000, min_pique_cents: 400000 }, error: null })
    const eqFetch = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq: eqFetch })
    const match = jest.fn().mockReturnValue({ select: () => ({ single }) })
    const eqUpdate = jest.fn().mockReturnValue({ match })
    const update = jest.fn().mockReturnValue({ eq: eqUpdate })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ select }, { update }] }))

    await expect(updateTable('t1', { min_entry_cents: 5_000_000, min_pique_cents: 500_000, disabled_chips: [100000] })).resolves.toEqual({ success: true })
    expect(match).toHaveBeenCalledWith({ min_entry_cents: 4000000, min_pique_cents: 400000 })
    expect(update).toHaveBeenCalledWith({ min_entry_cents: 5_000_000, min_pique_cents: 500_000, disabled_chips: [100000] })
  })

  it('allows non-financial updates on common tables', async () => {
    const single = jest.fn().mockResolvedValue({ data: { id: 't1', table_category: 'common', is_active: true }, error: null })
    const eqFetch = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq: eqFetch })
    const eqUpdate = jest.fn().mockReturnValue({ select: () => ({ single }) })
    const update = jest.fn().mockReturnValue({ eq: eqUpdate })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ select }, { update }] }))

    await expect(updateTable('t1', { name: 'Mesa visible', sort_order: 3 })).resolves.toEqual({ success: true })

    expect(update).toHaveBeenCalledWith({ name: 'Mesa visible', sort_order: 3 })
    expect(revalidatePath).toHaveBeenCalledWith('/admin/tables')
  })

  it('reports missing tables before update', async () => {
    const single = jest.fn().mockResolvedValue({ data: null, error: new Error('not found') })
    const eqFetch = jest.fn().mockReturnValue({ single })
    const select = jest.fn().mockReturnValue({ eq: eqFetch })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ select }] }))

    await expect(updateTable('missing', { name: 'No existe' })).rejects.toThrow('Mesa no encontrada.')
  })

  it.each([
    ['error', { data: [], error: new Error('sin permiso') }],
    ['sin datos', { data: null, error: null }],
  ])('bloquea el borrado sin confirmación de ocupación (%s)', async (_, lookup) => {
    const games = { select: () => ({ eq: () => ({ in: async () => lookup }) }) }
    const deletion = jest.fn(() => ({ eq: async () => ({ count: 1, error: null }) }))
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      profiles: [roleQuery()], games: [games], tables: [{ delete: deletion }],
    }))
    await expect(deleteTable('t1')).rejects.toThrow('No se pudo verificar si la mesa está ocupada')
    expect(deletion).not.toHaveBeenCalled()
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('no registra la eliminación de una mesa ausente', async () => {
    const games = { select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }
    const table = { delete: () => ({ eq: async () => ({ count: 0, error: null }) }) }
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], games: [games], tables: [table] }))
    await expect(deleteTable('t1')).rejects.toThrow('Mesa no encontrada')
    expect(logAdminAction).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('blocks deleting tables with active games and cleans stale games', async () => {
    const gamesIn = jest.fn().mockResolvedValue({ data: [{ id: 'g1' }], error: null })
    const gamesEq = jest.fn().mockReturnValue({ in: gamesIn })
    const gamesSelect = jest.fn().mockReturnValue({ eq: gamesEq })
    const rpc = jest.fn().mockResolvedValue({ data: 2, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery(), roleQuery()], games: [{ select: gamesSelect }] }, rpc))

    await expect(deleteTable('t1')).rejects.toThrow('No se puede eliminar una mesa con juegos activos.')
    await expect(cleanupStaleGames()).resolves.toEqual({ success: true, cleaned: 2 })
    expect(rpc).toHaveBeenCalledWith('admin_cleanup_waiting_games')
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('deletes tables without active games and audits deletion', async () => {
    const gamesIn = jest.fn().mockResolvedValue({ data: [], error: null })
    const gamesEq = jest.fn().mockReturnValue({ in: gamesIn })
    const gamesSelect = jest.fn().mockReturnValue({ eq: gamesEq })
    const deleteEq = jest.fn().mockResolvedValue({ error: null, count: 1 })
    const deleteFn = jest.fn().mockReturnValue({ eq: deleteEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], games: [{ select: gamesSelect }], tables: [{ delete: deleteFn }] }))

    await expect(deleteTable('t1')).resolves.toEqual({ success: true })
    expect(deleteFn).toHaveBeenCalled()
    expect(logAdminAction).toHaveBeenCalledWith('admin-123', 'table_deleted', 'table', 't1', {}, { context: 'tables' })
  })

  it('propagates delete errors without auditing deletion', async () => {
    const gamesIn = jest.fn().mockResolvedValue({ data: [], error: null })
    const gamesEq = jest.fn().mockReturnValue({ in: gamesIn })
    const gamesSelect = jest.fn().mockReturnValue({ eq: gamesEq })
    const deleteEq = jest.fn().mockResolvedValue({ error: new Error('delete failed') })
    const deleteFn = jest.fn().mockReturnValue({ eq: deleteEq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], games: [{ select: gamesSelect }], tables: [{ delete: deleteFn }] }))

    await expect(deleteTable('t1')).rejects.toThrow('delete failed')

    expect(logAdminAction).not.toHaveBeenCalledWith('admin-123', 'table_deleted', expect.anything(), expect.anything(), expect.anything(), expect.anything())
  })

  it('cleans zero stale games without writing an audit event', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: 0, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, rpc))

    await expect(cleanupStaleGames()).resolves.toEqual({ success: true, cleaned: 0 })

    expect(logAdminAction).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/admin/tables')
  })

  it('returns table financials and lobby table groups with RPC fallback', async () => {
    const financials = [{ table_id: 't1', table_name: 'Mesa' }]
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: financials, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } })
    const order = jest.fn().mockResolvedValue({ data: [{ id: 'c1', table_category: 'common' }, { id: 'x1', table_category: 'custom' }], error: null })
    const eq = jest.fn().mockReturnValue({ order })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()], tables: [{ select }] }, rpc))

    await expect(getTableFinancials()).resolves.toEqual(financials)
    await expect(getLobbyTables()).resolves.toEqual({ common: [{ id: 'c1', table_category: 'common' }], custom: [{ id: 'x1', table_category: 'custom' }] })
  })

  it('throws when RPC migration is not deployed', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }, rpc))

    await expect(getTableFinancials()).rejects.toEqual({ code: 'PGRST202' })
  })

  it('propagates lobby fallback query errors when RPC is unavailable', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: null, error: { code: 'RPC_MISSING' } })
    const order = jest.fn().mockResolvedValue({ data: null, error: new Error('tables failed') })
    const eq = jest.fn().mockReturnValue({ order })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ tables: [{ select }] }, rpc))

    await expect(getLobbyTables()).rejects.toThrow('tables failed')
  })
})

describe('búsqueda de asientos', () => {
  const id = '00000000-0000-4000-8000-000000000010'
  function search(hit: object | null) {
    const query = {
      eq: jest.fn(), in: jest.fn(), or: jest.fn(), order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue({ data: null, error: null }),
    }
    const rpc = jest.fn().mockResolvedValueOnce({ data: hit, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      profiles: [roleQuery()], ledger: [{ select: () => query }],
    }, rpc))
    return query
  }

  it.each([null, { kind: 'player', id, target: null, entries: [], created_at: '2026-07-01', replay: null }])(
    'no devuelve el historial general cuando no hay asientos asociados a %j', async hit => {
      const query = search(hit)
      await expect(getLedgerEntries(5, 'J-7')).resolves.toEqual([])
      expect(query.limit).not.toHaveBeenCalled()
    },
  )

  it('distingue asientos relacionados, partidas, identificadores y referencias antiguas', async () => {
    const hit = { kind: 'game', id, target: null, entries: [], created_at: '2026-07-01', replay: null }
    const linked = search({ ...hit, kind: 'transfer', entries: [id] })
    await expect(getLedgerEntries(5, 'TRF-3')).resolves.toEqual([])
    expect(linked.in).toHaveBeenCalledWith('id', [id])
    expect(linked.limit).toHaveBeenCalledWith(5)
    const game = search(hit)
    await getLedgerEntries(5, 'MAN-3')
    expect(game.eq).toHaveBeenCalledWith('game_id', id)
    const uuid = search(null)
    await getLedgerEntries(5, id)
    expect(uuid.or).toHaveBeenCalledWith('id.eq.' + id + ',reference_id.eq.' + id + ',game_id.eq.' + id)
    const legacy = search(null)
    await getLedgerEntries(5, 'operacion')
    expect(legacy.eq).toHaveBeenCalledWith('reference_id', 'operacion')
  })

  it('mantiene la referencia de jugador y no presenta saldo si falla la billetera', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: { u1: 'J-1' } })
    const profile = { select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'u1' } }) }) }) }
    const wallet = { select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: { currency: 'DEMO', balance_cents: 500 }, error: new Error('sin confirmar'),
    }) }) }) }
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      profiles: [roleQuery(), profile], wallets: [wallet],
    }, rpc))
    await expect(getUserProfile('u1')).resolves.toEqual({ id: 'u1', display_reference: 'J-1', balance: null })
  })
})
