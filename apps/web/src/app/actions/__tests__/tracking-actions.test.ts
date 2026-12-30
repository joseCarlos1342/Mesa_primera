import { createClient } from '@/utils/supabase/server'
import { getAuditLog } from '../admin-audit'
import { getDispute } from '../admin-disputes'
import { getLedgerEntries, getUserProfile } from '../admin-ledger'
import { getAdminRecoveryIncidentPage, getAdminRecoveryRefunds } from '../admin-recovery'
import { globalSearch } from '../admin-search'
import { getServerAlerts } from '../admin-server-alerts'
import { generateSupervisionToken } from '../admin-supervision'
import { getUsersList } from '../admin-users'
import { getPendingDeposits } from '../admin-wallet'
import { claimBonus } from '../bonus'
import { listAllTickets } from '../support'
import { createDepositRequest } from '../wallet'
import { getPendingWithdrawals, requestWithdrawal } from '../withdrawals'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/utils/redis', () => ({ redis: { setex: jest.fn(async () => 'OK') } }))
jest.mock('../admin-guard', () => ({
  ensureAdminWithAal2: async () => 'admin',
  verifyAdmin: async () => ({ adminId: 'admin' }),
  hasAal2: async () => true,
}))

const id = '75000000-0000-4000-8000-000000000001'
const entry = '75000000-0000-4000-8000-000000000002'
const date = '2026-12-12T12:00:00Z'
const base = { id, target: null, replay: null, created_at: date, entries: [] }
const codes: Record<string, string> = {
  player: 'J-1', game: 'MAN-2', room: 'SAL-3', ledger: 'MAN-2/1', ticket: 'CAS-4',
  withdrawal: 'RET-5', deposit: 'DEP-6', bonus_claim: 'BON-7', audit: 'AUD-8', alert: 'ALE-9',
}

// Cada acción resuelve y etiqueta las referencias con su propia lógica.
// El doble de Supabase responde según el nombre de la RPC y los identificadores solicitados.
function client(hit: Record<string, unknown> | null = null) {
  const eq = jest.fn().mockReturnThis()
  const inside = jest.fn().mockReturnThis()
  const from = jest.fn((name: string) => {
    const rows: Record<string, unknown> = {
      wallets: { id, balance_cents: 5_000_000 }, profiles: { id }, support_tickets: [{ id }],
      admin_audit_log: [{ id, admin_id: null }], admin_dispute_cases: { id, compensation_ledger_id: entry },
      ledger: null,
    }
    const result = { data: name in rows ? rows[name] : [], error: null }
    return Object.assign(Promise.resolve(result), {
      select: jest.fn().mockReturnThis(), order: jest.fn().mockReturnThis(), eq, in: inside,
      single: async () => result, maybeSingle: async () => result, limit: async () => result,
      insert: async () => ({ error: null }),
    })
  })
  const rpc = jest.fn(async (name: string, args: { p_ids: string[]; p_kind: string }) => {
    if (name === 'tracking_labels') {
      return { data: Object.fromEntries(args.p_ids.map(key => [key, codes[args.p_kind]])) }
    }
    if (name === 'admin_tracking_find') return { data: hit }
    if (name === 'is_admin') return { data: true }
    if (name === 'claim_bonus') return { data: { success: true, claim_id: id } }
    if (name === 'admin_user_directory') return { data: { items: [], more: false } }
    if (name === 'list_admin_recovery_incidents_v2') return { data: [] }
    if (name === 'list_admin_recovery_refunds') return { data: [{ ledger_id: entry }, { ledger_id: null }] }
    if (name === 'admin_alert_feed') return { data: {
      items: [{ id, severity: 'warning', category: 'server', title: 'Revisar', message: null, metadata: {},
        room_id: 'mesa', game_id: id, player_id: null, resolved: false, resolved_at: null, resolved_by: null, created_at: date }],
      categories: [], more: false,
    } }
    throw new Error('RPC inesperada ' + name)
  })
  const auth = { getUser: async () => ({ data: { user: { id } } }) }
  jest.mocked(createClient).mockResolvedValue({ auth, from, rpc } as unknown as Awaited<ReturnType<typeof createClient>>)
  return { eq, inside, rpc, from }
}

describe('Resolución de referencias en administración', () => {
  it.each([
    ['J-1', { kind: 'player' }, { entity: 'user', id }],
    ['MAN-2', { kind: 'game', replay: entry }, { entity: 'replay', id: entry, target_id: id }],
    ['INC-3', { kind: 'incident', target: entry }, { entity: 'incident', id, target_id: entry }],
    ['DEP-4', { kind: 'deposit' }, { entity: 'deposit', id }],
    ['RET-5', { kind: 'withdrawal' }, { entity: 'withdrawal', id }],
    ['MAN-2/1', { kind: 'ledger', entries: [entry] }, { entity: 'ledger', id: entry }],
  ] as const)('resuelve %s y conserva el destino', async (code, hit, match) => {
    client({ ...base, ...hit })
    expect((await globalSearch(code)).data?.matches).toMatchObject([{ ...match, display_reference: code }])
  })

  it.each([null, 'ledger', 'transfer'])('no inventa una operación sin asientos para %s', async kind => {
    client(kind ? { ...base, kind } : null)
    expect((await globalSearch('TRF-8')).data?.matches).toEqual([])
  })

  it('mantiene un error de consulta separado de una búsqueda vacía', async () => {
    const { rpc } = client()
    rpc.mockRejectedValueOnce(new Error('fallo'))
    expect((await globalSearch('J-8')).error).toMatch(/consulta/)
  })

  it.each([
    ['MAN-2', { ...base, kind: 'game' }, 'game_id', id],
    ['MAN-2/1', { ...base, kind: 'ledger', entries: [entry] }, 'id', [entry]],
    ['ref-anterior', null, 'reference_id', 'ref-anterior'],
  ] as const)('limita el historial por %s', async (code, hit, column, key) => {
    const db = client(hit)
    expect(await getLedgerEntries(1, code)).toEqual([])
    expect(column === 'id' ? db.inside : db.eq).toHaveBeenCalledWith(column, key)
  })

  it.each([null, { ...base, kind: 'player' }])('no sustituye una referencia ajena por todo el historial %j', async hit => {
    const db = client(hit)
    expect(await getLedgerEntries(10, 'J-9')).toEqual([])
    expect(db.eq).not.toHaveBeenCalled()
  })

  it.each([
    ['INC-1', { kind: 'incident', target: entry }, entry],
    ['INC-2', { kind: 'incident' }, 'INC-2'],
    ['MAN-2', { kind: 'game' }, id],
    ['SAL-3', { kind: 'room' }, id],
    ['J-4', { kind: 'player' }, 'J-4'],
    ['INC-5', null, 'INC-5'],
    ['mesa', null, 'mesa'],
  ] as const)('resuelve el filtro de recuperación %s', async (query, hit, expected) => {
    const { rpc } = client(hit && { ...base, ...hit })
    await getAdminRecoveryIncidentPage({ query })
    expect(rpc).toHaveBeenCalledWith('list_admin_recovery_incidents_v2', expect.objectContaining({ p_query: expected }))
  })

  it('resuelve los titulares y solo acepta las solicitudes del tipo indicado', async () => {
    const db = client({ ...base, kind: 'player' })
    await getUsersList({ query: 'j1' })
    expect(db.rpc).toHaveBeenCalledWith('admin_user_directory', expect.objectContaining({ p_query: id }))
    expect(await getPendingDeposits('J-1')).toEqual({ deposits: [] })
    expect(await getPendingWithdrawals('J-1')).toEqual({ withdrawals: [] })
    expect(db.from).not.toHaveBeenCalled()
    const deposits = client({ ...base, kind: 'deposit' })
    await getPendingDeposits('DEP-6')
    expect(deposits.eq).toHaveBeenCalledWith('id', id)
    const withdrawals = client({ ...base, kind: 'withdrawal' })
    await getPendingWithdrawals('RET-5')
    expect(withdrawals.eq).toHaveBeenCalledWith('id', id)
  })

  it('etiqueta las consultas por id sin mezclar usuarios, incidencias y movimientos', async () => {
    const db = client()
    expect(await getUserProfile(id)).toMatchObject({ display_reference: 'J-1' })
    expect((await getDispute(id)).data?.compensation_reference).toBe('MAN-2/1')
    expect((await getAuditLog({ id }))[0]?.display_reference).toBe('AUD-8')
    expect(db.eq).toHaveBeenCalledWith('id', id)
    expect((await getAdminRecoveryRefunds(id)).map(row => row.display_reference)).toEqual(['MAN-2/1', undefined])
    expect((await getServerAlerts()).items[0]).toMatchObject({ game_reference: 'MAN-2', room_reference: 'SAL-3' })
    expect(await generateSupervisionToken('mesa')).toMatchObject({ display_reference: 'SAL-3' })
  })

  it('valida el id antes de pedir el ticket del enlace', async () => {
    const db = client()
    expect(await listAllTickets(undefined, 'inválido')).toMatchObject({ error: 'El ticket es inválido' })
    expect(db.eq).not.toHaveBeenCalled()
    expect(await listAllTickets(undefined, id)).toMatchObject({ data: [{ display_reference: 'CAS-4' }] })
    expect(db.eq).toHaveBeenCalledWith('id', id)
  })
})

it('conserva el código de cada comprobante confirmado al jugador', async () => {
  client()
  expect(await requestWithdrawal(10000, 'Cuenta de prueba')).toMatchObject({ success: true, display_reference: 'RET-5' })
  expect(await createDepositRequest(10000, id + '/prueba.png', '')).toMatchObject({ success: true, display_reference: 'DEP-6' })
  expect(await claimBonus(1)).toMatchObject({ success: true, display_reference: 'BON-7' })
})
