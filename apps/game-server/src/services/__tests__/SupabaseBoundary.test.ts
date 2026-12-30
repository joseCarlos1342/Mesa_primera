import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { client, rpc, from, getUser, save, getdel } = vi.hoisted(() => {
  const rpc = vi.fn(), from = vi.fn(), getUser = vi.fn();
  const client = vi.fn(() => ({ rpc, from, auth: { getUser } }));
  return { client, rpc, from, getUser, save: vi.fn(), getdel: vi.fn() };
});
vi.mock('@supabase/supabase-js', () => ({ createClient: client }));
vi.mock('../ReplayFileService', () => ({ ReplayFileService: { save } }));
vi.mock('../redis', () => ({ redis: { getdel } }));

const player = { userId: 'p1', role: 'player' } as const;
const admin = { userId: 'a1', role: 'admin', aal: 'aal2' } as const;
const settlement = {
  operationId: 'op', gameId: 'g', winnerUserId: 'p1', roundNo: 3, refundCents: 2000,
  payers: [{ userId: 'p2', owedCents: 500, chargedCents: 300 }],
};
const mapping = { gameId: 'g', originalRoomId: 'r', recoveredRoomId: 'r2', ownerId: 'a', fence: 3 };
const receipt = { requireReceipt: true, operationId: 'op' };
const win = { success: true, ledger_id: 'win', balance_before: 10, balance_after: 110 };
const rake = { success: true, ledger_id: 'rake', balance_before: 110, balance_after: 105 };
const award = { success: true, balance_after: 105, win_result: win, rake_result: rake };
const timed = (data: unknown, error: unknown = null) => {
  const abortSignal = vi.fn().mockResolvedValue({ data, error });
  rpc.mockReturnValueOnce({ abortSignal });
  return abortSignal;
};

function selection(data: unknown, error: unknown = null) {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data, error }), maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
  from.mockReturnValueOnce(query);
  return query;
}

let db: typeof import('../SupabaseService.js').SupabaseService;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('MESA_BETA_TARGET', 'local');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key');
  vi.stubEnv('SUPABASE_URL', 'http://localhost:54321');
  vi.resetModules();
  db = (await import('../SupabaseService.js')).SupabaseService;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});


describe('Recibos de dinero y apuestas', () => {
  it('solo reconoce la transferencia ya asentada con todos los datos de la orden', async () => {
    const input = {operationId:'ABC',senderId:'p1',recipientId:'p2',amountCents:200_000,roomId:'r'};
    const query = selection({operation_id:'abc'});
    await expect(db.hasTableTransferReceipt(input)).resolves.toBe(true);
    expect(from).toHaveBeenCalledExactlyOnceWith('player_transfers');
    expect(query.select).toHaveBeenCalledExactlyOnceWith('operation_id');
    expect(query.eq.mock.calls).toEqual([
      ['operation_id','ABC'],['origin','table'],['room_id','r'],['sender_id','p1'],
      ['recipient_id','p2'],['amount_cents',200_000],
    ]);
    selection(null);
    await expect(db.hasTableTransferReceipt(input)).resolves.toBe(false);
    selection({operation_id:'abc'}, {message:'lectura incompleta'});
    await expect(db.hasTableTransferReceipt(input)).resolves.toBeNull();
    selection(null).maybeSingle.mockRejectedValueOnce(Error('offline'));
    await expect(db.hasTableTransferReceipt(input)).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([
    ['identificador de asiento duplicado', { rake_result: { ...rake, ledger_id: 'win' } }],
    ['saldo final incoherente', { balance_after: 55 }],
    ['saldo no encadenado', { balance_after: 106, rake_result: { ...rake, balance_before: 111, balance_after: 106 } }],
    ['importe bruto incorrecto', { win_result: { ...win, balance_before: 11 } }],
    ['comisión sin asiento', { rake_result: null }],
    ['comisión con signo contrario', { rake_result: { ...rake, balance_after: 115 } }],
    ['saldo fraccionario', { rake_result: { ...rake, balance_after: 105.1 } }],
    ['identificador ausente', { rake_result: { ...rake, ledger_id: '' } }],
    ['saldo final negativo', { rake_result: { ...rake, balance_before: 4, balance_after: -1 } }],
  ] as const)('no confirma un pago con %s', async (_, patch) => {
    timed({ ...award, ...patch });
    expect(await db.awardPot('p1', 95, 5, 'g', undefined, receipt)).toEqual({
      success: false, error: 'Acuse incompleto del premio',
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('rechaza el saldo final incorrecto incluso cuando no hay comisión', async () => {
    timed({ success: true, balance_after: 109, win_result: win, rake_result: {} });
    await expect(db.awardPot('p1', 100, 0, 'g', undefined, receipt)).resolves.toMatchObject({ success: false });
  });

  it('reintenta un premio con la misma referencia si se pierde el acuse', async () => {
    timed(null, new Error('timeout'));
    timed({ ...award, idempotent: true });
    const pay = () => db.awardPot('p1', 95, 5, 'g', undefined, receipt);
    await expect(pay()).resolves.toMatchObject({ success: false });
    await expect(pay()).resolves.toEqual({ success: true, balance_after: 105 });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
    expect(rpc).toHaveBeenCalledWith('award_pot', expect.objectContaining({
      p_winner_id: 'p1', p_game_id: 'g', p_payout: 95, p_rake: 5,
      p_pot_details: expect.objectContaining({ total: 100, operation_id: 'op' }),
    }));
  });

  it('premio sin comisión solo exige el crédito y transmite la ausencia de partida', async () => {
    timed({ success: true, win_result: win, balance_after: 110, rake_result: {} });
    await expect(db.awardPot('p1', 100, 0, undefined, undefined, { requireReceipt: true }))
      .resolves.toEqual({ success: true, balance_after: 110 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('award_pot', expect.objectContaining({
      p_game_id: null, p_pot_details: expect.objectContaining({ operation_id: 'unknown-p1-100-0' }),
    }));
  });

  it('el reembolso y la apuesta preservan referencias distintas sin partida asociada', async () => {
    timed(win);
    timed({ ...rake, balance_before: 110, balance_after: 10, ledger_id: 'bet' });
    await expect(db.refundPlayer('p1', 100, undefined, receipt)).resolves.toEqual({ success: true, balance_after: 110 });
    await expect(db.recordBet('p1', 100, undefined, undefined, { operationId: 'op2', phase: 'GUERRA' }))
      .resolves.toEqual({ success: true, balance_after: 10 });
    expect(rpc.mock.calls).toEqual([
      ['process_ledger_entry', expect.objectContaining({ p_game_id: null, p_direction: 'credit', p_type: 'refund', p_reference_id: 'op' })],
      ['process_ledger_entry', expect.objectContaining({ p_game_id: null, p_direction: 'debit', p_type: 'bet', p_reference_id: 'op2' })],
    ]);
  });

  it('sin deudores no hay movimiento y un error de banda no dispara cobros individuales', async () => {
    await expect(db.transferPiqueBanda('p1', [], 'g')).resolves.toEqual({ success: true, totalBanda: 0, payout: 0, rake: 0 });
    rpc.mockResolvedValueOnce({ data: null, error: new Error('timeout') });
    await expect(db.transferPiqueBanda('p1', [{ userId: 'p2', amountCents: 500 }], 'g'))
      .resolves.toEqual({ success: false, error: 'Error: timeout' });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('transfer_pique_banda', {
      p_transfer_id: 'g', p_game_id: 'g', p_winner_id: 'p1', p_losers: [{ user_id: 'p2', amount_cents: 500 }],
      p_metadata: { room_id: null, table_name: null, reason: 'banda' },
    });
  });

  it('un rechazo de pique con código sin texto sigue siendo definitivo', async () => {
    timed({ success: false, error_code: 'insufficient_balance' });
    await expect(db.settlePiqueRestart(settlement)).resolves.toEqual({
      status: 'rejected', errorCode: 'insufficient_balance', error: '',
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('settle_pique_restart', expect.objectContaining({
      p_operation_id: 'op', p_metadata: { room_id: null, table_name: null },
    }));
  });
});

describe('Fallos de la base durante la recuperación', () => {
  it('no confunde una respuesta nula con una comprobación negativa del ledger', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { verified: false, error_code: 'incomplete' }, error: null });
    const verify = () => db.verifyRecoveryFinancials('g', { potCents: 100, players: [] });
    await expect(verify()).rejects.toThrow('incierta');
    await expect(verify()).resolves.toEqual({ verified: false, gameId: 'g', errorCode: 'incomplete' });
  });

  it('conserva la sala recuperada sin inventar un plazo y rechaza una identidad en blanco', async () => {
    const row = {
      game_id: 'g', room_id: 'r', checkpoint_version: 4, state_hash: 'hash', private_state: {},
      roster_user_ids: ['a', 'b'], recovery_deadline_at: null, recovered_room_id: 'r2',
    };
    rpc.mockResolvedValueOnce({ data: [row], error: null })
      .mockResolvedValueOnce({ data: [{ ...row, recovered_room_id: '  ' }], error: null });
    await expect(db.loadPendingRecoveryCheckpoints()).resolves.toEqual([
      expect.objectContaining({ recoveredRoomId: 'r2', recoveryDeadlineAt: undefined, rosterUserIds: ['a', 'b'] }),
    ]);
    await expect(db.loadPendingRecoveryCheckpoints()).rejects.toThrow('respuesta inválida');
  });

  it.each([true, false, 'true', null])('solo renueva una reserva confirmada explícitamente (%j)', async renewed => {
    rpc.mockResolvedValueOnce({ data: { renewed }, error: null });
    await expect(db.renewRecoveredRoomMappingLease(mapping)).resolves.toEqual({ renewed: renewed === true });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('renew_game_recovery_room_mapping_lease', {
      p_game_id: 'g', p_recovered_room_id: 'r2', p_owner_id: 'a', p_claim_fence: 3,
    });
  });

  it('no prolonga una partida reanudada si se interrumpe la confirmación', async () => {
    const abortSignal = vi.fn().mockRejectedValue(new Error('corte'));
    rpc.mockReturnValueOnce({ abortSignal });
    const signal = AbortSignal.abort();
    await expect(db.renewResumedGameLease(mapping, signal)).resolves.toBe(false);
    expect(abortSignal).toHaveBeenCalledExactlyOnceWith(signal);
  });
});

describe('Conexión no disponible', () => {
  beforeEach(async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.resetModules();
    db = (await import('../SupabaseService.js')).SupabaseService;
  });
  afterEach(() => {
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it('no consulta referencias sin credenciales del servidor', async () => {
    await expect(db.trackingRoom('sala', 'mesa')).resolves.toBeUndefined();
  });

  it.each([
    ['apuesta sin fase', () => db.recordBet('p1', 100, 'g')],
    ['premio sin exigir recibo', () => db.awardPot('p1', 95, 5, 'g')],
    ['devolución sin exigir recibo', () => db.refundPlayer('p1', 100, 'g')],
    ['banda entre jugadores', () => db.transferPiqueBanda('p1', [{ userId: 'p2', amountCents: 300 }], 'g')],
    ['transferencia', () => db.transferFromTable({
      operationId: 'op', senderId: 'p1', recipientId: 'p2', roomId: 'r', amountCents: 100,
    })],
    ['registro de la nueva sala', () => db.saveRecoveredRoomMapping(mapping)],
    ['apertura del incidente', () => db.createRecoveryIncident({
      gameId: 'g', roomId: 'r', detectedAt: new Date(0), causeCode: 'process_restart',
    })],
    ['devolución de la partida vencida', () => db.expireRecoveryIncidentAndRefund({
      gameId: 'g', refunds: [{ userId: 'p1', amountCents: 100, operationId: 'op' }],
    })],
  ] as const)('sin clave no confirma %s', async (_, submit) => {
    await expect(submit()).resolves.toMatchObject({ success: false });
  });

  it('sin clave no reclama un incidente de recuperación', async () => {
    await expect(db.claimRecoveryIncident(mapping)).resolves.toMatchObject({ claimed: false });
  });

  it('sin clave no renueva la reserva de recuperación', async () => {
    await expect(db.renewRecoveredRoomMappingLease(mapping)).resolves.toMatchObject({ renewed: false });
  });

  it('sin clave no confirma la apertura de partida', async () => {
    await expect(db.createGameSession('g', 'Mesa')).resolves.toBe(false);
  });

  it('sin clave no confirma el cierre de partida', async () => {
    await expect(db.finishGameSession('g')).resolves.toBe(false);
  });

  it('no inventa saldo, movimientos, destinatarios ni recargas pendientes', async () => {
    await expect(db.hasTableTransferReceipt({
      operationId:'abc',senderId:'p1',recipientId:'p2',amountCents:200_000,roomId:'r',
    })).resolves.toBeNull();
    await expect(db.getWalletBalance('p1')).resolves.toBeNull();
    await expect(db.getWalletSnapshot('p1')).resolves.toBeNull();
    await expect(db.getExternalWalletMovements('p1', 4)).resolves.toBeNull();
    await expect(db.hasPendingDepositRequest('p1')).resolves.toBeNull();
    await expect(db.lookupUserByPhone('3000000000', 'sender-1')).resolves.toMatchObject({ success: false });
    await expect(db.releaseTableSeats('r', ['p1'])).resolves.toBe(false);
  });

  it.each(['PIQUE', 'APUESTA_4_CARTAS', 'JUEGO_VALIDACION', 'GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL'])(
    'envía a revisión las apuestas de %s sin ledger', async phase => {
      await expect(db.recordBet('p1', 100, 'g', 't', { phase, operationId: 'op' }))
        .resolves.toEqual({ success: false, error: 'Ledger no disponible', requiresReview: true });
    });

  it('no da por pagados premios, devoluciones ni reinicios que exigen acuse', async () => {
    const failure = { success: false, error: 'Ledger no disponible' };
    await expect(db.awardPot('p1', 95, 5, 'g', 't', receipt)).resolves.toEqual(failure);
    await expect(db.refundPlayer('p1', 95, 'g', receipt)).resolves.toEqual(failure);
    await expect(db.settlePiqueRestart(settlement)).resolves.toMatchObject({
      status: 'rejected', errorCode: 'service_role_unconfigured',
    });
  });

  it('no genera evidencia durable, reintegros ni confirmación de resolución', async () => {
    const checkpoint = {
      ...mapping, roomId: 'r2', checkpointVersion: 4, baseVersion: 3, stateHash: 'h4',
      baseStateHash: 'h3', rosterUserIds: ['p1'], privateState: {},
    };
    await expect(db.reserveExpiredResumedReviews('a')).rejects.toThrow('conexión autorizada');
    await expect(db.validateGameRecoveryClaim('g',4,'h4','a',3)).resolves.toBe(false);
    await expect(db.recordRecoveryRosterCheckpoint(checkpoint)).resolves.toBe(false);
    await expect(db.saveRecoveryCheckpoint(checkpoint)).resolves.toEqual({ success: false, error: 'service_role_unconfigured' });
    await expect(db.confirmRecoveryResumed(mapping, 4, 'h4')).resolves.toBe(false);
    await expect(db.resolveRecoveryIncident(mapping)).resolves.toMatchObject({ success: false, updated: false });
    await expect(db.deriveRecoveryRefunds('g')).resolves.toMatchObject({ success: false });
    await expect(db.markRecoveryIncidentManualReview({ gameId: 'g', reason: 'ledger' })).resolves.toMatchObject({ success: false });
    await expect(db.verifyRecoveryFinancials('g', { potCents: 100, players: [] })).resolves.toEqual({
      verified: false, gameId: 'g', errorCode: 'service_role_unconfigured',
    });
  });

  it('no publica identidades ni datos privados de soporte', async () => {
    await expect(db.getSocketIdentity('token')).resolves.toBeNull();
    await expect(db.communityProfile('p1', 'token')).resolves.toBeNull();
    await expect(db.directoryPlayers('p1', { id: 'p2' })).rejects.toThrow('Directorio no disponible');
    await expect(db.canAccessSupportTicket('t', player)).resolves.toBe(false);
    await expect(db.getSupportTicketEventState('t')).resolves.toBeNull();
    await expect(db.getSupportMessageEvent('m', 't', player)).resolves.toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it.each([true, false])('intenta guardar la repetición local aunque falle la base (disco=%s)', async saved => {
    save.mockReturnValueOnce(saved);
    await db.updatePlayerStats('p1', true, 95, 5);
    await db.saveReplay('g', 'seed', [{ action: 'fold' }], []);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      game_id: 'g', version: 2, timeline: [{ action: 'fold' }], rng_seed: 'seed',
    }));
  });
});

describe('Privacidad de soporte y comunidad', () => {
  const message = { id: 'm', ticket_id: 't', message: 'Hola', created_at: '2026-07-01T10:00:00Z', user_id: 'p1', from_admin: false };

  it.each([
    [{ user_id: 'p1' }, null, true], [{ user_id: 'p2' }, null, false],
    [null, null, false], [{ user_id: 'p1' }, new Error('sin acceso'), false],
  ] as const)('verifica la pertenencia del ticket antes de suscribir al jugador (%#)', async (data, error, allowed) => {
    const query = selection(data, error);
    await expect(db.canAccessSupportTicket('t', player)).resolves.toBe(allowed);
    expect(from).toHaveBeenCalledExactlyOnceWith('support_tickets');
    expect(query.eq).toHaveBeenCalledExactlyOnceWith('id', 't');
  });

  it('solo publica el estado del ticket, sin texto, identificadores privados ni adjuntos', async () => {
    const query = selection({ status: 'finalized', closed_by_role: 'admin', last_message_from: 'player', user_id: 'p1' });
    await expect(db.getSupportTicketEventState('t')).resolves.toEqual({
      status: 'finalized', closedByRole: 'admin', lastMessageFrom: 'player',
    });
    expect(query.select).toHaveBeenCalledExactlyOnceWith('status, closed_by_role, last_message_from');
    expect(query.eq).toHaveBeenCalledExactlyOnceWith('id', 't');
  });

  it.each([null, new Error('sin conexión')])('no propaga eventos sin datos confirmados (%#)', async error => {
    selection(error ? { status: 'attended' } : null, error);
    selection(error ? message : null, error);
    await expect(db.getSupportTicketEventState('t')).resolves.toBeNull();
    await expect(db.getSupportMessageEvent('m', 't', player)).resolves.toBeNull();
  });

  it.each([
    [player, { user_id: 'p2' }], [player, { from_admin: true }], [admin, { from_admin: false }],
  ] as const)('descarta mensajes ajenos o con remitente suplantado (%#)', async (identity, override) => {
    selection({ ...message, ...override });
    await expect(db.getSupportMessageEvent('m', 't', identity)).resolves.toBeNull();
  });

  it.each([player, admin])('reconstruye el mensaje de $role desde el registro del ticket', async identity => {
    const query = selection({ ...message, from_admin: identity.role === 'admin' });
    await expect(db.getSupportMessageEvent('m', 't', identity)).resolves.toEqual({
      messageId: 'm', ticketId: 't', message: 'Hola', timestamp: message.created_at, from: identity.role, userId: identity.userId,
    });
    expect(from).toHaveBeenCalledExactlyOnceWith('support_messages');
    expect(query.eq.mock.calls).toEqual([['id', 'm'], ['ticket_id', 't']]);
  });

  it('sin identidad o con sanción nunca lee el perfil comunitario', async () => {
    rpc.mockResolvedValueOnce({ data: { blocked: true }, error: null });
    await expect(db.communityProfile('', 'token')).resolves.toBeNull();
    await expect(db.communityProfile('p1', 'token')).resolves.toBeNull();
    expect(rpc).toHaveBeenCalledExactlyOnceWith('check_table_access', { p_user_id: 'p1' });
    expect(from).not.toHaveBeenCalled();
  });

  const folder = 'http://localhost:54321/storage/v1/object/public/avatars/p1/';
  it.each([
    [{ username: '  Ana ', avatar_url: folder + 'foto.png' }, null, { name: 'Ana', avatar: folder + 'foto.png' }],
    [{ username: 'Ana', avatar_url: folder + '../p2/foto.png' }, null, { name: 'Ana', avatar: null }],
    [{ username: null }, null, null],
    [{ username: 'privado@example.test' }, null, null],
    [{ username: 'Ana' }, new Error('fallo'), null],
    [null, null, null],
  ] as const)('publica únicamente el alias y el avatar de la carpeta propia (%#)', async (data, error, expected) => {
    rpc.mockResolvedValueOnce({ data: { blocked: false }, error: null });
    const query = selection(data, error);
    await expect(db.communityProfile('p1', 'token')).resolves.toEqual(expected);
    expect(query.eq.mock.calls).toEqual([['id', 'p1'], ['role', 'player']]);
    expect(query.select).toHaveBeenCalledExactlyOnceWith('username,avatar_url');
  });

  it('pagina el directorio sin aplicar una búsqueda vacía', async () => {
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), ilike: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), range: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValue({ data: [{ id: 'p2', username: 'Luis' }], error: null }),
    };
    from.mockReturnValueOnce(query);
    await expect(db.directoryPlayers('p1', { query: '', page: 2 })).resolves.toEqual([{ id: 'p2', name: 'Luis', avatar: null }]);
    expect(query.order.mock.calls).toEqual([['username'], ['id']]);
    expect(query.range).toHaveBeenCalledExactlyOnceWith(40, 60);
    expect(query.ilike).not.toHaveBeenCalled();
  });
});

describe('Identidad, supervisión y órdenes administrativas', () => {
  it('usa la configuración local si faltan ambas URL y deniega la identidad si falla el cliente', async () => {
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined);
    vi.resetModules();
    client.mockImplementationOnce(() => { throw new Error('offline'); });
    const isolated = (await import('../SupabaseService.js')).SupabaseService;
    await expect(isolated.getSocketIdentity('token')).resolves.toBeNull();
    expect(client).toHaveBeenLastCalledWith('http://127.0.0.1:54321', expect.any(String), expect.any(Object));
    expect(getUser).not.toHaveBeenCalled();
  });

  it.each([new Error('offline'), 'offline'])('no concede acceso si Auth falla (%#)', async error => {
    getUser.mockRejectedValueOnce(error);
    await expect(db.validateRecoveryIdentity('token', '')).resolves.toBe(false);
    await expect(db.validateRecoveryIdentity('token', 'p1')).resolves.toBe(false);
    await expect(db.getSocketIdentity(null)).resolves.toBeNull();
    expect(getUser).toHaveBeenCalledExactlyOnceWith('token');
    expect(from).not.toHaveBeenCalled();
  });

  it.each(['{', '{"sub":"p1","aal":"aal3"}'])('no infiere MFA de claims ilegibles o ajenas al contrato (%#)', async body => {
    getUser.mockResolvedValueOnce({ data: { user: { id: 'p1' } }, error: null });
    selection({ role: 'admin' });
    const identity = await db.getSocketIdentity('test.' + Buffer.from(body).toString('base64url') + '.test');
    expect(identity).toMatchObject({ userId: 'p1', role: 'admin', aal: null });
    await expect(db.canAccessSupportTicket('t', identity!)).resolves.toBe(false);
  });

  it('solo el primer intento consume la autorización de supervisión y los fallos cierran el acceso', async () => {
    getdel.mockResolvedValueOnce(JSON.stringify({ roomId: 'r', adminId: 'a' }))
      .mockResolvedValueOnce(null).mockResolvedValueOnce('{').mockRejectedValueOnce(new Error('offline'));
    const join = () => db.validateSupervisionToken('auth', 'r');
    await expect(Promise.all([join(), join()])).resolves.toEqual([{ valid: true, adminId: 'a' }, { valid: false }]);
    await expect(join()).resolves.toEqual({ valid: false });
    await expect(join()).resolves.toEqual({ valid: false });
    expect(getdel.mock.calls).toEqual(Array(4).fill(['supervision:r:auth']));
  });

  it('el panel exige un acuse inequívoco de la orden', async () => {
    rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({ data: true, error: new Error('timeout') });
    await expect(db.finishRoomCommand('ticket', 'applied')).resolves.toBe(true);
    await expect(db.finishRoomCommand('ticket', 'applied')).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledWith('admin_finish_room_command', { p_ticket: 'ticket', p_outcome: 'applied' });
  });
});

describe('Cierre, estadísticas y respaldo de la mano', () => {
  it('no inventa un plazo al abrir un incidente sin fecha de vencimiento', async () => {
    rpc.mockResolvedValueOnce({ data: { success: true }, error: null });
    await expect(db.createRecoveryIncident({ gameId: 'g', roomId: 'r', detectedAt: new Date(0), causeCode: 'process_restart' }))
      .resolves.toStrictEqual({ success: true, recoveryDeadlineAt: undefined });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('open_game_recovery_incident', {
      p_game_id: 'g', p_room_id: 'r', p_detected_at: '1970-01-01T00:00:00.000Z', p_cause_code: 'process_restart',
    });
  });

  it('un fallo de transporte no se informa como saldo insuficiente', async () => {
    rpc.mockRejectedValueOnce(new Error('timeout'));
    await expect(db.recordBet('p1', 200)).resolves.toEqual({
      success: false, error: 'Error: timeout', isBalanceError: false,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['primera', 1, 0, 0], ['chivo', 0, 1, 0], ['segunda', 0, 0, 1], [null, 0, 0, 0],
  ] as const)('la primera derrota cuenta una sola jugada especial (%s) sin reducir premios', async (play, primeras, chivos, segundas) => {
    selection(null);
    const insert = vi.fn();
    from.mockReturnValueOnce({ insert });
    await db.updatePlayerStats('p1', false, -700, 0, play);
    expect(insert).toHaveBeenCalledExactlyOnceWith({
      user_id: 'p1', games_played: 1, games_won: 0, total_won_cents: 0, total_lost_cents: 700,
      total_rake_paid_cents: 0, current_streak: 0, best_streak: 0, last_game_at: expect.any(String),
      primeras_count: primeras, chivos_count: chivos, segundas_count: segundas,
    });
  });

  it.each([
    { games_won: 1, total_won_cents: 300 },
    { games_won: 0, total_won_cents: 0 },
  ])('una derrota conserva el histórico de premios de $games_won victorias', async prior => {
    selection({ ...prior, games_played: 1, total_lost_cents: 0 });
    const update = vi.fn().mockReturnValue({ eq: vi.fn() });
    from.mockReturnValueOnce({ update });
    await db.updatePlayerStats('p1', false, -100);
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ...prior, games_played: 2, total_lost_cents: 100, current_streak: 0,
    }));
  });

  it('inicializa los contadores ausentes sin perder los de otras jugadas', async () => {
    selection({ total_lost_cents: 120, primeras_count: 2 });
    const eq = vi.fn();
    const update = vi.fn().mockReturnValue({ eq });
    from.mockReturnValueOnce({ update });
    await db.updatePlayerStats('p1', true, 95, 5, 'chivo');
    expect(update).toHaveBeenCalledExactlyOnceWith({
      games_played: 1, games_won: 1, total_won_cents: 95, total_lost_cents: 120,
      total_rake_paid_cents: 5, current_streak: 1, best_streak: 1, last_game_at: expect.any(String),
      primeras_count: 2, chivos_count: 1, segundas_count: 0,
    });
    expect(eq).toHaveBeenCalledExactlyOnceWith('user_id', 'p1');
  });

  it('no confirma el cierre si no puede leer la fila actualizada', async () => {
    const query = Object.assign(selection(null), { update: vi.fn().mockReturnThis() });
    query.maybeSingle.mockRejectedValueOnce(new Error('conexión interrumpida'));
    await expect(db.finishGameSession('g')).resolves.toBe(false);
    expect(query.update).toHaveBeenCalledExactlyOnceWith({ status: 'finished' });
    expect(query.eq).toHaveBeenCalledExactlyOnceWith('id', 'g');
    expect(query.in).toHaveBeenCalledExactlyOnceWith('status', ['in_progress', 'finished']);
  });

  const frames = [{
    seq: 1, ts: 123, eventIdx: 0, phase: 'PIQUE', dealerId: 'p2', activeManoId: 'p1', turnPlayerId: 'p1',
    pot: 100, piquePot: 20, currentMaxBet: 20, bottomCard: '', countdown: 10, players: [],
  }];
  const storeReplay = () => db.saveReplay('g', 'seed', [{ type: 'bet' }], [], [{ type: 'audit' }], {}, {}, 'r', 'Mesa', frames);

  it.each([true, false])('guarda los cuadros privados separados del replay aunque un respaldo falle (disco=%s)', async saved => {
    save.mockReturnValueOnce(saved);
    const insert = vi.fn().mockResolvedValue({ error: null });
    const upsert = vi.fn().mockResolvedValue({ error: saved ? new Error('cuadros no disponibles') : null });
    Object.assign(selection(null, new Error('error al cerrar')), { update: vi.fn().mockReturnThis() });
    from.mockReturnValueOnce({ insert }).mockReturnValueOnce({ upsert });
    await storeReplay();
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ game_id: 'g', version: 2, frames }));
    expect(from.mock.calls.slice(-2)).toEqual([['game_replays'], ['game_replay_frames']]);
    expect(insert).toHaveBeenCalledExactlyOnceWith({
      game_id: 'g', round_number: 1, rng_seed: 'seed', timeline: [{ type: 'bet' }], admin_timeline: [{ type: 'audit' }],
      players: [], final_hands: {}, pot_breakdown: {}, room_id: 'r', table_name: 'Mesa',
    });
    expect(upsert).toHaveBeenCalledExactlyOnceWith({ game_id: 'g', version: 2, frames });
  });

  it('si falla el replay no intenta insertar cuadros huérfanos y comunica la pérdida de ambos respaldos', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    save.mockReturnValueOnce(false);
    Object.assign(selection({ id: 'g' }), { update: vi.fn().mockReturnThis() });
    from.mockReturnValueOnce({ insert: vi.fn().mockResolvedValue({ error: 'offline' }) });
    await storeReplay();
    expect(from).toHaveBeenCalledWith('game_replays');
    expect(from).not.toHaveBeenCalledWith('game_replay_frames');
    expect(report.mock.calls.at(-1)?.[0]).toContain('ALSO FAILED');
  });
});

describe('Mesa inicial del catálogo', () => {
  it('reserva la referencia de una mesa temporal sin publicar una mesa nueva', async () => {
    selection(null);
    rpc.mockResolvedValueOnce({ data: 'id-temporal', error: null });
    const upsert = vi.fn().mockResolvedValue({ error: null });
    from.mockReturnValueOnce({ upsert });
    await expect(db.createGameSession('g', 'Mesa inicial')).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('reserve_temporary_game_table', { p_name: 'Mesa inicial' });
    expect(upsert).toHaveBeenCalledExactlyOnceWith({ id: 'g', table_id: 'id-temporal', status: 'in_progress' });
  });

  it('asocia cada partida a su propia mesa activa en el mismo proceso', async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    for (const name of ['Uno', 'Dos']) {
      const lookup = selection({ id: 'id-' + name });
      from.mockReturnValueOnce({ upsert });
      await expect(db.createGameSession('g-' + name, name)).resolves.toBe(true);
      expect(lookup.eq.mock.calls).toEqual([['name', name], ['is_active', true]]);
      expect(lookup.maybeSingle).toHaveBeenCalledOnce();
      expect(upsert).toHaveBeenLastCalledWith({ id: 'g-' + name, table_id: 'id-' + name, status: 'in_progress' });
    }
  });

  it('rechaza un nombre ambiguo sin crear mesas ni partidas', async () => {
    selection(null, new Error('varias filas'));
    await expect(db.createGameSession('g', 'Duplicada')).resolves.toBe(false);
    expect(from.mock.calls).toEqual([['tables']]);
  });

  it('cierra por identificador de partida aunque cambie el nombre del catálogo', async () => {
    const close = Object.assign(selection({ id: 'g' }), { update: vi.fn().mockReturnThis() });
    from.mockReturnValueOnce({ insert: vi.fn().mockResolvedValue({ error: null }) });
    await db.saveReplay('g', 'seed', [], [], undefined, undefined, undefined, 'r', 'Nombre anterior');
    expect(close.update).toHaveBeenCalledExactlyOnceWith({ status: 'finished' });
    expect(close.eq).toHaveBeenCalledExactlyOnceWith('id', 'g');
    expect(from.mock.calls).toEqual([['games'], ['game_replays']]);
  });

  it.each([null, new Error('rechazo')])('si falta la partida intenta insertar sin sobrescribir otra sesión (%#)', async error => {
    Object.assign(selection(null), { update: vi.fn().mockReturnThis() });
    selection({ id: 'a' });
    const insert = vi.fn().mockResolvedValue({ error });
    from.mockReturnValueOnce({ insert }).mockReturnValueOnce({ insert: vi.fn().mockResolvedValue({ error: null }) });
    await db.saveReplay('g', 'seed', [], []);
    expect(insert).toHaveBeenCalledExactlyOnceWith({ id: 'g', table_id: 'a', status: 'finished' });
    expect(from.mock.calls.some(([table]) => table === 'game_replays')).toBe(!error);
  });

  it.each([null, new Error('rechazo')])('no crea una partida sin confirmación de la mesa (%#)', async error => {
    selection(null);
    rpc.mockResolvedValueOnce({ data: null, error });
    await expect(db.createGameSession('g', 'Mesa inicial')).resolves.toBe(false);
    expect(from.mock.calls).toEqual([['tables']]);
  });
});


describe('Partidas verificadas tras el reinicio', () => {
  const writer = { roomId: 'r2', ownerId: 'a', fence: 3 };
  const checkpoint = {
    ...writer, gameId: 'g', checkpointVersion: 4, baseVersion: 3, stateHash: 'h4',
    baseStateHash: 'h3', rosterUserIds: ['p1','p2'], privateState: { recoveryProtocol: 2 },
  };

  it('exige un permiso literal y vuelve a enviar la misma captura si se pierde el acuse', async () => {
    for (const [data, error, expected] of [[true,null,true], [1,null,false], [true,{},false]] as const) {
      timed(data,error);
      expect(await db.validateGameRecoveryClaim('g',4,'h4','a',3)).toBe(expected);
      expect(rpc).toHaveBeenLastCalledWith('validate_game_recovery_claim', {
        p_game_id:'g',p_version:4,p_hash:'h4',p_owner_id:'a',p_fence:3,
      });
    }
    rpc.mockRejectedValueOnce(Error('acuse perdido')).mockResolvedValueOnce({ data:true });
    expect(await db.resumeVerifiedGame(checkpoint)).toBe(true);
    expect(rpc.mock.calls[3]).toEqual(rpc.mock.calls[4]);
    rpc.mockResolvedValueOnce({ data:{ saved:true } });
    expect(await db.resumeVerifiedGame(checkpoint)).toBe(false);
    rpc.mockResolvedValueOnce({ data:{ renewed:false, inactive:true } });
    expect(await db.renewRecoveredRoomMappingLease(mapping)).toEqual({renewed:false,inactive:true});
  });

  it('distingue un resultado comprobado de errores y respuestas incompletas de PostgreSQL', async () => {
    timed('verified');
    expect(await db.checkGameRecovery(checkpoint)).toBe('verified');
    timed('cancelled_crash');
    expect(await db.expireVerifiedGame(checkpoint)).toBe('cancelled_crash');
    timed(2);
    expect(await db.reopenExpiredRecoveredGames()).toBe(2);
    for (const error of [null, {code:'timeout'}]) {
      timed('desconocido',error);
      await expect(db.checkGameRecovery(checkpoint)).rejects.toThrow('Verificación');
      timed(null,error);
      await expect(db.expireVerifiedGame(checkpoint)).rejects.toThrow('Vencimiento');
      timed(null,error);
      await expect(db.reopenExpiredRecoveredGames()).rejects.toThrow('Barrido');
    }
    timed(-1);
    await expect(db.reopenExpiredRecoveredGames()).rejects.toThrow('Barrido');
  });

  it.each(['error','excepción','sin confirmación'])('reconsulta el mismo cierre ante %s de transporte', async mode => {
    const first = timed(null,{code:'timeout'});
    if (mode === 'excepción') first.mockRejectedValueOnce(Error('red'));
    timed({finished:true}, mode === 'sin confirmación' ? {code:'timeout'} : null);
    expect(await db.finishGameSession('g',writer)).toBe(mode !== 'sin confirmación');
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
    expect(from).not.toHaveBeenCalled();
  });

  it('renueva y cierra solo con la identidad de la generación y confirmación expresa', async () => {
    for (const [data,error,expected] of [[{renewed:true,finished:true},null,true],
      [null,null,false],[null,{code:'timeout'},false]] as const) {
      const signal = new AbortController().signal;
      const renew = timed(data,error);
      expect(await db.renewVerifiedGame('g',writer,signal)).toBe(expected);
      expect(renew).toHaveBeenCalledWith(signal);
      timed(data,error);
      if (error) timed(data,error);
      expect(await db.finishGameSession('g',writer)).toBe(expected);
      const operations = error ? ['renew','finish','finish'] : ['renew','finish'];
      for (const [i,op] of operations.entries()) {
        expect(rpc.mock.calls.at(i-operations.length)).toEqual(['write_recovered_game',{
          p_game_id:'g',p_room_id:'r2',p_owner_id:'a',p_fence:3,p_operation:op,p_payload:{p_game_id:'g'},
        }]);
      }
    }
    expect(from).not.toHaveBeenCalled();
  });
});

describe('Referencias públicas de sala', () => {
  const refs = { room: 'SAL-8', table: 'M-3', game: 'MAN-2' };
  it.each([
    { data: refs, game: 'mano', expected: refs },
    { data: refs, game: undefined, expected: { ...refs, game: undefined } },
    { data: { room: refs.room, table: 'M-0', game: 'privado' }, game: 'mano',
      expected: { room: refs.room, table: undefined, game: undefined } },
    { data: { room: 'SAL-0' }, game: 'mano', expected: undefined },
    { data: null, game: undefined, expected: undefined },
  ])('valida las etiquetas antes de publicarlas para $data', async ({ data, game, expected }) => {
    const signal = timed(data);
    await expect(db.trackingRoom('sala', 'mesa', game)).resolves.toStrictEqual(expected);
    expect(rpc).toHaveBeenCalledWith('tracking_room', { p_room: 'sala', p_table_name: 'mesa', p_game: game ?? null });
    expect(signal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });
  it('rechaza datos acompañados por un error', async () => {
    timed(refs, new Error('interrumpido'));
    await expect(db.trackingRoom('sala', 'mesa', 'mano')).resolves.toBeUndefined();
  });
});
