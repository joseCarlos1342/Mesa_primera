import { getServerAlerts, getUnresolvedAlertCount, resolveAlert } from '../admin-server-alerts'
import { getRulebook, updateRulebook } from '../admin-settings'
import { generateSupervisionToken } from '../admin-supervision'
import { createClient } from '@/utils/supabase/server'
import { redis } from '@/utils/redis'
import { logAdminAction } from '../admin-audit'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/utils/redis', () => ({
  redis: {
    setex: jest.fn(),
  },
}))

jest.mock('../admin-audit', () => ({
  logAdminAction: jest.fn(),
}))

const adminUser = { id: 'admin-123' }

function buildAuth(user: { id: string } | null = adminUser, error: unknown = null) {
  return {
    getUser: jest.fn().mockResolvedValue({ data: { user }, error }),
    mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) },
  }
}

function roleQuery(role: string | null = 'admin') {
  return {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue({ data: role ? { role } : null, error: null }),
  }
}

function queuedSupabase(queues: Record<string, unknown[]>, auth = buildAuth()) {
  return {
    auth,
    from: jest.fn((table: string) => {
      const query = queues[table]?.shift()
      if (!query) throw new Error(`Unexpected table query: ${table}`)
      return query
    }),
  }
}

describe('admin server alert actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each(['perfil', 'sesión'])('detiene la lectura si coinciden datos y error de %s', async stage => {
    const role = roleQuery()
    const auth = buildAuth()
    const error = new Error('sin confirmar')
    if (stage === 'perfil') role.single.mockResolvedValueOnce({ data: { role: 'admin' }, error })
    else auth.getUser.mockResolvedValueOnce({ data: { user: { id: 'admin-1' } }, error })
    const db = queuedSupabase({ profiles: [role] }, auth)
    ;(createClient as jest.Mock).mockResolvedValue(db)
    await expect(getServerAlerts()).rejects.toThrow(stage === 'perfil' ? 'Acceso denegado' : 'No autenticado')
    expect(db.from).not.toHaveBeenCalledWith('server_alerts')
  })

  it('proyecta referencias de una alerta por id sin inventar sala', async () => {
    const id = '71000000-0000-4000-8100-000000000010'
    const eq = jest.fn().mockResolvedValue({ data: [{ id, room_id: null, game_id: 'g1' }], error: null })
    const query = { select: () => ({ order: () => ({ limit: () => ({ eq }) }) }) }
    const rpc = jest.fn().mockResolvedValueOnce({ data: { [id]: 'ALE-1' } }).mockResolvedValueOnce({ data: { g1: 'MAN-1' } })
    const db = { ...queuedSupabase({ profiles: [roleQuery()], server_alerts: [query] }), rpc }
    ;(createClient as jest.Mock).mockResolvedValue(db)
    await expect(getServerAlerts(1, id)).resolves.toEqual([{
      id, room_id: null, game_id: 'g1', display_reference: 'ALE-1', game_reference: 'MAN-1', room_reference: undefined,
    }])
    expect(eq).toHaveBeenCalledWith('id', id)
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('lista alertas del servidor para admins con límite explícito', async () => {
    const alerts = [
      {
        id: 'alert-1',
        severity: 'critical',
        category: 'room',
        title: 'Room stalled',
        message: null,
        metadata: {},
        room_id: 'room-1',
        game_id: null,
        player_id: null,
        resolved: false,
        resolved_at: null,
        resolved_by: null,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ]
    const limit = jest.fn().mockResolvedValue({ data: alerts, error: null })
    const order = jest.fn().mockReturnValue({ limit })
    const select = jest.fn().mockReturnValue({ order })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getServerAlerts(25)).resolves.toEqual(alerts)
    expect(supabase.from).toHaveBeenCalledWith('server_alerts')
    expect(order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(limit).toHaveBeenCalledWith(25)
  })

  it('devuelve lista vacia cuando no hay alertas del servidor', async () => {
    const limit = jest.fn().mockResolvedValue({ data: null, error: null })
    const order = jest.fn().mockReturnValue({ limit })
    const select = jest.fn().mockReturnValue({ order })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getServerAlerts()).resolves.toEqual([])
    expect(limit).toHaveBeenCalledWith(100)
  })

  it('rechaza consultas de alertas sin usuario autenticado', async () => {
    const supabase = queuedSupabase({}, buildAuth(null))
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getServerAlerts()).rejects.toThrow('No autenticado')
  })

  it('bloquea consultas de alertas si el usuario no es admin', async () => {
    const supabase = queuedSupabase({ profiles: [roleQuery('player')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getServerAlerts()).rejects.toThrow('Acceso denegado')
    expect(supabase.from).not.toHaveBeenCalledWith('server_alerts')
  })

  it('propaga errores al listar alertas del servidor', async () => {
    const limit = jest.fn().mockResolvedValue({ data: null, error: { message: 'Alertas no disponibles' } })
    const order = jest.fn().mockReturnValue({ limit })
    const select = jest.fn().mockReturnValue({ order })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getServerAlerts()).rejects.toEqual({ message: 'Alertas no disponibles' })
  })

  it('resuelve y audita la alerta en la misma transacción y devuelve la fecha confirmada', async () => {
    const rpc = jest.fn().mockResolvedValue({ error: null, data: '2026-12-15T02:15:18Z' })
    const supabase = { ...queuedSupabase({ profiles: [roleQuery('admin')] }), rpc }
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const id = '71000000-0000-4000-8100-000000000010'
    await expect(resolveAlert(id)).resolves.toEqual('2026-12-15T02:15:18Z')
    expect(rpc).toHaveBeenCalledWith('admin_resolve_server_alert', { p_alert_id: id })
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it.each([{ error: { message: 'No se pudo resolver' } }, { error: null, data: null }])('evita confirmar una alerta sin fecha de resolución', async result => {
    const supabase = { ...queuedSupabase({ profiles: [roleQuery('admin')] }), rpc: jest.fn().mockResolvedValue(result) }
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    await expect(resolveAlert('71000000-0000-4000-8100-000000000010')).rejects.toThrow(/confirmar/)
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('cuenta cero alertas sin resolver cuando Supabase devuelve count null', async () => {
    const eq = jest.fn().mockResolvedValue({ count: null, error: null })
    const select = jest.fn().mockReturnValue({ eq })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getUnresolvedAlertCount()).resolves.toBe(0)
    expect(select).toHaveBeenCalledWith('*', { count: 'exact', head: true })
    expect(eq).toHaveBeenCalledWith('resolved', false)
  })

  it('devuelve el conteo de alertas sin resolver', async () => {
    const eq = jest.fn().mockResolvedValue({ count: 7, error: null })
    const select = jest.fn().mockReturnValue({ eq })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getUnresolvedAlertCount()).resolves.toBe(7)
  })

  it('propaga errores al contar alertas sin resolver', async () => {
    const eq = jest.fn().mockResolvedValue({ count: null, error: { message: 'Conteo fallido' } })
    const select = jest.fn().mockReturnValue({ eq })
    const supabase = queuedSupabase({
      profiles: [roleQuery('admin')],
      server_alerts: [{ select }],
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getUnresolvedAlertCount()).rejects.toEqual({ message: 'Conteo fallido' })
  })
})

describe('admin settings actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('devuelve el rulebook publicado desde site_settings', async () => {
    const single = jest.fn().mockResolvedValue({ data: { value: { content: 'Reglas vigentes' } }, error: null })
    const eq = jest.fn().mockReturnValue({ maybeSingle: single })
    const select = jest.fn().mockReturnValue({ eq })
    const supabase = queuedSupabase({ site_settings: [{ select }] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(getRulebook()).resolves.toBe('Reglas vigentes')
    expect(eq).toHaveBeenCalledWith('id', 'rulebook')
  })

  it('devuelve string vacio cuando el rulebook no tiene contenido', async () => {
    const single = jest.fn().mockResolvedValue({ data: { value: {} }, error: null })
    const eq = jest.fn().mockReturnValue({ maybeSingle: single })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ site_settings: [{ select }] }))

    await expect(getRulebook()).resolves.toBe('')
  })

  it('propaga el fallo de lectura sin inventar un anexo', async () => {
    const single = jest.fn().mockResolvedValue({ data: null, error: { message: 'not found' } })
    const eq = jest.fn().mockReturnValue({ maybeSingle: single })
    const select = jest.fn().mockReturnValue({ eq })
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ site_settings: [{ select }] }))

    await expect(getRulebook()).rejects.toEqual({ message: 'not found' })
  })

  it('publica el anexo y la auditoría en una sola transacción', async () => {
    const rpc = jest.fn().mockResolvedValue({ error: null })
    ;(createClient as jest.Mock).mockResolvedValue({ ...queuedSupabase({ profiles: [roleQuery()] }), rpc })
    await expect(updateRulebook(' Reglas nuevas ')).resolves.toEqual({ success: true })
    expect(rpc).toHaveBeenCalledWith('admin_publish_rulebook', { p_content: 'Reglas nuevas' })
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('rechaza actualizar rulebook sin usuario autenticado', async () => {
    const supabase = queuedSupabase({}, buildAuth(null))
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(updateRulebook('Reglas')).rejects.toThrow('No autenticado')
  })

  it('rechaza actualizar rulebook si el usuario no es admin', async () => {
    const supabase = queuedSupabase({ profiles: [roleQuery('player')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(updateRulebook('Reglas')).rejects.toThrow('Acceso denegado')
  })

  it('propaga errores al guardar el rulebook', async () => {
    const rpc = jest.fn().mockResolvedValue({ error: new Error('No se pudo guardar') })
    ;(createClient as jest.Mock).mockResolvedValue({ ...queuedSupabase({ profiles: [roleQuery()] }), rpc })
    await expect(updateRulebook('Reglas nuevas')).rejects.toThrow('No se pudo guardar')
    expect(logAdminAction).not.toHaveBeenCalled()
  })
})

describe('admin supervision actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(crypto, 'randomUUID').mockReturnValue('token-123')
  })

  afterEach(() => {
    ;(crypto.randomUUID as jest.Mock).mockRestore()
  })

  it.each([
    { data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null },
    { data: null, error: new Error('MFA no disponible') },
  ])('bloquea la supervisión sin AAL2 confirmado: %o', async (result) => {
    const supabase = queuedSupabase({ profiles: [roleQuery()] })
    supabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce(result)
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(generateSupervisionToken('room-1')).rejects.toThrow('Se requiere autenticación multifactor')
    expect(redis.setex).not.toHaveBeenCalled()
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('identifica la sala por su código sin cambiar la identidad guardada en Redis', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: { 'room-1': 'SAL-42' }, error: null })
    const supabase = { ...queuedSupabase({ profiles: [roleQuery()] }), rpc }
    jest.mocked(createClient).mockResolvedValueOnce(supabase as unknown as Awaited<ReturnType<typeof createClient>>)
    ;(redis.setex as jest.Mock).mockResolvedValueOnce('OK')
    await expect(generateSupervisionToken('room-1')).resolves.toEqual({ token: 'token-123', display_reference: 'SAL-42' })
    expect(rpc).toHaveBeenCalledWith('tracking_labels', { p_kind: 'room', p_ids: ['room-1'] })
    expect(redis.setex).toHaveBeenCalledWith('supervision:room-1:token-123', 60, JSON.stringify({ adminId: 'admin-123', roomId: 'room-1' }))
  })

  it('genera un token de supervisión en Redis con TTL de 60 segundos', async () => {
    const supabase = queuedSupabase({ profiles: [roleQuery('admin')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    ;(redis.setex as jest.Mock).mockResolvedValueOnce('OK')
    await expect(generateSupervisionToken('room-1')).resolves.toEqual({ token: 'token-123' })
    expect(redis.setex).toHaveBeenCalledWith(
      'supervision:room-1:token-123',
      60,
      JSON.stringify({ adminId: 'admin-123', roomId: 'room-1' })
    )
    expect(logAdminAction).toHaveBeenCalledWith('admin-123', 'supervision_token_generated', 'room', 'room-1', { token_ttl: 60 })
  })

  it('no concede ni registra acceso si Redis no confirma la reserva', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }))
    ;(redis.setex as jest.Mock).mockResolvedValueOnce(null)
    await expect(generateSupervisionToken('room-1')).rejects.toThrow(/confirmar la supervisión/)
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('rechaza identificadores de sala inválidos antes de reservar el acceso', async () => {
    ;(createClient as jest.Mock).mockResolvedValue(queuedSupabase({ profiles: [roleQuery()] }))
    await expect(generateSupervisionToken('sala:otra')).rejects.toThrow(/no válido/)
    expect(redis.setex).not.toHaveBeenCalled()
    expect(logAdminAction).not.toHaveBeenCalled()
  })

  it('no concede acceso si falla la consulta del segundo factor', async () => {
    const db = queuedSupabase({ profiles: [roleQuery()] })
    db.auth.mfa.getAuthenticatorAssuranceLevel.mockRejectedValueOnce(new Error('Sin conexión'))
    ;(createClient as jest.Mock).mockResolvedValue(db)
    await expect(generateSupervisionToken('room-1')).rejects.toThrow(/multifactor/)
    expect(redis.setex).not.toHaveBeenCalled()
  })

  it('rechaza generar token de supervisión sin roomId', async () => {
    const supabase = queuedSupabase({ profiles: [roleQuery('admin')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(generateSupervisionToken('')).rejects.toThrow('roomId es obligatorio')
    expect(redis.setex).not.toHaveBeenCalled()
  })

  it('rechaza generar token de supervision sin usuario autenticado', async () => {
    const supabase = queuedSupabase({}, buildAuth(null))
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(generateSupervisionToken('room-1')).rejects.toThrow('No autenticado')
    expect(redis.setex).not.toHaveBeenCalled()
  })

  it('rechaza generar token de supervision si el usuario no es admin', async () => {
    const supabase = queuedSupabase({ profiles: [roleQuery('player')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(generateSupervisionToken('room-1')).rejects.toThrow('Acceso denegado')
    expect(redis.setex).not.toHaveBeenCalled()
  })

  it('propaga errores de Redis al generar token de supervision', async () => {
    ;(redis.setex as jest.Mock).mockRejectedValueOnce(new Error('Redis caido'))
    const supabase = queuedSupabase({ profiles: [roleQuery('admin')] })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(generateSupervisionToken('room-1')).rejects.toThrow('Redis caido')
    expect(logAdminAction).not.toHaveBeenCalled()
  })
})

it.each(['aal1', null])('bloquea alertas y edición de reglas con nivel %s', async level => {
  const auth = buildAuth()
  auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: level } })
  const db = queuedSupabase({ profiles: [roleQuery(), roleQuery()] }, auth)
  ;(createClient as jest.Mock).mockResolvedValue(db)
  await expect(resolveAlert('alert')).rejects.toThrow(/multifactor/)
  await expect(updateRulebook('Reglas')).rejects.toThrow(/multifactor/)
  expect(db.from.mock.calls.map(([name]) => name)).toEqual(['profiles', 'profiles'])
})
