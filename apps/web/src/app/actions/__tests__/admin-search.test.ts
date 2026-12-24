import { globalSearch } from '../admin-search'
import { logAdminAction } from '../admin-audit'
import { createClient } from '@/utils/supabase/server'
import { detectIdentifier } from '@/lib/detect-identifier'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('../admin-audit', () => ({
  logAdminAction: jest.fn(),
}))

jest.mock('@/lib/detect-identifier', () => {
  const actual = jest.requireActual('@/lib/detect-identifier')
  return {
    detectIdentifier: jest.fn(actual.detectIdentifier),
  }
})

const adminUser = { id: 'admin-1' }

function queryWithLimit(data: unknown[] | null) {
  const limit = jest.fn().mockResolvedValue({ data, error: null })
  const or = jest.fn().mockReturnValue({ limit })
  const select = jest.fn().mockReturnValue({ or })
  return { select, or, limit }
}

function queryWithEqLimit(data: unknown[] | null) {
  const limit = jest.fn().mockResolvedValue({ data, error: null })
  const eq = jest.fn().mockReturnValue({ limit })
  const select = jest.fn().mockReturnValue({ eq })
  return { select, eq, limit }
}

function queryWithInLimit(data: unknown[] | null) {
  const limit = jest.fn().mockResolvedValue({ data, error: null })
  const inQuery = jest.fn().mockReturnValue({ limit })
  const select = jest.fn().mockReturnValue({ in: inQuery })
  return { select, in: inQuery, limit }
}

function profileRoleQuery(role: string | null) {
  const single = jest.fn().mockResolvedValue({ data: role ? { role } : null, error: null })
  const eq = jest.fn().mockReturnValue({ single })
  const select = jest.fn().mockReturnValue({ eq })
  return { select, eq, single }
}

function buildSupabase(tableQueues: Record<string, unknown[]>, user: typeof adminUser | null = adminUser, replayResults: unknown[] = []) {
  return {
    auth: {
      mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user } }),
    },
    rpc: jest.fn(() => Promise.resolve(replayResults.shift() || { data: [], error: null })),
    from: jest.fn((table: string) => {
      const query = tableQueues[table]?.shift()
      if (!query) throw new Error(`Unexpected admin-search table: ${table}`)
      return query
    }),
  }
}

describe('globalSearch', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(createClient as jest.Mock).mockReset()
    ;(logAdminAction as jest.Mock).mockResolvedValue(undefined)
    ;(detectIdentifier as jest.Mock).mockImplementation(jest.requireActual('@/lib/detect-identifier').detectIdentifier)
  })

  it.each([
    ['j1', { kind: 'player' }, { entity: 'user', label: 'Jugador', id: 'ref', target_id: undefined }],
    ['cas1', { kind: 'ticket', target: 'caso' }, { entity: 'ticket', label: 'Chat de soporte', id: 'ref', target_id: 'caso' }],
    ['man1', { kind: 'game', replay: '76000000-0000-4000-8000-000000000001' }, {
      entity: 'replay', label: 'Repetición', id: '76000000-0000-4000-8000-000000000001', target_id: 'ref',
    }],
    ['rec1', { kind: 'ledger', entries: ['76000000-0000-4000-8000-000000000002'] }, {
      entity: 'ledger', label: 'Movimiento de fichas', id: '76000000-0000-4000-8000-000000000002',
    }],
    ['trf1', { kind: 'transfer' }, null],
    ['rec1', { kind: 'ledger' }, null],
    ['j1', null, null],
  ] as const)('resuelve %s sin inventar operaciones ausentes', async (query, hit, expected) => {
    const data = hit && { id: 'ref', target: null, replay: null, created_at: '2026-12-15', entries: [], ...hit }
    const db = buildSupabase({ profiles: [profileRoleQuery('admin')] }, adminUser, [{ data }])
    ;(createClient as jest.Mock).mockResolvedValueOnce(db)
    const result = await globalSearch(query)
    expect(result.data?.matches).toEqual(expected
      ? [expect.objectContaining({ ...expected, display_reference: query.slice(0, -1).toUpperCase() + '-1' })]
      : [])
    expect(db.rpc).toHaveBeenCalledTimes(1)
  })

  it('proyecta las etiquetas de las repeticiones incluso si la fila antigua no trae game_id', async () => {
    const db = buildSupabase({ profiles: [profileRoleQuery('admin')] }, adminUser, [
      { data: [{ id: 'r1', game_id: 'g1' }, { id: 'r2', game_id: null }] },
      { data: { g1: 'MAN-1', r2: 'MAN-2' } },
    ])
    ;(createClient as jest.Mock).mockResolvedValueOnce(db)
    const result = await globalSearch('a'.repeat(32))
    expect(db.rpc).toHaveBeenCalledWith('tracking_labels', { p_kind: 'game', p_ids: ['g1', 'r2'] })
    expect(result.data?.matches).toMatchObject([
      { id: 'r1', label: 'Repetición', display_reference: 'MAN-1' },
      { id: 'r2', label: 'Repetición', display_reference: 'MAN-2' },
    ])
  })

  it('resuelve una transferencia por código y conserva ambos asientos', async () => {
    const entries = ['76000000-0000-4000-8000-000000000001', '76000000-0000-4000-8000-000000000002']
    const supabase = buildSupabase({ profiles: [profileRoleQuery('admin')] }, adminUser, [
      { data: { kind: 'transfer', id: 'op', target: null, replay: null, created_at: '2026-12-15', entries } },
    ])
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const result = await globalSearch('trf1')
    expect(supabase.rpc).toHaveBeenCalledWith('admin_tracking_find', { p_reference: 'TRF-1' })
    expect(result.data?.matches).toMatchObject(entries.map(id => ({ id, entity: 'ledger', display_reference: 'TRF-1' })))
  })

  it('muestra los códigos de jugador y caso al buscar un alias sin cambiar los enlaces', async () => {
    const db = buildSupabase({
      profiles: [profileRoleQuery('admin'), queryWithLimit([{ id: 'p1', username: 'ana', role: 'player' }])],
      support_tickets: [queryWithInLimit([{ id: 't1', status: 'open' }])],
      server_alerts: [queryWithInLimit([])],
      admin_dispute_cases: [queryWithInLimit([])],
    }, adminUser, [{ data: { p1: 'J-1' } }, { data: { t1: 'CAS-1' } }])
    ;(createClient as jest.Mock).mockResolvedValue(db)
    const result = await globalSearch('@ana')
    expect(result.data?.matches).toMatchObject([
      { id: 'p1', entity: 'user', display_reference: 'J-1' },
      { id: 't1', entity: 'ticket', display_reference: 'CAS-1' },
    ])
    expect(db.rpc).toHaveBeenCalledWith('tracking_labels', { p_kind: 'player', p_ids: ['p1'] })
  })

  it.each([null, 0, {}, ['ana']])('rechaza una consulta sin texto antes de autenticar (%j)', async input => {
    await expect(globalSearch(input as unknown as string)).resolves.toEqual({ error: 'Consulta inválida' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it.each(['sesión', 'perfil', 'MFA'])('deniega datos con error de %s aunque el usuario figure como administrador', async stage => {
    const role = profileRoleQuery('admin')
    const db = buildSupabase({ profiles: [role] })
    const error = new Error('lectura sin confirmar')
    if (stage === 'sesión') db.auth.getUser.mockResolvedValueOnce({ data: { user: adminUser }, error })
    if (stage === 'perfil') role.single.mockResolvedValueOnce({ data: { role: 'admin' }, error })
    if (stage === 'MFA') db.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: { currentLevel: 'aal2' }, error })
    ;(createClient as jest.Mock).mockResolvedValueOnce(db)
    const expected = stage === 'sesión' ? 'No autenticado' : stage === 'perfil' ? 'Acceso denegado' : 'Se requiere autenticación multifactor'
    await expect(globalSearch('ana')).resolves.toEqual({ error: expected })
    expect(db.from).toHaveBeenCalledTimes(stage === 'sesión' ? 0 : 1)
    expect(db.rpc).not.toHaveBeenCalled()
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it.each(['profiles', 'support_tickets', 'server_alerts', 'admin_dispute_cases', 'ledger', 'replays'])(
    'distingue la denegación de %s de una consulta vacía y descarta coincidencias parciales', async source => {
      const failure = { data: null, error: { message: 'denegación interna' } }
      const uuid = '123e4567-e89b-12d3-a456-426614174000'
      const byId = source === 'ledger' || source === 'replays'
      const queries = {
        profiles: queryWithLimit([{ id: 'p1', username: 'ana', role: 'player' }]),
        support_tickets: byId ? queryWithLimit([]) : queryWithInLimit([{ id: 't1', status: 'open' }]),
        server_alerts: byId ? queryWithLimit([]) : queryWithInLimit([]),
        admin_dispute_cases: queryWithInLimit([]),
        ledger: queryWithLimit([]),
      }
      if (source !== 'replays') queries[source as keyof typeof queries].limit.mockResolvedValueOnce(failure)
      const db = buildSupabase({
        profiles: [profileRoleQuery('admin'), queries.profiles],
        support_tickets: [queries.support_tickets],
        server_alerts: [queries.server_alerts],
        admin_dispute_cases: [queries.admin_dispute_cases],
        ledger: [queries.ledger],
      }, adminUser, source === 'replays' ? [failure] : [])
      ;(createClient as jest.Mock).mockResolvedValueOnce(db)
      const query = byId ? uuid : 'ana'
      await expect(globalSearch(query)).resolves.toEqual({ error: 'No fue posible completar la consulta. Inténtalo de nuevo.' })
      if (source === 'replays') expect(db.rpc).toHaveBeenCalledWith('search_admin_replays', { p_identifier: uuid })
      else expect(queries[source as keyof typeof queries].limit).toHaveBeenCalledWith(10)
      expect(logAdminAction).toHaveBeenCalledTimes(1)
      expect(logAdminAction).toHaveBeenCalledWith('admin-1', 'global_search_failed', 'search', query,
        { detected_type: byId ? 'uuid' : 'username' })
    })

  it.each([true, false])('conserva las coincidencias si no hay filas relacionadas (con ticket %s)', async ticket => {
    const db = buildSupabase({
      profiles: [profileRoleQuery('admin'), queryWithLimit([{ id: 'p1', username: 'ana', role: 'player' }])],
      support_tickets: [queryWithInLimit(ticket ? [{ id: 't1', status: 'open' }] : null)],
      server_alerts: [queryWithInLimit(null)],
      admin_dispute_cases: [queryWithInLimit(null)],
    })
    ;(createClient as jest.Mock).mockResolvedValueOnce(db)
    const result = await globalSearch('ana')
    expect(result.data?.matches.map(row => row.id)).toEqual(ticket ? ['p1', 't1'] : ['p1'])
    expect(db.from.mock.calls.some(([table]) => table === 'admin_dispute_cases')).toBe(ticket)
  })

  it('acepta un listado nulo sin error al consultar replays', async () => {
    const db = buildSupabase({ profiles: [profileRoleQuery('admin')] }, adminUser, [{ data: null, error: null }])
    ;(createClient as jest.Mock).mockResolvedValueOnce(db)
    const result = await globalSearch('a'.repeat(32))
    expect(result.data?.matches).toEqual([])
    expect(db.rpc).toHaveBeenCalledWith('search_admin_replays', { p_identifier: 'a'.repeat(32) })
  })

  it('rechaza consulta vacía sin abrir cliente Supabase', async () => {
    await expect(globalSearch('   ')).resolves.toEqual({ error: 'Consulta vacía' })

    expect(createClient).not.toHaveBeenCalled()
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('bloquea búsquedas sin sesión o sin rol admin', async () => {
    const unauthSupabase = buildSupabase({}, null)
    ;(createClient as jest.Mock).mockResolvedValueOnce(unauthSupabase)

    await expect(globalSearch('ana')).resolves.toEqual({ error: 'No autenticado' })
    expect(unauthSupabase.from).not.toHaveBeenCalled()

    const roleQuery = profileRoleQuery('player')
    ;(createClient as jest.Mock).mockResolvedValueOnce(buildSupabase({ profiles: [roleQuery] }))

    await expect(globalSearch('ana')).resolves.toEqual({ error: 'Acceso denegado' })
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('busca por UUID en ledger, replays, tickets y alertas', async () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    const roleQuery = profileRoleQuery('admin')
    const ledgerQuery = queryWithLimit([{ id: 'ledger-1', type: 'buy_in', direction: 'credit', amount_cents: 123400, created_at: '2026-01-01' }])
    const depositQuery = queryWithLimit([{ id: 'deposit-1', amount_cents: 5000000, status: 'approved', created_at: '2026-01-02' }])
    const withdrawalQuery = queryWithLimit([{ id: 'withdrawal-1', amount_cents: 2500000, status: 'pending', created_at: '2026-01-03' }])
    const replayQuery = queryWithLimit([{ id: 'replay-1', game_id: 'game-1', created_at: '2026-01-04' }])
    const ticketQuery = queryWithLimit([{ id: 'ticket-1', status: 'open', created_at: '2026-01-05' }])
    const alertQuery = queryWithLimit([{ id: 'alert-1', severity: 'high', title: 'Mesa bloqueada', created_at: '2026-01-06' }])
    ;(createClient as jest.Mock).mockResolvedValue(buildSupabase({
      profiles: [roleQuery],
      ledger: [ledgerQuery],
      deposit_requests: [depositQuery],
      withdrawal_requests: [withdrawalQuery],
      game_replays: [replayQuery],
      support_tickets: [ticketQuery],
      server_alerts: [alertQuery],
    }, adminUser, [{ data: [{ id: 'replay-1', game_id: 'game-1', created_at: '2026-01-04' }], error: null }]))

    const result = await globalSearch(uuid)

    expect(result.error).toBeUndefined()
    expect(result.data?.detected).toEqual({ raw: uuid, type: 'uuid', normalized: uuid })
    expect(result.data?.matches).toEqual([
      { entity: 'ledger', id: 'ledger-1', label: 'Ledger: buy_in credit 1.234 fichas', detail: '2026-01-01' },
      { entity: 'replay', id: 'replay-1', target_id: 'game-1', label: 'Replay: game-1', detail: '2026-01-04' },
      { entity: 'ticket', id: 'ticket-1', label: 'Ticket: open', detail: '2026-01-05' },
      { entity: 'alert', id: 'alert-1', label: 'Alerta: [high] Mesa bloqueada', detail: '2026-01-06' },
    ])
    expect(ledgerQuery.or).toHaveBeenCalledWith(`id.eq.${uuid},reference_id.eq.${uuid},game_id.eq.${uuid}`)
    expect(alertQuery.or).toHaveBeenCalledWith(`id.eq.${uuid},game_id.eq.${uuid},player_id.eq.${uuid}`)
    expect(logAdminAction).toHaveBeenCalledWith('admin-1', 'global_search', 'search', uuid, { detected_type: 'uuid', match_count: 4 })
  })

  it('busca por seed exacto y audita cantidad de replays encontrados', async () => {
    const seed = 'abcdef1234567890abcdef1234567890'
    const roleQuery = profileRoleQuery('admin')
    const replayQuery = queryWithEqLimit([{ id: 'replay-1', game_id: 'game-77', created_at: '2026-02-01' }])
    ;(createClient as jest.Mock).mockResolvedValue(buildSupabase({
      profiles: [roleQuery],
      game_replays: [replayQuery],
    }, adminUser, [{ data: [{ id: 'replay-1', game_id: 'game-77', created_at: '2026-02-01' }], error: null }]))

    const result = await globalSearch(seed.toUpperCase())

    expect(result.data?.detected).toEqual({ raw: seed.toUpperCase(), type: 'seed', normalized: seed })
    expect(result.data?.matches).toEqual([{ entity: 'replay', id: 'replay-1', target_id: 'game-77', label: 'Replay: game-77', detail: '2026-02-01' }])
    expect(logAdminAction).toHaveBeenCalledWith('admin-1', 'global_search', 'search', seed.toUpperCase(), { detected_type: 'seed', match_count: 1 })
  })

  it('busca por username o nombre y usa fallback de etiqueta sin nombre', async () => {
    const roleQuery = profileRoleQuery('admin')
    const profileSearch = queryWithLimit([
      { id: 'user-1', full_name: 'Ana Mesa', username: 'ana', role: 'player' },
      { id: 'user-2', full_name: null, username: null, role: 'player' },
    ])
    ;(createClient as jest.Mock).mockResolvedValue(buildSupabase({
      profiles: [roleQuery, profileSearch],
      support_tickets: [queryWithInLimit([])],
      server_alerts: [queryWithInLimit([])],
    }, adminUser, [
      { data: [], error: null },
      { data: [{ id: 'replay-seed', game_id: 'game-seed', created_at: '2026-03-02' }], error: null },
    ]))

    const result = await globalSearch('@Ana')

    expect(result.data?.detected).toEqual({ raw: '@Ana', type: 'username', normalized: 'ana' })
    expect(profileSearch.or).toHaveBeenCalledWith('username.ilike.%ana%,full_name.ilike.%ana%')
    expect(result.data?.matches).toEqual([
      { entity: 'user', id: 'user-1', label: 'Ana Mesa (player)', detail: '@ana' },
      { entity: 'user', id: 'user-2', label: 'Sin nombre (player)', detail: null },
    ])
  })

  it('prueba la rama defensiva unknown combinando todas las estrategias', async () => {
    ;(detectIdentifier as jest.Mock).mockReturnValue({ raw: 'mesa rara', type: 'unknown', normalized: 'mesa rara' })
    const roleQuery = profileRoleQuery('admin')
    const ledgerQuery = queryWithLimit([{ id: 'ledger-1', type: 'rake', direction: 'debit', amount_cents: 10000, created_at: '2026-03-01' }])
    const depositQuery = queryWithLimit([])
    const withdrawalQuery = queryWithLimit([])
    const uuidReplayQuery = queryWithLimit([])
    const ticketQuery = queryWithLimit([])
    const alertQuery = queryWithLimit([])
    const seedReplayQuery = queryWithEqLimit([{ id: 'replay-seed', game_id: 'game-seed', created_at: '2026-03-02' }])
    const profileSearch = queryWithLimit([{ id: 'user-1', full_name: null, username: 'mesa-rara', role: 'player' }])
    ;(createClient as jest.Mock).mockResolvedValue(buildSupabase({
      profiles: [roleQuery, profileSearch],
      ledger: [ledgerQuery],
      deposit_requests: [depositQuery],
      withdrawal_requests: [withdrawalQuery],
      game_replays: [uuidReplayQuery, seedReplayQuery],
      support_tickets: [ticketQuery, queryWithInLimit([])],
      server_alerts: [alertQuery, queryWithInLimit([])],
    }, adminUser, [{ data: [], error: null }, { data: [], error: null }]))

    const result = await globalSearch('mesa rara')

    expect(result.data?.matches.map((match) => match.entity)).toEqual(['ledger', 'user'])
    expect(logAdminAction).toHaveBeenCalledWith('admin-1', 'global_search', 'search', 'mesa rara', { detected_type: 'unknown', match_count: 2 })
  })

  it('tolera respuestas null de Supabase sin romper el reporte', async () => {
    ;(detectIdentifier as jest.Mock).mockReturnValue({ raw: 'sin datos', type: 'unknown', normalized: 'sin datos' })
    const roleQuery = profileRoleQuery('admin')
    ;(createClient as jest.Mock).mockResolvedValue(buildSupabase({
      profiles: [roleQuery, queryWithLimit(null)],
      ledger: [queryWithLimit(null)],
      deposit_requests: [queryWithLimit(null)],
      withdrawal_requests: [queryWithLimit(null)],
      game_replays: [queryWithLimit(null), queryWithEqLimit(null)],
      support_tickets: [queryWithLimit(null), queryWithInLimit(null)],
      server_alerts: [queryWithLimit(null), queryWithInLimit(null)],
    }))

    const result = await globalSearch('sin datos')

    expect(result).toEqual({
      data: expect.objectContaining({
        detected: { raw: 'sin datos', type: 'unknown', normalized: 'sin datos' },
        matches: [],
      }),
    })
    expect(logAdminAction).toHaveBeenCalledWith('admin-1', 'global_search', 'search', 'sin datos', { detected_type: 'unknown', match_count: 0 })
  })
})

it('distingue códigos, movimientos de mano y alias explícitos', () => {
  const { detectIdentifier: detect } = jest.requireActual('@/lib/detect-identifier')
  for (const raw of ['trf1', ' TRF-1 ', 'TrF1']) expect(detect(raw)).toMatchObject({ type: 'reference', normalized: 'TRF-1' })
  expect(detect('man27/3')).toMatchObject({ type: 'reference', normalized: 'MAN-27/3' })
  for (const raw of ['@TRF1', 'CAS0', 'mar1', 'J-01']) expect(detect(raw).type).toBe('username')
})
