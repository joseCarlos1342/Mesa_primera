import {
  getAdminReplayDetail,
  getAllReplays,
  getPlayerMesaReplays,
  getPlayerReplayDetail,
  getPlayerReplays,
  getPlayerReplaysForRoom,
} from '../replays'
import { sanitizeReplayFrames } from '@/lib/replay-sanitizer'
import { createClient, createAdminClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
  createAdminClient: jest.fn(),
}))

const user = { id: 'user-123' }
const admin = { id: 'admin-123' }
const originalGameServerUrl = process.env.GAME_SERVER_URL
const originalPublicGameServerUrl = process.env.NEXT_PUBLIC_GAME_SERVER_URL
const originalInternalApiSecret = process.env.INTERNAL_API_SECRET
const originalFetch = global.fetch

function buildAuth(authUser: { id: string } | null = user) {
  return {
    mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user: authUser } }),
  }
}

function queuedSupabase(options: {
  authUser?: { id: string } | null
  rpc?: jest.Mock
  tables?: Record<string, unknown[]>
} = {}) {
  const authUser = Object.prototype.hasOwnProperty.call(options, 'authUser') ? options.authUser! : user

  return {
    auth: buildAuth(authUser),
    rpc: options.rpc ?? jest.fn().mockResolvedValue({ data: [], error: null }),
    from: jest.fn((table: string) => {
      const query = options.tables?.[table]?.shift()
      if (!query) throw new Error(`Unexpected replay query: ${table}`)
      return query
    }),
  }
}

function replayRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'row-1',
    game_id: 'game-1',
    created_at: '2026-01-01T00:00:00.000Z',
    players: [{ userId: 'user-123', nickname: 'Rivera' }],
    timeline: [{ type: 'start' }],
    admin_timeline: null,
    pot_breakdown: {},
    final_hands: {},
    rng_seed: 'seed-1',
    ...overrides,
  }
}

function profileRoleQuery(role: string | null = 'admin') {
  const single = jest.fn().mockResolvedValue({ data: role ? { role } : null, error: null })
  const eq = jest.fn().mockReturnValue({ single })
  const select = jest.fn().mockReturnValue({ eq })
  return { select, eq, single }
}

function mockConsoleError() {
  return jest.spyOn(console, 'error').mockImplementation(() => {})
}

/**
 * Cliente admin simulado para `fetchStoredReplayFrames`: responde a
 * `.from('game_replay_frames').select(...).eq(...).maybeSingle()` con la fila dada
 * (o null para simular ausencia). Si `error` se provee, simula fallo de consulta.
 */
function adminFramesClient(
  row: { version?: number; frames?: unknown[] } | null,
  error: unknown = null,
) {
  const maybeSingle = jest.fn().mockResolvedValue({ data: row, error })
  const eq = jest.fn().mockReturnValue({ maybeSingle })
  const select = jest.fn().mockReturnValue({ eq })
  const from = jest.fn().mockReturnValue({ select })
  return { from, select, eq, maybeSingle }
}

describe('replay actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(createClient as jest.Mock).mockReset()
    ;(createAdminClient as jest.Mock).mockReset()
    // Por defecto no hay fila de frames guardada: las acciones caen al game server.
    ;(createAdminClient as jest.Mock).mockResolvedValue(adminFramesClient(null))
    delete process.env.GAME_SERVER_URL
    delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    delete process.env.INTERNAL_API_SECRET
    global.fetch = jest.fn()
  })

  afterEach(() => {
    if (originalGameServerUrl === undefined) delete process.env.GAME_SERVER_URL
    else process.env.GAME_SERVER_URL = originalGameServerUrl
    if (originalPublicGameServerUrl === undefined) delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    else process.env.NEXT_PUBLIC_GAME_SERVER_URL = originalPublicGameServerUrl
    if (originalInternalApiSecret === undefined) delete process.env.INTERNAL_API_SECRET
    else process.env.INTERNAL_API_SECRET = originalInternalApiSecret
    global.fetch = originalFetch
  })

  it.each([
    [{ from: '2026-07-01' }, '2026-07-01T00:00:00.000Z', null],
    [{ to: '2026-07-02' }, null, '2026-07-02T23:59:59.999Z'],
  ] as const)('deja abierto el lado no indicado de la fecha %j', async (filter, from, to) => {
    const client = queuedSupabase({ rpc: jest.fn().mockResolvedValue({ data: null, error: null }) })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(getPlayerReplays({ period: 'all', ...filter })).resolves.toEqual([])
    expect(client.rpc).toHaveBeenCalledWith('get_player_replays',
      { p_user_id: user.id, p_limit: 100, p_from: from, p_to: to })
  })

  it('no convierte una repetición de primera versión a segunda al recuperar sus cuadros', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: [replayRow()], error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    const service = adminFramesClient({ version: 1, frames: [{ phase: 'PIQUE', hint: { cards: ['1-O'], kind: 'aviso' } }] })
    ;(createAdminClient as jest.Mock).mockResolvedValue(service)
    await expect(getPlayerReplayDetail('game-1')).resolves.toMatchObject({
      version: 1, frames: [{ phase: 'PIQUE', hint: { kind: 'aviso' } }],
    })
    expect(service.eq).toHaveBeenCalledWith('game_id', 'game-1')
  })

  it('no consulta repeticiones del jugador si Auth entrega un titular con error', async () => {
    const client = queuedSupabase()
    client.auth.getUser.mockResolvedValue({ data: { user }, error: new Error('sesión vencida') })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    await expect(getPlayerReplays()).resolves.toEqual([])
    await expect(getPlayerMesaReplays()).resolves.toEqual({ ok: false, code: 'unauthenticated' })
    await expect(getPlayerReplaysForRoom('room-1')).resolves.toEqual({ ok: false, code: 'unauthenticated' })
    await expect(getPlayerReplayDetail('game-1')).resolves.toBeNull()
    expect(client.rpc).not.toHaveBeenCalled()
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it.each(['sesión', 'perfil', 'MFA'])('exige confirmación de %s antes de leer repeticiones administrativas', async step => {
    const profile = profileRoleQuery()
    const client = queuedSupabase({ authUser: admin, tables: { profiles: [profile] } })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    const error = { message: 'lectura fallida' }
    if (step === 'sesión') client.auth.getUser.mockResolvedValueOnce({ data: { user: admin }, error })
    if (step === 'perfil') profile.single.mockResolvedValueOnce({ data: { role: 'admin' }, error })
    if (step === 'MFA') client.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: { currentLevel: 'aal2' }, error })
    await expect(getAllReplays()).rejects.toThrow(
      step === 'sesión' ? 'No autenticado' : step === 'perfil' ? 'No autorizado' : 'Se requiere autenticación multifactor',
    )
    expect(client.rpc).not.toHaveBeenCalled()
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('devuelve replays de jugador desde RPC con user id y límite', async () => {
    const data = [{ game_id: 'game-1', net_result: 5000 }]
    const rpc = jest.fn().mockResolvedValue({ data, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(getPlayerReplays({ period: 'all' })).resolves.toEqual(data)
    expect(rpc).toHaveBeenCalledWith('get_player_replays', {
      p_user_id: 'user-123',
      p_limit: 100,
      p_from: null,
      p_to: null,
    })
  })

  it('aplica periodo y rango de fechas al historial del jugador', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: [], error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await getPlayerReplays({ period: '90d', from: '2026-01-10', to: '2026-02-10' })

    expect(rpc).toHaveBeenCalledWith('get_player_replays', {
      p_user_id: 'user-123',
      p_limit: 100,
      p_from: '2026-01-10T00:00:00.000Z',
      p_to: '2026-02-10T23:59:59.999Z',
    })
  })

  it('rechaza filtros de replay inválidos antes de llamar a Supabase', async () => {
    const supabase = queuedSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getPlayerReplays({ period: 'forever' as never })).resolves.toEqual([])
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('obtiene el detalle player mediante la RPC saneada, sin select directo', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [replayRow({ final_hands: { 'user-123': { cards: '1O,7E' } } })],
      error: null,
    })
    const supabase = queuedSupabase({ rpc })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getPlayerReplayDetail('game-1')).resolves.toMatchObject({ game_id: 'game-1' })
    expect(rpc).toHaveBeenCalledWith('get_player_replay_detail', {
      p_game_id: 'game-1',
    })
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('hidrata las cartas de todos desde el game-server para un participante autorizado', async () => {
    const baseReplay = replayRow({ version: 1, frames: [{ source: 'supabase' }] })
    const rpc = jest.fn().mockResolvedValue({ data: [baseReplay], error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    process.env.GAME_SERVER_URL = 'https://game.example.test'
    process.env.INTERNAL_API_SECRET = 'internal-secret'
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        ok: true,
        data: {
          ...replayRow({ version: 2 }),
          frames: [{
            players: [
              { id: 'mine', userId: 'user-123', privateCards: ['1O'] },
              { id: 'other', userId: 'user-456', privateCards: ['7E'], revealedCards: ['3B'] },
            ],
            hint: { kind: 'discard', cards: ['7E'] },
          }],
        },
      }),
    })

    const detail = await getPlayerReplayDetail('game-1')
    const frame = detail?.frames?.[0] as {
      players: Array<Record<string, unknown>>
      hint: Record<string, unknown>
    }

    expect(detail).toMatchObject({ id: 'row-1', version: 2 })
    expect(frame.players[0].privateCards).toEqual(['1O'])
    expect(frame.players[1].privateCards).toEqual(['7E'])
    expect(frame.players[1].revealedCards).toEqual(['3B'])
    expect(frame.hint).not.toHaveProperty('cards')
    expect(global.fetch).toHaveBeenCalledWith('https://game.example.test/api/replays/game-1', {
      next: { revalidate: 60 },
      headers: { 'x-internal-secret': 'internal-secret' },
    })
  })

  it.each([
    ['respuesta HTTP fallida', { ok: false }],
    ['payload sin datos', { ok: true, json: jest.fn().mockResolvedValue({ ok: true }) }],
  ])('conserva el detalle Supabase ante %s del game-server', async (_scenario, response) => {
    const baseReplay = replayRow({ version: 1, frames: [{ source: 'supabase' }] })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
    }))
    process.env.GAME_SERVER_URL = 'https://game.example.test'
    process.env.INTERNAL_API_SECRET = 'internal-secret'
    ;(global.fetch as jest.Mock).mockResolvedValue(response)

    await expect(getPlayerReplayDetail('game-1')).resolves.toEqual(baseReplay)
  })

  it('conserva el detalle Supabase y registra fallos de red del game-server', async () => {
    const errorSpy = mockConsoleError()
    const baseReplay = replayRow()
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
    }))
    process.env.GAME_SERVER_URL = 'https://game.example.test'
    process.env.INTERNAL_API_SECRET = 'internal-secret'
    const networkError = new Error('network down')
    ;(global.fetch as jest.Mock).mockRejectedValue(networkError)

    await expect(getPlayerReplayDetail('game-1')).resolves.toEqual(baseReplay)
    expect(errorSpy).toHaveBeenCalledWith('[fetchReplayFromGameServer] Error:', networkError)
    errorSpy.mockRestore()
  })

  it('devuelve null sin consultar game-server si la RPC player falla o no encuentra detalle', async () => {
    const errorSpy = mockConsoleError()
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'detail rpc failed' } })
      .mockResolvedValueOnce({ data: [], error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))
    process.env.GAME_SERVER_URL = 'https://game.example.test'
    process.env.INTERNAL_API_SECRET = 'internal-secret'

    await expect(getPlayerReplayDetail('game-1')).resolves.toBeNull()
    await expect(getPlayerReplayDetail('game-2')).resolves.toBeNull()
    expect(createAdminClient).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledTimes(2)
    errorSpy.mockRestore()
  })

  it('elimina cartas privadas ajenas y pistas de cartas de los frames player', () => {
    const frames = sanitizeReplayFrames([
      {
        players: [
          { id: 'mine-session', userId: 'user-123', privateCards: ['1O'], revealedCards: [] },
          { id: 'other-session', userId: 'user-456', privateCards: ['7E'], revealedCards: ['3B'] },
        ],
        hint: { kind: 'discard', targetPlayerId: 'other-session', cards: ['7E'] },
      },
    ], 'user-123')
    const [frame] = frames as Array<{
      players: Array<Record<string, unknown>>
      hint: Record<string, unknown>
    }>

    expect(frame.players[0].privateCards).toEqual(['1O'])
    expect(frame.players[1]).not.toHaveProperty('privateCards')
    expect(frame.players[1].revealedCards).toEqual(['3B'])
    expect(frame.hint).not.toHaveProperty('cards')
  })

  describe('fetchStoredReplayFrames (game_replay_frames vía createAdminClient)', () => {
    it('getPlayerReplayDetail muestra las manos registradas en los frames guardados', async () => {
      const baseReplay = replayRow({ version: 1, frames: [{ source: 'supabase' }] })
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
      }))
      const admin = adminFramesClient({
        version: 2,
        frames: [{
          players: [
            { id: 'mine', userId: 'user-123', privateCards: ['1O'] },
            { id: 'other', userId: 'user-456', privateCards: ['7E'], revealedCards: ['3B'] },
          ],
          hint: { kind: 'discard', cards: ['7E'] },
        }],
      })
      ;(createAdminClient as jest.Mock).mockResolvedValue(admin)
      // Aunque el game server esté configurado, no debe consultarse: los frames
      // guardados tienen prioridad.
      process.env.GAME_SERVER_URL = 'https://game.example.test'
      process.env.INTERNAL_API_SECRET = 'internal-secret'

      const detail = await getPlayerReplayDetail('game-1')
      const frame = detail?.frames?.[0] as {
        players: Array<Record<string, unknown>>
        hint: Record<string, unknown>
      }

      expect(createAdminClient).toHaveBeenCalled()
      expect(admin.from).toHaveBeenCalledWith('game_replay_frames')
      expect(admin.select).toHaveBeenCalledWith('version, frames')
      expect(admin.eq).toHaveBeenCalledWith('game_id', 'game-1')
      expect(detail).toMatchObject({ id: 'row-1', version: 2 })
      // Cartas conservadas por frame; pistas de cartas saneadas.
      expect(frame.players[0].privateCards).toEqual(['1O'])
      expect(frame.players[1].privateCards).toEqual(['7E'])
      expect(frame.players[1].revealedCards).toEqual(['3B'])
      expect(frame.hint).not.toHaveProperty('cards')
      // No se llamó al game server porque ya había frames guardados.
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('normaliza la versión guardada: cualquier valor distinto de 1 se trata como 2', async () => {
      const baseReplay = replayRow()
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
      }))
      ;(createAdminClient as jest.Mock).mockResolvedValue(
        adminFramesClient({ version: 99, frames: [{ players: [] }] }),
      )

      const detail = await getPlayerReplayDetail('game-1')
      expect(detail?.version).toBe(2)
    })

    it('getPlayerReplayDetail cae al game server cuando no hay fila de frames guardada', async () => {
      const baseReplay = replayRow({ version: 1, frames: [{ source: 'supabase' }] })
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
      }))
      // Sin fila guardada (maybeSingle → null) → debe consultar el game server.
      ;(createAdminClient as jest.Mock).mockResolvedValue(adminFramesClient(null))
      process.env.GAME_SERVER_URL = 'https://game.example.test'
      process.env.INTERNAL_API_SECRET = 'internal-secret'
      ;(global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({
          ok: true,
          data: {
            ...replayRow({ version: 2 }),
            frames: [{
              players: [
                { id: 'mine', userId: 'user-123', privateCards: ['1O'] },
                { id: 'other', userId: 'user-456', privateCards: ['7E'], revealedCards: ['3B'] },
              ],
            }],
          },
        }),
      })

      const detail = await getPlayerReplayDetail('game-1')
      const frame = detail?.frames?.[0] as { players: Array<Record<string, unknown>> }

      expect(global.fetch).toHaveBeenCalledWith('https://game.example.test/api/replays/game-1', {
        next: { revalidate: 60 },
        headers: { 'x-internal-secret': 'internal-secret' },
      })
      expect(detail).toMatchObject({ id: 'row-1', version: 2 })
      // El fallback conserva también las cartas registradas de los demás.
      expect(frame.players[0].privateCards).toEqual(['1O'])
      expect(frame.players[1].privateCards).toEqual(['7E'])
    })

    it('ignora frames guardados vacíos o malformados y cae al game server', async () => {
      const baseReplay = replayRow({ frames: [{ source: 'supabase' }] })
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
      }))
      // Fila presente pero con frames vacíos → se descarta y se consulta game server.
      ;(createAdminClient as jest.Mock).mockResolvedValue(adminFramesClient({ version: 2, frames: [] }))
      process.env.GAME_SERVER_URL = 'https://game.example.test'
      process.env.INTERNAL_API_SECRET = 'internal-secret'
      ;(global.fetch as jest.Mock).mockResolvedValue({ ok: false })

      // Sin frames guardados ni del game server, conserva el detalle de Supabase.
      await expect(getPlayerReplayDetail('game-1')).resolves.toEqual(baseReplay)
      expect(global.fetch).toHaveBeenCalled()
    })

    it('registra y tolera un fallo al leer los frames guardados', async () => {
      const errorSpy = mockConsoleError()
      const baseReplay = replayRow()
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        rpc: jest.fn().mockResolvedValue({ data: [baseReplay], error: null }),
      }))
      // La consulta admin falla: maybeSingle lanza → se captura y devuelve null.
      const throwingAdmin = adminFramesClient(null)
      throwingAdmin.maybeSingle.mockRejectedValue(new Error('admin down'))
      ;(createAdminClient as jest.Mock).mockResolvedValue(throwingAdmin)

      await expect(getPlayerReplayDetail('game-1')).resolves.toEqual(baseReplay)
      expect(errorSpy).toHaveBeenCalledWith('[fetchStoredReplayFrames] Error:', expect.any(Error))
      errorSpy.mockRestore()
    })

    it('getAdminReplayDetail usa los frames guardados SIN sanitizar', async () => {
      const profile = profileRoleQuery('admin')
      const replay = replayRow({ version: 1, frames: [] })
      const rpc = jest.fn((name: string) => Promise.resolve(name === 'get_admin_replay_detail'
        ? { data: [replay], error: null }
        : { data: [], error: null }))
      ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
        authUser: admin,
        rpc,
        tables: { profiles: [{ select: profile.select }] },
      }))
      const storedFrames = [{
        players: [
          { id: 'a', userId: 'user-123', privateCards: ['1O'] },
          { id: 'b', userId: 'user-456', privateCards: ['7E'] },
        ],
        hint: { kind: 'discard', cards: ['7E'] },
      }]
      ;(createAdminClient as jest.Mock).mockResolvedValue(adminFramesClient({ version: 2, frames: storedFrames }))
      // El game server no debe consultarse si hay frames guardados.
      process.env.GAME_SERVER_URL = 'https://game.example.test'
      process.env.INTERNAL_API_SECRET = 'internal-secret'

      const result = await getAdminReplayDetail('game-1')

      expect(result.replay).toMatchObject({ version: 2 })
      // Los frames admin conservan TODAS las cartas y pistas, sin sanear.
      expect(result.replay?.frames).toEqual(storedFrames)
      expect(result.replay?.frames?.[0].players[1].privateCards).toEqual(['7E'])
      expect(result.replay?.frames?.[0].hint.cards).toEqual(['7E'])
      expect(global.fetch).not.toHaveBeenCalled()
    })
  })

  it('devuelve lista vacía si no hay usuario al consultar replays de jugador', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getPlayerReplays()).resolves.toEqual([])
    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('devuelve lista vacía y registra error si falla la RPC de replays de jugador', async () => {
    const errorSpy = mockConsoleError()
    const error = { message: 'rpc down' }
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      rpc: jest.fn().mockResolvedValue({ data: null, error }),
    }))

    await expect(getPlayerReplays()).resolves.toEqual([])
    expect(errorSpy).toHaveBeenCalledWith('[getPlayerReplays] Error:', error)
    errorSpy.mockRestore()
  })

  it('consulta replays agrupados por mesa para el jugador', async () => {
    const data = [{ room_id: 'room-1', game_count: 3 }]
    const rpc = jest.fn().mockResolvedValue({ data, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(getPlayerMesaReplays({ period: 'all' })).resolves.toEqual({ ok: true, rows: data })
    expect(rpc).toHaveBeenCalledWith('get_player_replays_by_mesa', {
      p_user_id: 'user-123',
      p_limit: 100,
      p_from: null,
      p_to: null,
    })
  })

  it('distingue éxito vacío, sesión ausente, filtros inválidos y RPC caída en replays por mesa', async () => {
    const rpcEmpty = jest.fn().mockResolvedValue({ data: [], error: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcEmpty }))
    await expect(getPlayerMesaReplays()).resolves.toEqual({ ok: true, rows: [] })

    const noUserSupabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(noUserSupabase)
    await expect(getPlayerMesaReplays()).resolves.toEqual({ ok: false, code: 'unauthenticated' })
    expect(noUserSupabase.rpc).not.toHaveBeenCalled()

    ;(createClient as jest.Mock).mockClear()
    await expect(getPlayerMesaReplays({ period: '7d', from: 'no-es-fecha' })).resolves.toEqual({ ok: false, code: 'invalid_filters' })
    expect(createClient).not.toHaveBeenCalled()

    const errorSpy = mockConsoleError()
    const rpcWithError = jest.fn().mockResolvedValue({ data: null, error: { message: 'mesa rpc failed' } })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcWithError }))
    await expect(getPlayerMesaReplays()).resolves.toEqual({ ok: false, code: 'unavailable' })
    expect(errorSpy).toHaveBeenCalledWith('[getPlayerMesaReplays] Error:', { message: 'mesa rpc failed' })

    const rpcWithNullData = jest.fn().mockResolvedValue({ data: null, error: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcWithNullData }))
    await expect(getPlayerMesaReplays()).resolves.toEqual({ ok: false, code: 'unavailable' })
    errorSpy.mockRestore()
  })

  it('consulta replays del jugador para una sala específica', async () => {
    const data = [{ game_id: 'game-2', total_pot: 10000 }]
    const rpc = jest.fn().mockResolvedValue({ data, error: null })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ rpc }))

    await expect(getPlayerReplaysForRoom('room-1', { period: 'all' })).resolves.toEqual({ ok: true, rows: data })
    expect(rpc).toHaveBeenCalledWith('get_player_replays_for_room', {
      p_user_id: 'user-123',
      p_room_id: 'room-1',
      p_limit: 100,
      p_from: null,
      p_to: null,
    })
  })

  it('distingue éxito vacío, sesión ausente, filtros inválidos y RPC caída en replays de sala', async () => {
    const rpcEmpty = jest.fn().mockResolvedValue({ data: [], error: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcEmpty }))
    await expect(getPlayerReplaysForRoom('room-1')).resolves.toEqual({ ok: true, rows: [] })

    const noUserSupabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(noUserSupabase)
    await expect(getPlayerReplaysForRoom('room-1')).resolves.toEqual({ ok: false, code: 'unauthenticated' })
    expect(noUserSupabase.rpc).not.toHaveBeenCalled()

    ;(createClient as jest.Mock).mockClear()
    await expect(getPlayerReplaysForRoom('room-1', { period: '7d', to: '31/12/2026' })).resolves.toEqual({ ok: false, code: 'invalid_filters' })
    expect(createClient).not.toHaveBeenCalled()

    const errorSpy = mockConsoleError()
    const rpcWithError = jest.fn().mockResolvedValue({ data: null, error: { message: 'room rpc failed' } })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcWithError }))
    await expect(getPlayerReplaysForRoom('room-1')).resolves.toEqual({ ok: false, code: 'unavailable' })
    expect(errorSpy).toHaveBeenCalledWith('[getPlayerReplaysForRoom] Error:', { message: 'room rpc failed' })

    const rpcWithNullData = jest.fn().mockResolvedValue({ data: null, error: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ rpc: rpcWithNullData }))
    await expect(getPlayerReplaysForRoom('room-1')).resolves.toEqual({ ok: false, code: 'unavailable' })
    errorSpy.mockRestore()
  })

  it('devuelve null si no hay usuario al consultar detalle de replay', async () => {
    const supabase = queuedSupabase({ authUser: null })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getPlayerReplayDetail('game-1')).resolves.toBeNull()
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('requiere admin para listar todos los replays', async () => {
    const profile = profileRoleQuery('player')
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      authUser: admin,
      tables: { profiles: [{ select: profile.select }] },
    }))

    await expect(getAllReplays()).rejects.toThrow('No autorizado')
  })

  it('requiere sesión admin y maneja error o data null al listar replays admin', async () => {
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({ authUser: null }))
    await expect(getAllReplays()).rejects.toThrow('No autenticado')

    const errorSpy = mockConsoleError()
    const profileWithError = profileRoleQuery('admin')
    const rpcWithError = jest.fn().mockResolvedValue({ data: null, error: { message: 'admin rpc failed' } })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({
      authUser: admin,
      rpc: rpcWithError,
      tables: { profiles: [{ select: profileWithError.select }] },
    }))
    await expect(getAllReplays()).resolves.toEqual([])
    expect(errorSpy).toHaveBeenCalledWith('[getAllReplays] Error:', { message: 'admin rpc failed' })

    const profileWithNullData = profileRoleQuery('admin')
    const rpcWithNullData = jest.fn().mockResolvedValue({ data: null, error: null })
    ;(createClient as jest.Mock).mockResolvedValueOnce(queuedSupabase({
      authUser: admin,
      rpc: rpcWithNullData,
      tables: { profiles: [{ select: profileWithNullData.select }] },
    }))
    await expect(getAllReplays()).resolves.toEqual([])
    errorSpy.mockRestore()
  })

  it('lista replays admin con paginación', async () => {
    const data = [{ game_id: 'game-1', total_pot: 20000 }]
    const rpc = jest.fn().mockResolvedValue({ data, error: null })
    const profile = profileRoleQuery('admin')
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      authUser: admin,
      rpc,
      tables: { profiles: [{ select: profile.select }] },
    }))

    await expect(getAllReplays(25, 50)).resolves.toEqual(data)
    expect(rpc).toHaveBeenCalledWith('get_admin_replays', {
      p_limit: 25,
      p_offset: 50,
    })
  })

  it('obtiene el detalle admin por RPC autorizada y conserva el ledger', async () => {
    const profile = profileRoleQuery('admin')
    const replay = replayRow({ game_id: 'game-1' })
    const ledger = [{ id: 'ledger-1', user_id: 'user-123', amount_cents: 5000 }]
    const rpc = jest.fn((name: string) => Promise.resolve(name === 'get_admin_replay_detail'
      ? { data: [replay], error: null }
      : { data: ledger, error: null }))
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      authUser: admin,
      rpc,
      tables: { profiles: [{ select: profile.select }] },
    }))

    await expect(getAdminReplayDetail('game-1')).resolves.toEqual({
      replay,
      ledger,
    })
    expect(rpc).toHaveBeenCalledWith('get_admin_replay_detail', { p_game_id: 'game-1' })
    expect(rpc).toHaveBeenCalledWith('get_replay_ledger', { p_game_id: 'game-1' })
  })

  it('rechaza el detalle admin sin sesión o con rol player antes de leer cartas', async () => {
    const noSession = queuedSupabase({ authUser: null })
    const playerProfile = profileRoleQuery('player')
    const playerSession = queuedSupabase({
      authUser: user,
      tables: { profiles: [{ select: playerProfile.select }] },
    })
    ;(createClient as jest.Mock)
      .mockResolvedValueOnce(noSession)
      .mockResolvedValueOnce(playerSession)

    await expect(getAdminReplayDetail('game-1')).rejects.toThrow('No autenticado')
    await expect(getAdminReplayDetail('game-1')).rejects.toThrow('No autorizado')
    expect(noSession.rpc).not.toHaveBeenCalled()
    expect(playerSession.rpc).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('hidrata el replay admin sin ocultar cartas del game-server', async () => {
    const profile = profileRoleQuery('admin')
    const replay = replayRow({ version: 1, frames: [] })
    const rpc = jest.fn((name: string) => Promise.resolve(name === 'get_admin_replay_detail'
      ? { data: [replay], error: null }
      : { data: [], error: null }))
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      authUser: admin,
      rpc,
      tables: { profiles: [{ select: profile.select }] },
    }))
    process.env.GAME_SERVER_URL = 'https://game.example.test'
    process.env.INTERNAL_API_SECRET = 'internal-secret'
    const frames = [{ players: [
      { userId: 'user-123', privateCards: ['1O'] },
      { userId: 'user-456', privateCards: ['7E'] },
    ] }]
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ ok: true, data: { ...replay, version: 2, frames } }),
    })

    const result = await getAdminReplayDetail('game-1')

    expect(result.replay).toMatchObject({ version: 2, frames })
    expect(result.replay?.frames?.[0]).toEqual(frames[0])
  })

  it('preserva resultados parciales cuando falla una RPC del detalle admin', async () => {
    const errorSpy = mockConsoleError()
    const profile = profileRoleQuery('admin')
    const replay = replayRow()
    const ledger = [{ id: 'ledger-1', amount_cents: 5000 }]
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'replay failed' } })
      .mockResolvedValueOnce({ data: ledger, error: null })
      .mockResolvedValueOnce({ data: {}, error: null }) // etiquetas de los asientos
      .mockResolvedValueOnce({ data: [replay], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'ledger failed' } })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({
      authUser: admin,
      rpc,
      tables: { profiles: [{ select: profile.select }, { select: profile.select }] },
    }))

    await expect(getAdminReplayDetail('game-1')).resolves.toEqual({ replay: null, ledger })
    await expect(getAdminReplayDetail('game-2')).resolves.toEqual({ replay, ledger: [] })
    expect(errorSpy).toHaveBeenCalledWith('[getAdminReplayDetail] Replay error:', { message: 'replay failed' })
    expect(errorSpy).toHaveBeenCalledWith('[getAdminReplayDetail] Ledger error:', { message: 'ledger failed' })
    errorSpy.mockRestore()
  })
})
