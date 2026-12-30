import { departedVoice, resolveVoiceAuthorization } from '../voice-authorization';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../../services/AlertService';
import { Room, type Client } from 'colyseus';
import type { MesaRoom } from '../MesaRoom';
import { cancelPendingPlayerReconnection, handleConnectionJoin, handleConnectionLeave } from '../core/ConnectionManager';
import { Player } from '../../schemas/GameState';
import { releaseTableSeat, verifyBetaSeats, trackBetaSeat } from '../core/TableSeats';
import { getWalletCursor, setWalletCursor, syncPlayerWallet } from '../core/WalletSync';
import { redis } from '../../services/redis';
import { LiveKitModerationService } from '../../services/LiveKitModerationService';
import { handleAdminKick, handleAdminMute, handleAdminUnmute, handleSanctionKick } from '../commands/AdminCommand';
import { SupabaseService } from '../../services/SupabaseService';
import { onWaitingRoomPlayerRemoved, checkPendingRecharges, collectBandaDebts, createWaitingRoomState, handleBrokeChoice, handleRechargeWaitVote, handleSpectatorVote, markBrokePlayers, onPlayerChipsChanged } from '../core/WaitingRoom';

vi.mock('../../services/SupabaseService', () => ({ SupabaseService: {
  canJoinBeta: vi.fn().mockResolvedValue(true), isBetaCampaignActive: vi.fn().mockResolvedValue(true),
  validateSupervisionToken: vi.fn(), getPlayerDevices: vi.fn(), recoverBetaSeat: vi.fn(), checkTableAccess: vi.fn().mockResolvedValue({ blocked: false }),
  reserveBetaSeat: vi.fn(), getWalletSnapshot: vi.fn(), releaseTableSeats: vi.fn(),
  renewTableSeats: vi.fn().mockResolvedValue(true), collectPiqueBandaDebts: vi.fn(), getExternalWalletMovements: vi.fn().mockResolvedValue([]), hasPendingDepositRequest: vi.fn(),
} }));
vi.mock('../core/WalletSync', { spy: true });
vi.mock('../../services/redis', () => ({ redis: { get: vi.fn(), call: vi.fn(), setex: vi.fn(), del: vi.fn(), zadd: vi.fn() } }));
vi.mock('../../services/LiveKitModerationService', () => ({ LiveKitModerationService: { muteParticipant: vi.fn(), unmuteParticipant: vi.fn(), removeParticipant: vi.fn() } }));

function setup() {
  let resolve!: (client: Client) => void;
  let reject!: (error: Error) => void;
  const pending = Object.assign(new Promise<Client>((res, rej) => { resolve = res; reject = rej; }), {
    reject: vi.fn(() => reject(new Error('cancelada'))),
  });
  const player = { id: 'p1', nickname: 'Ana', connected: true, cards: '1O,2O', supabaseUserId: 'user-1' };
  const other = { id: 'p2', connected: true };
  const oldClient = { sessionId: 'p1', send: vi.fn(), leave: vi.fn() } as unknown as Client;
  const newClient = { sessionId: 'p1', send: vi.fn(), leave: vi.fn() } as unknown as Client;
  const data = {
    roomId: 'room-1', spectators: new Map(), spectatorAdminIds: new Map(), waitingRoom: createWaitingRoomState(),
    state: { players: new Map([['p1', player], ['p2', other]]), phase: 'PIQUE', dealerId: 'p1', activeManoId: 'p1' },
    recoveryLocked: false, financialReviewLocked: false, seatOrder: ['p1', 'p2'], clientMap: new Map(), metadata: {}, mutedPlayerIds: new Set(),
    updateLobbyMetadata: vi.fn(), checkStartCountdown: vi.fn(), resetRoomState: vi.fn(),
    clearTurnTimer: vi.fn(), startTurnTimer: vi.fn(),
    noteRecoveryRosterChange: vi.fn(), unlockRecoveryWhenRosterReturns: vi.fn(),
    transferMano: vi.fn(), removePlayer: vi.fn(), allowReconnection: vi.fn(() => pending),
  };
  return { data, room: data as unknown as MesaRoom, oldClient, newClient, player, resolve, reject, pending };
}

describe('ConnectionManager reconexión', () => {
  function waitingTable() {
    const { data, room } = setup();
    const timeouts: Array<() => void> = [];
    Object.assign(room, {
      clock: { setTimeout: (fn: () => void) => { timeouts.push(fn); return { clear: vi.fn() }; } },
      waitingRoomTimeouts: () => ({ brokeChoice: 100, spectatorVote: 500, rechargeWaitVote: 500 }),
      broadcast: vi.fn(), stopCountdown: vi.fn(),
    });
    Object.assign(room.state, { phase: 'LOBBY', minPique: 500, rechargeWaitUntil: 0 });
    for (const id of ['p1', 'p2', 'p3']) room.state.players.set(id, Object.assign(new Player(), {
      id, supabaseUserId: `user-${id}`, connected: true, chips: id === 'p1' ? 0 : 1000,
    }));
    markBrokePlayers(room);
    const client = (sessionId: string) => ({ sessionId, send: vi.fn(), leave: vi.fn() }) as unknown as Client;
    async function rejoin(id: string) {
      const old = room.state.players.get(id)!;
      old.connected = false;
      const next = client(id + '-new');
      await handleConnectionJoin(room, next, { userId: old.supabaseUserId, chips: 9999 });
      return next;
    }
    return { data, room, client, rejoin, timeouts };
  }

  it.each(['confirmada', 'denegada', 'bloqueada'])('reserva de asiento %s con lectura atómica', async outcome => {
    const { room, client } = waitingTable();
    room.state.players.clear();
    const reserve = vi.mocked(SupabaseService.reserveBetaSeat).mockClear();
    const release = vi.mocked(SupabaseService.releaseTableSeats).mockClear();
    reserve.mockImplementationOnce(async () => {
      expect(room.state.players.size).toBe(0);
      if (outcome === 'bloqueada') room.financialReviewLocked = true;
      return outcome === 'denegada' ? null : { balanceCents: 3_200_000_000, cursor: 2 };
    });
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const joining = handleConnectionJoin(room, client('new'), { userId: 'user', chips: 9 });
      if (outcome === 'confirmada') {
        await joining;
        expect(room.state.players.get('new')?.chips).toBe(3_200_000_000);
        vi.mocked(SupabaseService.renewTableSeats).mockResolvedValueOnce(false);
        await expect(verifyBetaSeats(room)).resolves.toBe(false);
        room.state.players.delete('new');
        await releaseTableSeat(room, 'user');
      } else {
        await expect(joining).rejects.toThrow(/Beta 1|revisión financiera/);
        expect(room.state.players.size).toBe(0);
      }
      expect(SupabaseService.getWalletSnapshot).not.toHaveBeenCalled();
      expect(reserve).toHaveBeenCalledExactlyOnceWith('user', 'room-1', 5_000_000, expect.any(String));
      expect(release).toHaveBeenCalledWith('room-1', ['user'], reserve.mock.calls[0][3]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('CR beta: no consume el cursor de una cartera distinta al checkpoint de recuperación', async () => {
    const { room, client } = waitingTable();
    const p = room.state.players.get('p2')!;
    Object.assign(p, { connected: false, chips: 8_000_000 });
    Object.assign(room, { recoveryLocked: true, recoveryRosterUserIds: [p.supabaseUserId] });
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    try {
      vi.mocked(SupabaseService.getWalletSnapshot).mockResolvedValueOnce({ balanceCents: 9_000_000, cursor: 12 });
      await expect(handleConnectionJoin(room, client('nueva'), { userId: p.supabaseUserId })).rejects.toThrow(/saldo/);
      expect(getWalletCursor(room, p.supabaseUserId)).toBeUndefined();
      expect(room.state.players.has('nueva')).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('no pisa una transferencia confirmada durante la lectura del reingreso', async () => {
    const { room, client } = waitingTable();
    const p = room.state.players.get('p2')!;
    p.connected = false;
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    try {
      vi.mocked(SupabaseService.getWalletSnapshot).mockImplementationOnce(async () => {
        p.chips = 7_000_000;
        setWalletCursor(room, p.supabaseUserId, 12);
        return { balanceCents: 8_000_000, cursor: 11 };
      });
      await handleConnectionJoin(room, client('nueva'), { userId: p.supabaseUserId });
      expect(room.state.players.get('nueva')?.chips).toBe(7_000_000);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('deniega asientos nuevos en pausa aunque coincida el dispositivo y permite recuperar el propio', async () => {
    const { room, client, rejoin } = waitingTable();
    const gate = vi.mocked(SupabaseService.canJoinBeta).mockClear().mockResolvedValueOnce(false);
    room.state.players.get('p2')!.deviceId = 'same';
    await expect(handleConnectionJoin(room, client('new'), {
      userId: 'other', deviceId: 'same', chips: 5000,
    })).rejects.toThrow('Beta 1');
    await rejoin('p2');
    expect(gate).toHaveBeenCalledExactlyOnceWith('other');
    expect(room.state.players.size).toBe(3);
    expect(room.state.players.has('new')).toBe(false);
  });

  it('no abre otra plaza si vence el asiento durante la comprobación de acceso', async () => {
    const { room, client } = waitingTable();
    vi.mocked(SupabaseService.checkTableAccess).mockImplementationOnce(async () => {
      room.state.players.delete('p2');
      return { blocked: false };
    });
    await expect(handleConnectionJoin(room, client('next'), { userId: 'user-p2', chips: 6_000_000 }))
      .rejects.toThrow('El asiento ya no está disponible');
    expect(room.state.players.has('next')).toBe(false);
  });

  it('conserva el saldo en espera y el plazo original incluso tras dos cambios de sesión', async () => {
    const { room, data, rejoin, timeouts } = waitingTable();
    await rejoin('p1');
    const next = await rejoin('p1-new');
    expect(room.state.players.get(next.sessionId)).toMatchObject({ lobbyStatus: 'broke_choosing', isWaiting: true, chips: 0 });
    timeouts[0]();
    expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith(next.sessionId);
    expect(next.send).toHaveBeenCalledWith('broke-timeout', {});
    expect(room.waitingRoom.brokeTimers.size).toBe(0);
  });

  it('conserva objetivo, voto y aprobación al cambiar de sesión durante ambas votaciones', async () => {
    const { room, client, rejoin } = waitingTable();
    await handleBrokeChoice(room, client('p1'), { choice: 'spectate' });
    handleSpectatorVote(room, client('p2'), { approve: true });
    const target = await rejoin('p1');
    const voter = await rejoin('p2');
    expect(room.state.spectatorVoteTargetId).toBe(target.sessionId);
    handleSpectatorVote(room, voter, { approve: false });
    handleSpectatorVote(room, client('p3'), { approve: true });
    expect(room.state.players.get(target.sessionId)?.lobbyStatus).toBe('spectator');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValueOnce(true);
    await handleBrokeChoice(room, target, { choice: 'recharge_submitted' });
    handleRechargeWaitVote(room, voter, { choice: 'wait', minutes: 5 });
    const latestTarget = await rejoin(target.sessionId);
    const latestVoter = await rejoin(voter.sessionId);
    handleRechargeWaitVote(room, latestVoter, { choice: 'no_wait' });
    handleRechargeWaitVote(room, client('p3'), { choice: 'wait', minutes: 15 });
    expect(room.state.rechargeWaitMinutes).toBe(5);
    expect(room.state.rechargeWaitTargetIds).toBe(latestTarget.sessionId);
    expect([...room.waitingRoom.spectatorApproved]).toEqual([latestTarget.sessionId]);
  });

  describe('Lectura de saldo simultánea con el cobro de banda',()=>{
    beforeEach(()=>{
      vi.clearAllMocks();
      vi.stubEnv('VITEST',undefined);
      vi.stubEnv('NODE_ENV','development');
    });
    afterEach(()=>vi.unstubAllEnvs());

    const receipt={status:'confirmed' as const,collected:[{creditorUserId:'user-p2',amountCents:100}],remainingCents:0,idempotent:false};

    it.each(['saldo anterior','saldo actualizado'])('el acreedor que vuelve con %s recibe una sola vez el importe',async order=>{
      const {room,rejoin}=waitingTable();
      room.state.players.get('p1')!.chips=1000;
      const ack=Promise.withResolvers<typeof receipt>();
      vi.mocked(SupabaseService.collectPiqueBandaDebts).mockReturnValueOnce(ack.promise);
      const read=Promise.withResolvers<void>();
      const wallet=Promise.withResolvers<{balanceCents:number;cursor:number}>();
      vi.mocked(SupabaseService.getWalletSnapshot).mockImplementationOnce(()=>{
        read.resolve();
        return wallet.promise;
      });
      const joining=rejoin('p2');
      await read.promise;
      const debt=collectBandaDebts(room,'p1');
      if(order==='saldo anterior'){
        ack.resolve(receipt);
        await debt;
        wallet.resolve({balanceCents:1000,cursor:1});
      } else {
        wallet.resolve({balanceCents:1100,cursor:2});
        await joining;
        ack.resolve(receipt);
      }
      const creditor=await joining;
      expect(await debt).toBe(true);
      expect(room.state.players.get('p1')!.chips).toBe(900);
      expect(room.state.players.get(creditor.sessionId)!.chips).toBe(1100);
      expect(room.state.players.has('p2')).toBe(false);
      expect(room.broadcast).toHaveBeenCalledExactlyOnceWith('banda-pendiente-cobrada',{payerId:'p1',amountCents:100});
    });

    it('tras salir no concede una plaza nueva con el saldo previo al cobro pendiente',async()=>{
      const {room,client}=waitingTable();
      room.state.players.get('p1')!.chips=6_000_000;
      const ack=Promise.withResolvers<typeof receipt>();
      vi.mocked(SupabaseService.collectPiqueBandaDebts).mockReturnValueOnce(ack.promise);
      const debt=collectBandaDebts(room,'p1');
      room.state.players.delete('p1');
      onWaitingRoomPlayerRemoved(room,'p1');
      const read=vi.mocked(SupabaseService.reserveBetaSeat);
      read.mockResolvedValueOnce({balanceCents:6_000_000,cursor:1});
      const join=()=>handleConnectionJoin(room,client('otra'),{userId:'user-p1'});
      const failure=await join().then(()=>undefined,(cause:unknown)=>cause);
      ack.resolve(receipt);
      await debt;
      expect(room.state.players.has('otra')).toBe(false);
      expect(String(failure)).toContain('cobro');
      expect(SupabaseService.releaseTableSeats).toHaveBeenCalledExactlyOnceWith('room-1',['user-p1'],read.mock.calls[0][3]);
      read.mockResolvedValueOnce({balanceCents:5_999_900,cursor:2});
      await join();
      expect(room.state.players.get('otra')?.chips).toBe(5_999_900);
      expect(room.state.players.get('p2')?.chips).toBe(1100);
    });
  });

  it.each(['confirmed', 'rejected'] as const)('resuelve un único cobro %s en el asiento reconectado', async status => {
    const { room, rejoin } = waitingTable();
    const collect = vi.mocked(SupabaseService.collectPiqueBandaDebts);
    collect.mockClear();
    let finish!: () => void;
    collect.mockImplementation(() => new Promise(resolve => {
      finish = () => resolve(status === 'confirmed'
        ? { status, collected: [{ creditorUserId: 'user-p2', amountCents: 100 }], remainingCents: 0, idempotent: false }
        : { status, errorCode: 'REJECTED', error: 'rechazado' });
    }));
    room.state.players.get('p1')!.chips = 1000;
    const first = onPlayerChipsChanged(room, 'p1');
    const next = await rejoin('p1');
    const second = collectBandaDebts(room, next.sessionId);
    expect(collect).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, second]);
    expect(room.state.players.get(next.sessionId)).toMatchObject(status === 'confirmed'
      ? { chips: 900, isWaiting: false, lobbyStatus: '' }
      : { chips: 1000, isWaiting: true, lobbyStatus: 'broke_choosing' });
    expect(room.state.players.get('p2')?.chips).toBe(status === 'confirmed' ? 1100 : 1000);
    expect([...room.waitingRoom.debtBlocked]).toEqual(status === 'confirmed' ? [] : [next.sessionId]);
    expect([...room.waitingRoom.debtOperations.keys()]).toEqual(status === 'confirmed' ? [] : [next.sessionId]);
    expect(room.waitingRoom.debtInFlight.size).toBe(0);
  });

  it('mantiene los timers de espera si el último transporte se desconecta durante la gracia', async () => {
    const { room, data, client, rejoin, timeouts } = waitingTable();
    for (const id of ['p2', 'p3']) room.state.players.get(id)!.connected = false;
    const leaving = handleConnectionLeave(room, client('p1'), 1006);
    const next = await rejoin('p1');
    await leaving;
    expect(data.resetRoomState).not.toHaveBeenCalled();
    timeouts[0]();
    expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith(next.sessionId);
  });

  it('termina la verificación de solicitud y su revisión en el asiento que las inició', async () => {
    const { room, client, rejoin } = waitingTable();
    const pending = vi.mocked(SupabaseService.hasPendingDepositRequest);
    let reply!: (value: boolean) => void;
    pending.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
    const submitted = handleBrokeChoice(room, client('p1'), { choice: 'recharge_submitted' });
    const next = await rejoin('p1');
    reply(true);
    await submitted;
    expect(room.state.rechargeWaitTargetIds).toBe(next.sessionId);
    const checking = checkPendingRecharges(room);
    const latest = await rejoin(next.sessionId);
    setWalletCursor(room, 'user-p1', 14);
    reply(false);
    await checking;
    expect(SupabaseService.getExternalWalletMovements).toHaveBeenCalledWith('user-p1', 14);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(room.state.players.get(latest.sessionId)?.lobbyStatus).toBe('broke_choosing');
    expect(latest.send).toHaveBeenCalledWith('recharge-rejected', {});
  });

  it('remapea el pique en el mismo objeto cuando ganador y pagador recuperan sus sesiones', async () => {
    const { data, room } = setup();
    const contributions = new Map([['p1', 500], ['p2', 250]]);
    const payer = { sessionId: 'p2', userId: 'user-2', owedCents: 420, chargedCents: 120 };
    const settlement = { operationId: 'op-p1', gameId: 'game-2', roundNo: 3, winnerSessionId: 'p1', winnerUserId: 'user-1', refundCents: 500, payers: [payer], aborting: true, attempts: 2 };
    const original = structuredClone(settlement);
    Object.assign(room, { recoveryLocked: true, recoveryRosterUserIds: ['user-1', 'user-2'], piqueContributions: contributions, pendingPiqueSettlement: settlement });
    for (const [id, userId] of [['p1', 'user-1'], ['p2', 'user-2']]) {
      data.state.players.set(id, Object.assign(new Player(), { id, supabaseUserId: userId, connected: false, chips: 700 }));
      const joined = { sessionId: id + '-new', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      await handleConnectionJoin(room, joined, { userId, chips: 999 });
      expect(room.state.players.get(joined.sessionId)?.chips).toBe(700);
    }
    expect(room.piqueContributions).toBe(contributions);
    expect([...contributions]).toEqual([['p1-new', 500], ['p2-new', 250]]);
    expect(room.pendingPiqueSettlement).toBe(settlement);
    expect(settlement.payers[0]).toBe(payer);
    expect(settlement).toEqual({ ...original, winnerSessionId: 'p1-new', payers: [{ ...original.payers[0], sessionId: 'p2-new' }] });
    expect(data.noteRecoveryRosterChange).toHaveBeenCalledTimes(2);
    expect(syncPlayerWallet).not.toHaveBeenCalledWith(room, expect.anything());
  });

  it.each([4000, 1006])('mantiene la mano y los asientos durante recuperación al salir con código %i', async code => {
    const { data, room, player, oldClient, reject } = setup();
    data.recoveryLocked = true;
    const leaving = handleConnectionLeave(room, oldClient, code);
    if (code === 1006) {
      expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
      reject(new Error('expirada'));
    }
    await leaving;
    expect(player.connected).toBe(false);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.state.dealerId).toBe('p1');
    expect(data.checkStartCountdown).not.toHaveBeenCalled();
    expect(data.noteRecoveryRosterChange).toHaveBeenCalledOnce();
  });

  it.each([4000, 1006])('no transfiere la voz en retirada al recuperar el asiento tras salir con %i', async code => {
    const { data, room, oldClient, reject } = setup();
    Object.assign(data, { recoveryLocked: true, recoveryRosterUserIds: ['user-1'] });
    const player = Object.assign(new Player(), { id: 'p1', connected: true, supabaseUserId: 'user-1' });
    data.state.players.set('p1', player);
    const original = resolveVoiceAuthorization([player], [], 'user-1');
    if (!original.authorized || original.role !== 'player') throw new Error('Sin voz inicial');
    const removal = Promise.withResolvers<boolean>();
    const remove = vi.mocked(LiveKitModerationService.removeParticipant).mockClear().mockReturnValueOnce(removal.promise);
    vi.mocked(redis.zadd).mockClear();
    const leaving = handleConnectionLeave(room, oldClient, code);
    if (code === 1006) {
      expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
      reject(new Error('expirada'));
      await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(data.roomId, original.identity));
      removal.resolve(false);
      await leaving;
    }
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await handleConnectionJoin(room, joined, { userId: 'user-1' });
    const current = resolveVoiceAuthorization(room.state.players.values(), [], 'user-1');
    removal.resolve(false);
    await leaving;
    expect(current).toMatchObject({ authorized: true, role: 'player', identity: expect.stringMatching(/^seat-/) });
    expect(current).not.toEqual(original);
    expect(departedVoice(room, 'user-1')).toBe(original.identity);
    expect(redis.zadd).toHaveBeenCalledWith(expect.any(String), 'NX', expect.any(Number),
      JSON.stringify([data.roomId, original.identity]));
    expect(remove).toHaveBeenCalledExactlyOnceWith(data.roomId, original.identity);
    expect(data.state.players.has('p1')).toBe(false);
    expect(data.state.players.get('p3')?.connected).toBe(true);
  });

  it('silencia el asiento y el cliente vigentes si cambia la sesión durante la escritura en Redis', async () => {
    const { data, room, oldClient } = setup();
    Object.assign(data, { recoveryLocked: true, recoveryRosterUserIds: ['user-1'] });
    const player = Object.assign(new Player(), { id: 'p1', connected: true, supabaseUserId: 'user-1' });
    data.state.players.set('p1', player);
    data.clientMap.set('p1', oldClient);
    const voice = resolveVoiceAuthorization([player], [], 'user-1');
    if (!voice.authorized || voice.role !== 'player') throw new Error('Sin voz inicial');
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    const write = Promise.withResolvers<'OK'>();
    vi.mocked(redis.setex).mockReturnValueOnce(write.promise);
    const silence = vi.mocked(LiveKitModerationService.muteParticipant).mockClear().mockResolvedValue(true);
    vi.stubEnv('REDIS_URL', 'redis://test');
    try {
      const action = handleAdminMute(room, admin, { playerId: 'p1' });
      player.connected = false;
      const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      await handleConnectionJoin(room, joined, { userId: 'user-1' });
      write.resolve('OK');
      await action;
      expect(silence).toHaveBeenCalledExactlyOnceWith(data.roomId, voice.identity);
      expect(oldClient.send).not.toHaveBeenCalledWith('admin:muted', expect.anything());
      expect(joined.send).toHaveBeenCalledWith('admin:muted', expect.objectContaining({ muted: true }));
      expect(admin.send).toHaveBeenCalledWith('admin:moderation-state', { mutedPlayerIds: ['p3'] });
    } finally {
      vi.unstubAllEnvs();
      silence.mockReset();
    }
  });

  it('permite reintentar el audio tras retirar el silencio aunque LiveKit esté desconectado', async () => {
    const { data, room, oldClient } = setup();
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    data.clientMap.set('p1', oldClient);
    data.mutedPlayerIds.add('user-1');
    vi.mocked(redis.del).mockResolvedValueOnce(1);
    vi.mocked(LiveKitModerationService.unmuteParticipant).mockResolvedValueOnce(false);
    vi.stubEnv('REDIS_URL', 'redis://test');
    try {
      await handleAdminUnmute(room, admin, { playerId: 'p1' });
      expect(oldClient.send).toHaveBeenCalledExactlyOnceWith('admin:unmuted', { playerId: 'p1' });
      expect(admin.send).toHaveBeenCalledWith('admin:unmute-failed', { playerId: 'p1' });
      expect(admin.send).not.toHaveBeenCalledWith('admin:unmuted', expect.anything());
      expect(admin.send).toHaveBeenCalledWith('admin:moderation-state', { mutedPlayerIds: [] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([true, false])('solo reactiva el asiento vigente tras confirmar el borrado en Redis (%s)', async confirmed => {
    const { data, room, oldClient } = setup();
    const player = Object.assign(new Player(), { id: 'p1', connected: true, supabaseUserId: 'user-1' });
    data.state.players.set('p1', player);
    data.clientMap.set('p1', oldClient);
    data.mutedPlayerIds.add('user-1');
    const voice = resolveVoiceAuthorization([player], [], 'user-1');
    if (!voice.authorized || voice.role !== 'player') throw new Error('Sin voz inicial');
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    const deletion = Promise.withResolvers<number>();
    vi.mocked(redis.del).mockReturnValueOnce(deletion.promise);
    vi.mocked(redis.get).mockResolvedValueOnce('1');
    const resume = vi.mocked(LiveKitModerationService.unmuteParticipant).mockClear().mockResolvedValue(true);
    vi.stubEnv('REDIS_URL', 'redis://test');
    try {
      const action = handleAdminUnmute(room, admin, { playerId: 'p1' });
      player.connected = false;
      const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      await handleConnectionJoin(room, joined, { userId: 'user-1', chips: 6_000_000 });
      if (confirmed) deletion.resolve(1);
      else deletion.reject(new Error('offline'));
      await action;
      expect(data.mutedPlayerIds.has('user-1')).toBe(!confirmed);
      expect(oldClient.send).not.toHaveBeenCalledWith('admin:unmuted', expect.anything());
      if (confirmed) {
        expect(resume).toHaveBeenCalledExactlyOnceWith(data.roomId, voice.identity);
        expect(joined.send).toHaveBeenCalledWith('admin:unmuted', { playerId: 'p3' });
        expect(admin.send).toHaveBeenCalledWith('admin:unmuted', { playerId: 'p3' });
      } else {
        expect(resume).not.toHaveBeenCalled();
        expect(joined.send).not.toHaveBeenCalledWith('admin:unmuted', expect.anything());
        expect(admin.send).toHaveBeenCalledWith('admin:unmute-failed', expect.anything());
      }
    } finally {
      vi.unstubAllEnvs();
      resume.mockReset();
      vi.mocked(LiveKitModerationService.muteParticipant).mockClear();
    }
  });

  it('el reemplazo de sesión mantiene la voz si no comenzó ninguna retirada', async () => {
    const { data, room } = setup();
    Object.assign(data, { recoveryLocked: true, recoveryRosterUserIds: ['user-1'] });
    const player = Object.assign(new Player(), { id: 'p1', connected: true, supabaseUserId: 'user-1' });
    data.state.players.set('p1', player);
    const original = resolveVoiceAuthorization([player], [], 'user-1');
    player.connected = false;
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await handleConnectionJoin(room, joined, { userId: 'user-1' });
    expect(resolveVoiceAuthorization(room.state.players.values(), [], 'user-1')).toEqual(original);
    expect(departedVoice(room, 'user-1')).toBeUndefined();
  });

  it('conserva la voz al reconectar dentro de la gracia sin iniciar una retirada', async () => {
    const { data, room, oldClient, player, resolve, newClient } = setup();
    data.recoveryLocked = true;
    const original = resolveVoiceAuthorization([player], [], 'user-1');
    const remove = vi.mocked(LiveKitModerationService.removeParticipant).mockClear();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    await leaving;
    expect(resolveVoiceAuthorization([player], [], 'user-1')).toEqual(original);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([false, true])('revalida el roster tras la reconexión nativa sin sincronizar saldo, con fallo de envío %s', async fail => {
    const { data, room, player, oldClient, newClient, resolve } = setup();
    if (fail) vi.mocked(newClient.send).mockImplementationOnce(() => { throw new Error('Sin transporte'); });
    data.recoveryLocked = true;
    const rosterEvents: boolean[] = [];
    data.noteRecoveryRosterChange.mockImplementation(() => rosterEvents.push(player.connected));
    const atUnlock = vi.fn();
    data.unlockRecoveryWhenRosterReturns.mockImplementation(() => atUnlock(player.connected, data.clientMap.get('p1')));
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    await leaving;
    expect(atUnlock).toHaveBeenCalledWith(true, newClient);
    expect(rosterEvents).toEqual([false, true]);
    expect(syncPlayerWallet).not.toHaveBeenCalledWith(room, expect.anything());
  });

  it.each([false, true])('el último ghost reanuda el turno una sola vez, con fallo de envío %s', async fail => {
    const { data, room } = setup();
    Object.assign(data, { recoveryLocked: true, recoveryRosterUserIds: ['user-1'] });
    data.state.players.set('p1', Object.assign(new Player(), { id: 'p1', connected: false, supabaseUserId: 'user-1' }));
    Object.assign(data.state, { turnPlayerId: 'p1' });
    data.unlockRecoveryWhenRosterReturns.mockImplementation(() => {
      data.recoveryLocked = false;
      data.startTurnTimer();
    });
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    if (fail) vi.mocked(joined.send).mockImplementationOnce(() => { throw new Error('Sin transporte'); });
    await handleConnectionJoin(room, joined, { userId: 'user-1' });
    expect(data.startTurnTimer).toHaveBeenCalledOnce();
  });

  it('no crea un asiento nuevo si falta el ghost de un usuario del roster en recuperación', async () => {
    const { data, room, newClient } = setup();
    Object.assign(data, { recoveryLocked: true, recoveryRosterUserIds: ['user-3'] });
    const joined = { ...newClient, sessionId: 'p3' } as Client;
    await expect(handleConnectionJoin(room, joined, { userId: 'user-3', chips: 10_000_000 })).rejects.toThrow(/roster|recuperación/i);
    expect([...data.state.players.keys()]).toEqual(['p1', 'p2']);
    expect(data.clientMap.has('p3')).toBe(false);
  });

  it('no envía el estado si el transporte cambió antes de publicar la configuración', async () => {
    const { data, room, oldClient, newClient, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    data.updateLobbyMetadata.mockImplementation(() => { data.clientMap.delete(newClient.sessionId); });
    resolve(newClient);
    await leaving;
    expect(newClient.send).not.toHaveBeenCalledWith('room-config', expect.anything());
  });

  it('una expiración tardía conserva el asiento que ya volvió a conectarse', async () => {
    const { data, room, player, oldClient, reject } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    player.connected = true;
    reject(new Error('fin de gracia'));
    await leaving;
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.state.players.get('p1')).toBe(player);
  });

  it.each([
    ['disponible', 2], ['otro fallo', 2], ['declaración', 2], ['ya declaró', 1],
    ['otro transporte', 1], ['otra partida', 1],
    ['otra fase', 1], ['en revisión', 1], ['ya respondió', 1], ['espectador', 1],
  ] as const)('reintenta una sola vez la decisión tras reconectar sin reiniciar el reloj (%s)', async (caso, intentos) => {
    const { data, room, player, oldClient, newClient, resolve } = setup();
    const declara = caso === 'declaración' || caso === 'ya declaró';
    const message = declara ? 'declarar-juego-option' : 'paso-juego-choice';
    Object.assign(data.state, { phase: declara ? 'DECLARAR_JUEGO' : 'APUESTA_4_CARTAS', turnPlayerId: 'p1' });
    Object.assign(player, { cards: '1-O,2-C,3-B,4-E', hasActed: !declara });
    Object.assign(room, { pendingPasoJuegoPlayerId: declara ? '' : 'p1', isLateDecisionPhase: declara });
    const schedule = vi.fn((_callback: () => void, _delay: number) => ({ clear: vi.fn() }));
    Object.assign(room, { clock: { setTimeout: schedule } });
    let enviados = 0;
    vi.mocked(newClient.send).mockImplementation(name => {
      if (name !== message) return;
      enviados++;
      if (enviados === 1 || caso === 'otro fallo') {
        throw new Error('transporte no disponible');
      }
    });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    await leaving;
    expect(enviados).toBe(1);
    expect(data.startTurnTimer).toHaveBeenCalledOnce();
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 250);

    if (caso === 'otro transporte') data.clientMap.set('p1', oldClient);
    if (caso === 'otra partida') room.currentGameId = 'nueva';
    if (caso === 'otra fase') data.state.phase = 'DESCARTE';
    if (caso === 'en revisión') room.financialReviewLocked = true;
    if (caso === 'ya respondió') room.pendingPasoJuegoPlayerId = '';
    if (caso === 'ya declaró') Object.assign(player, { hasActed: true });
    if (caso === 'espectador') data.spectators.set('p1', newClient);
    schedule.mock.calls[0][0]();
    expect(enviados).toBe(intentos);
    expect(schedule).toHaveBeenCalledOnce();
    expect(data.startTurnTimer).toHaveBeenCalledOnce();
    expect(data.removePlayer).not.toHaveBeenCalled();
  });

  it('PIQUE conserva turno y reanuda timer tras reconexión nativa durante gracia', async () => {
    const { data, room, oldClient, newClient, resolve } = setup();
    Object.assign(data.state, { turnPlayerId: 'p1' });
    const clearTurnTimer = vi.fn(); const startTurnTimer = vi.fn();
    Object.assign(data, { clearTurnTimer, startTurnTimer });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(clearTurnTimer).toHaveBeenCalled();
    expect(startTurnTimer).not.toHaveBeenCalled();
    resolve(newClient);
    await leaving;
    expect(startTurnTimer).toHaveBeenCalledOnce();
  });

  it('PIQUE delega la baja definitiva una sola vez al expirar la gracia', async () => {
    const { data, room, oldClient, reject } = setup();
    Object.assign(data.state, { turnPlayerId: 'p1' });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(data.removePlayer).not.toHaveBeenCalled();
    reject(new Error('expirada'));
    await leaving;
    expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
  });
  it('protege descarte ya realizado ante salida antes de crear cola de reemplazos', async () => {
    const { data, room, oldClient, player } = setup();
    data.state.phase = 'DESCARTE';
    Object.assign(player, { isFolded: false, pendingDiscardCards: ['old-card'] });
    await handleConnectionLeave(room, oldClient, 4000);
    expect(data.financialReviewLocked).toBe(true);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.state.players.get('p1')).toBe(player);
  });
  it('rechaza ghost anónimo basado únicamente en deviceId sin exponer cartas', async () => {
    const { data, room } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', connected: false, cards: '1O,2O', deviceId: 'device', supabaseUserId: '' });
    data.state.players.set('p1', ghost);
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await expect(handleConnectionJoin(room, joined, { deviceId: 'device', chips: 10_000_000 })).rejects.toThrow();
    expect(data.state.players.get('p1')).toBe(ghost);
    expect(joined.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
  });

  it('conserva las últimas cartas conocidas al remapear la sesión autenticada', async () => {
    const { data, room } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', nickname: 'Ana', connected: false, supabaseUserId: 'user-1' });
    ghost.handBetCents = 9_700_000;
    data.state.players.set('p1', ghost);
    const cards = new Map([['p1', '1-O,2-O'], ['p2', '3-C']]);
    Object.assign(data, { snapshotBuilder: { lastKnownCards: cards }, unlockRecoveryWhenRosterReturns: vi.fn() });
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 10_000_000 });
    expect(room.state.players.get('p3')?.handBetCents).toBe(9_700_000);
    expect(cards.get('p3')).toBe('1-O,2-O');
    expect(cards.has('p1')).toBe(false);
    expect(cards.get('p2')).toBe('3-C');
  });
  it('salida voluntaria con reemplazos pendientes bloquea antes de resetear o retirar', async () => {
    const { data, room, oldClient, player } = setup();
    data.state.phase = 'COMPLETAR_DESCARTE';
    Object.assign(player, { pendingDiscardCards: ['old-card'] });
    data.state.players.get('p2')!.connected = false;
    await handleConnectionLeave(room, oldClient, 4000);
    expect(data.financialReviewLocked).toBe(true);
    expect(data.resetRoomState).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.state.players.get('p1')).toBe(player);
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await expect(handleConnectionJoin(room, joined, { userId: 'user-1', chips: 10_000_000 })).rejects.toThrow('revisión financiera');
    expect(data.state.players.has('p3')).toBe(false);
  });

  it('último jugador con reemplazos espera gracia y bloquea antes de retirar al vencer', async () => {
    const { data, room, oldClient, player, reject } = setup();
    data.state.phase = 'COMPLETAR_DESCARTE';
    Object.assign(player, { pendingDiscardCards: ['old-card'] });
    data.state.players.get('p2')!.connected = false;
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(data.resetRoomState).not.toHaveBeenCalled();
    expect(data.financialReviewLocked).toBe(false);
    reject(new Error('expirada'));
    await leaving;
    expect(data.financialReviewLocked).toBe(true);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.state.players.get('p1')).toBe(player);
  });

  it('la salida de quien ya completó sus reemplazos no activa el bloqueo de reparto', async () => {
    const { data, room, oldClient, player } = setup();
    data.state.phase = 'COMPLETAR_DESCARTE';
    Object.assign(player, { pendingDiscardCards: [] });
    await handleConnectionLeave(room, oldClient, 4000);
    expect(data.financialReviewLocked).toBe(false);
    expect(data.removePlayer).toHaveBeenCalledWith('p1');
  });

  it.each([4000, 1006])('conserva el roster ante desconexión %i durante revisión financiera', async (code) => {
    const { data, room, oldClient, player } = setup();
    data.financialReviewLocked = true;
    data.state.players.get('p2')!.connected = false;
    await handleConnectionLeave(room, oldClient, code);
    expect(player.connected).toBe(false);
    expect(data.state.players.has('p1')).toBe(true);
    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.resetRoomState).not.toHaveBeenCalled();
  });

  it('conserva el roster cuando vence una reconexión iniciada antes de revisión financiera', async () => {
    const { data, room, oldClient, reject } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    data.financialReviewLocked = true;
    reject(new Error('expirada'));
    await leaving;
    expect(data.state.players.has('p1')).toBe(true);
    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
  });

  it('la reconexión descarta el aviso de silencio si el admin ya lo retiró', async () => {
    const { data, room } = setup();
    const player = Object.assign(new Player(), { id: 'p1', connected: false, supabaseUserId: 'user-1' });
    data.state.players.set('p1', player);
    data.mutedPlayerIds.add('user-1');
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    const applied = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<void>();
    const mute = vi.mocked(LiveKitModerationService.muteParticipant).mockImplementationOnce(() => {
      started.resolve();
      return applied.promise;
    });
    vi.mocked(redis.get).mockResolvedValueOnce('1');
    vi.mocked(redis.del).mockResolvedValueOnce(1);
    vi.mocked(LiveKitModerationService.unmuteParticipant).mockResolvedValueOnce(true);
    vi.stubEnv('REDIS_URL', 'redis://test');
    try {
      const joining = handleConnectionJoin(room, joined, { userId: 'user-1', chips: 6_000_000 });
      await started.promise;
      await handleAdminUnmute(room, admin, { playerId: 'p3' });
      applied.resolve(true);
      await joining;
      expect(joined.send).toHaveBeenCalledWith('admin:unmuted', { playerId: 'p3' });
      expect(joined.send).not.toHaveBeenCalledWith('admin:muted', expect.anything());
    } finally {
      applied.resolve(true);
      mute.mockClear();
      vi.unstubAllEnvs();
    }
  });

  it('una sanción durante la salida conserva el asiento en retirada y solo lo elimina una vez', async () => {
    const { data, room, oldClient, player } = setup();
    data.state.phase = 'LOBBY';
    const voice = resolveVoiceAuthorization([player], [], 'user-1');
    if (!voice.authorized || voice.role !== 'player') throw new Error('Sin voz inicial');
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    Object.assign(data, { clients: [], removePlayer: vi.fn((id: string) => data.state.players.delete(id)) });
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<boolean>();
    const remove = vi.mocked(LiveKitModerationService.removeParticipant).mockClear()
      .mockImplementationOnce(() => { started.resolve(); return first.promise; }).mockResolvedValue(true);
    const proof = JSON.stringify({ adminId: 'admin-id', roomId: data.roomId, userId: 'user-1' });
    const leaving = handleConnectionLeave(room, oldClient, 4000);
    await started.promise;
    for (const requestId of ['inicial', 'reintento']) {
      vi.mocked(redis.call).mockResolvedValueOnce(proof as never);
      await handleSanctionKick(room, admin, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId });
    }
    first.resolve(true);
    await leaving;
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', {
      requestId: 'reintento', kicked: true, voiceRemoved: true,
    });
    expect(remove.mock.calls.every(([, id]) => id === voice.identity)).toBe(true);
    expect(data.removePlayer).toHaveBeenCalledTimes(1);
  });

  it('el silencio cubre asientos anteriores cuya salida sigue sin confirmar', async () => {
    const { data, room, oldClient, player } = setup();
    data.state.phase = 'LOBBY';
    const previous = resolveVoiceAuthorization([player], [], 'user-1');
    if (!previous.authorized || previous.role !== 'player') throw new Error('Sin voz inicial');
    const remove = vi.mocked(LiveKitModerationService.removeParticipant).mockClear()
      .mockRejectedValueOnce(new Error('Sin respuesta')).mockResolvedValueOnce(false).mockResolvedValue(true);
    const silence = vi.mocked(LiveKitModerationService.muteParticipant).mockClear().mockResolvedValue(true);
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin', admin);
    data.spectatorAdminIds.set('admin', 'admin-id');
    vi.stubEnv('REDIS_URL', 'redis://test');
    try {
      await handleConnectionLeave(room, oldClient, 4000);
      expect(redis.zadd).toHaveBeenCalledWith(expect.any(String), 'NX', expect.any(Number),
        JSON.stringify([data.roomId, previous.identity]));
      const next = { ...player, id: 'nuevo', connected: true };
      data.state.players.delete('p1');
      data.state.players.set(next.id, next);
      const current = resolveVoiceAuthorization([next], [], 'user-1');
      if (!current.authorized || current.role !== 'player') throw new Error('Sin voz nueva');
      expect(current.identity).not.toBe(previous.identity);
      await handleAdminMute(room, admin, { playerId: next.id });
      expect(silence).toHaveBeenCalledWith(data.roomId, current.identity);
      expect(admin.send).toHaveBeenCalledWith('admin:mute-failed', { playerId: next.id });
      vi.mocked(admin.send).mockClear();
      await handleAdminMute(room, admin, { playerId: next.id });
      expect(admin.send).not.toHaveBeenCalledWith('admin:mute-failed', expect.anything());
      expect(remove).toHaveBeenCalledTimes(3);
      expect(remove.mock.calls.every(([roomId, id]) => roomId === data.roomId && id === previous.identity)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      remove.mockReset();
      silence.mockReset();
    }
  });

  it('conserva el roster si se bloquea durante la revocación de voz de una salida consentida', async () => {
    const { data, room, oldClient, player } = setup();
    let finish!: (value: boolean) => void;
    vi.mocked(LiveKitModerationService.removeParticipant).mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    const leaving = handleConnectionLeave(room, oldClient, 4000);
    expect(LiveKitModerationService.removeParticipant).toHaveBeenCalledWith('room-1', 'user-1');
    data.financialReviewLocked = true;
    finish(true);
    await leaving;
    expect(data.state.players.get('p1')).toBe(player);
    expect(data.removePlayer).not.toHaveBeenCalled();
  });

  it('rechaza nuevos ingresos durante revisión financiera sin alterar el roster', async () => {
    const { data, room, newClient } = setup();
    data.financialReviewLocked = true;
    await expect(handleConnectionJoin(room, newClient, { userId: 'user-1', chips: 10_000_000 })).rejects.toThrow('revisión financiera');
    expect([...data.state.players.keys()]).toEqual(['p1', 'p2']);
  });
  it.each(['kick', 'sanción'])('cancela la reserva real al retirar por %s, sin restaurar ni enviar cartas', async (kind) => {
    const { data, room, oldClient, pending, player } = setup();
    const voice = resolveVoiceAuthorization([player], [], 'user-1');
    if (!voice.authorized || voice.role !== 'player') throw new Error('Asiento de voz no autorizado');
    // La retirada directa solo es segura en lobby; durante mano se rechaza.
    data.state.phase = 'LOBBY';
    const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
    data.spectators.set('admin' as never, admin as never);
    data.spectatorAdminIds.set('admin' as never, 'admin-id' as never);
    Object.assign(data, { clients: [], removePlayer: vi.fn((id: string) => data.state.players.delete(id)) });
    vi.mocked(LiveKitModerationService.removeParticipant).mockResolvedValue(true);
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    if (kind === 'kick') {
      await handleAdminKick(room, admin, { playerId: 'p1' });
    } else {
      vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-id', roomId: 'room-1', userId: 'user-1' }) as never);
      await handleSanctionKick(room, admin, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
    }
    await leaving;
    expect(pending.reject).toHaveBeenCalledOnce();
    expect(data.removePlayer).toHaveBeenCalledTimes(1);
    expect(data.state.players.has('p1')).toBe(false);
    expect(player.connected).toBe(false);
    expect(oldClient.send).not.toHaveBeenCalled();
    expect(LiveKitModerationService.removeParticipant).toHaveBeenCalledWith('room-1', voice.identity);
  });

  it.each(['kick', 'sanción'])('invalida el token reservado de Colyseus al retirar por %s', async (kind) => {
    vi.useFakeTimers();
    try {
      const { data, room, oldClient } = setup();
      data.state.phase = 'LOBBY';
      const admin = { sessionId: 'admin', send: vi.fn() } as unknown as Client;
      data.spectators.set('admin' as never, admin as never);
      data.spectatorAdminIds.set('admin' as never, 'admin-id' as never);
      Object.assign(data, { clients: [], removePlayer: vi.fn((id: string) => data.state.players.delete(id)) });
      vi.mocked(LiveKitModerationService.removeParticipant).mockResolvedValue(true);
      const sdkRoom = new Room();
      sdkRoom.autoDispose = false;
      Object.assign(oldClient, { reconnectionToken: 'token-p1' });
      Object.assign(data, { allowReconnection: sdkRoom.allowReconnection.bind(sdkRoom) });
      const leaving = handleConnectionLeave(room, oldClient, 1006);
      expect(sdkRoom.hasReservedSeat('p1', 'token-p1')).toBe(true);
      if (kind === 'kick') await handleAdminKick(room, admin, { playerId: 'p1' });
      else {
        vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-id', roomId: 'room-1', userId: 'user-1' }) as never);
        await handleSanctionKick(room, admin, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
      }
      await leaving;
      await Promise.resolve();
      expect(sdkRoom.hasReservedSeat('p1', 'token-p1')).toBe(false);
      expect(sdkRoom.checkReconnectionToken('token-p1')).toBeUndefined();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it('no restaura ni envía cartas si el jugador fue retirado durante la reserva', async () => {
    const { data, room, oldClient, newClient, player, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
    data.state.players.delete('p1');
    resolve(newClient);
    await leaving;

    expect(player.connected).toBe(false);
    expect(data.clientMap.has('p1')).toBe(false);
    expect(newClient.send).not.toHaveBeenCalled();
    expect(newClient.leave).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it.each([59_999, 60_000, 60_001])('Colyseus decide la reserva en PIQUE a los %i ms sin repetir efectos', async elapsed => {
    vi.useFakeTimers();
    try {
      const { room, data, oldClient, newClient, player } = setup();
      const token = 'reserva-p1';
      Object.assign(oldClient, { reconnectionToken: token });
      Object.assign(newClient, { reconnectionToken: 'renovada-p1' });
      Object.assign(data.state, { turnPlayerId: 'p1' });
      const sdk = new Room();
      sdk.autoDispose = false;
      const reserve = vi.fn(sdk.allowReconnection.bind(sdk));
      Object.assign(data, { allowReconnection: reserve });
      data.removePlayer.mockImplementation((id: string) => data.state.players.delete(id));
      const leaving = handleConnectionLeave(room, oldClient, 1006);
      expect(data.clearTurnTimer).toHaveBeenCalledOnce();
      expect(player.connected).toBe(false);
      expect(sdk.hasReservedSeat('p1', token)).toBe(true);
      expect(sdk.hasReservedSeat('p1', 'ajeno')).toBe(false);

      await vi.advanceTimersByTimeAsync(elapsed);
      const canRejoin = elapsed < 60_000;
      expect(sdk.checkReconnectionToken(token)).toBe(canRejoin ? 'p1' : undefined);
      expect(sdk.hasReservedSeat('p1', token)).toBe(canRejoin);
      // Simular la llegada del transporte solo si Colyseus aún valida el token.
      if (canRejoin) reserve.mock.results[0].value.resolve(newClient);
      await leaving;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sdk.checkReconnectionToken(token)).toBeUndefined();
      expect(cancelPendingPlayerReconnection(room, 'p1')).toBe(false);
      expect(data.transferMano).not.toHaveBeenCalled();
      expect(oldClient.send).not.toHaveBeenCalled();

      if (canRejoin) {
        expect(player.connected).toBe(true);
        expect(data.state.players.get('p1')).toBe(player);
        expect(data.clientMap.get('p1')).toBe(newClient);
        expect(data.startTurnTimer).toHaveBeenCalledOnce();
        expect(data.removePlayer).not.toHaveBeenCalled();
        expect(newClient.send).toHaveBeenCalledWith('private-cards', ['1O', '2O']);
        expect(vi.mocked(newClient.send).mock.calls.filter(([name]) => name === 'private-cards')).toHaveLength(1);
      } else {
        expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
        expect([...data.state.players.keys()]).toEqual(['p2']);
        expect(data.clientMap.has('p1')).toBe(false);
        expect(data.startTurnTimer).not.toHaveBeenCalled();
        expect(newClient.send).not.toHaveBeenCalled();
      }
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each([1006, 4001])('preserva la gracia de 60s para desconexión %i', async (code) => {
    const { data, room, oldClient, newClient, player, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, code);
    expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
    resolve(newClient);
    await leaving;

    expect(player.connected).toBe(true);
    expect(data.clientMap.get('p1')).toBe(newClient);
    expect(newClient.send).toHaveBeenCalledWith('private-cards', ['1O', '2O']);
  });

  it('no transfiere la mano ni elimina otro jugador cuando expira una reserva reemplazada', async () => {
    const { data, room, oldClient, reject } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    data.state.players.delete('p1');
    reject(new Error('expirada'));
    await leaving;

    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
  });

  it('permite cancelar la reserva pendiente sin ejecutar el cleanup de expiración', async () => {
    const { data, room, oldClient, pending } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(cancelPendingPlayerReconnection(room, 'p1')).toBe(true);
    await leaving;

    expect(pending.reject).toHaveBeenCalledOnce();
    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(cancelPendingPlayerReconnection(room, 'p1')).toBe(false);
  });

  it('cierra la conexión si la expulsión coincide con una reserva ya resuelta', async () => {
    const { data, room, oldClient, newClient, player, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    expect(cancelPendingPlayerReconnection(room, 'p1')).toBe(true);
    data.state.players.delete('p1');
    await leaving;

    expect(player.connected).toBe(false);
    expect(newClient.leave).toHaveBeenCalledWith(4403, expect.any(String));
    expect(newClient.send).not.toHaveBeenCalled();
    expect(data.clientMap.has('p1')).toBe(false);
  });

  it('cancela la reserva real de Colyseus y rechaza el token anterior', async () => {
    vi.useFakeTimers();
    try {
      const { data, room, oldClient } = setup();
      const sdkRoom = new Room();
      sdkRoom.autoDispose = false;
      Object.assign(oldClient, { reconnectionToken: 'token-p1' });
      Object.assign(data, { allowReconnection: sdkRoom.allowReconnection.bind(sdkRoom) });

      const leaving = handleConnectionLeave(room, oldClient, 1006);
      expect(sdkRoom.hasReservedSeat('p1', 'token-p1')).toBe(true);
      expect(cancelPendingPlayerReconnection(room, 'p1')).toBe(true);
      await leaving;
      await Promise.resolve();
      expect(sdkRoom.hasReservedSeat('p1', 'token-p1')).toBe(false);
      expect(sdkRoom.checkReconnectionToken('token-p1')).toBeUndefined();
      expect(data.removePlayer).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('conserva la obligación del pasador al reconectar con otra sesión', async () => {
    const { data, room, oldClient } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', nickname: 'Ana', connected: true, cards: '1O,2O', supabaseUserId: 'user-1' });
    data.state.players.set('p1', ghost);
    const passers = new Set(['p1']);
    const preBetPassers = new Set(['p1']);
    const reopenPending = new Set(['p1']);
    Object.assign(data, { seatOrder: ['p1'], piquePassPlayerIds: passers, piquePreBetPasserIds: preBetPassers, piqueReopenPendingIds: reopenPending, unlockRecoveryWhenRosterReturns: vi.fn() });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;

    await handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 6_000_000 });
    await leaving;
    expect(passers.has('p3')).toBe(true);
    expect(passers.has('p1')).toBe(false);
    expect([...preBetPassers]).toEqual(['p3']);
    expect([...reopenPending]).toEqual(['p3']);
  });

  it('remapea referencias activas sin reescribir historial al reconectar por identidad', async () => {
    const { data, room, oldClient } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', nickname: 'Ana', connected: true, cards: '1O,2O', supabaseUserId: 'user-1' });
    const other = Object.assign(new Player(), { id: 'p2', supabaseUserId: 'user-2' });
    data.state.players.set('p1', ghost);
    data.state.players.set('p2', other);
    const folds = new Map([['p1', 1], ['p2', 2]]);
    const voters = new Map([['p1', true], ['p2', false]]);
    const pending = { overallWinnerId: 'p1', potWinners: [{ winnerId: 'p1', payout: 100 }], activePlayers: [ghost, other], totalPayout: 100, totalRake: 0 };
    const history = [{ player: 'p1', event: 'paso', sidePots: pending.potWinners }];
    Object.assign(data.state, { turnPlayerId: 'p1', highestBetPlayerId: 'p1', proposedPiqueBy: 'p1' });
    Object.assign(data, {
      seatOrder: ['p1', 'p2'], unlockRecoveryWhenRosterReturns: vi.fn(),
      piqueFoldCount: folds, piqueVoters: voters, piqueProposerId: 'p1',
      juegoCallers: ['p2', 'p1'], pendingPiqueWinnerId: 'p1', pendingPiqueWinnerIds: ['p1', 'p2'],
      pendingPiqueContestantIds: ['p1', 'p2'], pendingPiqueReopenCallers: [{ playerId: 'p1', amount: 50 }],
      pendingLlevoJuegoPlayerId: 'p1', forcedShowdownRevealWinnerId: 'p1', pendingPasoJuegoPlayerId: 'p1',
      apuesta4OriginalManoId: 'p1', pasoPendienteIds: new Set(['p1']), juegoValidationPendingIds: new Set(['p1']),
      juegoValidationResponses: new Map([['p1', { action: 'voy' }]]), juegoValidationPlayersWithJuego: ['p1'],
      juegoValidationCallerId: 'p1', pendingShowdownData: pending, currentTimeline: history,
    });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 6_000_000 });
    await leaving;

    const active = data as unknown as MesaRoom;
    expect([...folds]).toEqual([['p3', 1], ['p2', 2]]);
    expect([...voters]).toEqual([['p3', true], ['p2', false]]);
    expect(active.state.highestBetPlayerId).toBe('p3');
    expect(active.state.proposedPiqueBy).toBe('p3');
    expect(active.piqueProposerId).toBe('p3');
    expect(active.juegoCallers).toEqual(['p2', 'p3']);
    expect(active.pendingPiqueWinnerId).toBe('p3');
    expect(active.pendingPiqueWinnerIds).toEqual(['p3', 'p2']);
    expect(active.pendingPiqueContestantIds).toEqual(['p3', 'p2']);
    expect(active.pendingPiqueReopenCallers).toEqual([{ playerId: 'p3', amount: 50 }]);
    expect([active.pendingLlevoJuegoPlayerId, active.forcedShowdownRevealWinnerId, active.pendingPasoJuegoPlayerId, active.apuesta4OriginalManoId, active.juegoValidationCallerId]).toEqual(Array(5).fill('p3'));
    expect([...active.pasoPendienteIds]).toEqual(['p3']);
    expect([...active.juegoValidationPendingIds]).toEqual(['p3']);
    expect([...active.juegoValidationResponses.keys()]).toEqual(['p3']);
    expect(active.juegoValidationPlayersWithJuego).toEqual(['p3']);
    expect(pending.overallWinnerId).toBe('p3');
    expect(pending.potWinners[0].winnerId).toBe('p3');
    expect(pending.activePlayers[0]).toBe(data.state.players.get('p3'));
    expect(history).toEqual([{ player: 'p1', event: 'paso', sidePots: [{ winnerId: 'p1', payout: 100 }] }]);
  });

  it('al restaurar por identidad cancela la reserva nativa anterior', async () => {
    const { data, room, oldClient, pending } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', nickname: 'Ana', connected: true, cards: '1O,2O', supabaseUserId: 'user-1' });
    data.state.players.set('p1', ghost);
    Object.assign(data, { seatOrder: ['p1'], updateLobbyMetadata: vi.fn(), unlockRecoveryWhenRosterReturns: vi.fn() });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;

    await handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 6_000_000 });
    expect(pending.reject).toHaveBeenCalledOnce();
    await leaving;
    expect(data.state.players.has('p3')).toBe(true);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(joined.send).toHaveBeenCalledWith('private-cards', ['1O', '2O']);
  });

  it('no envía cartas si expulsan al ghost mientras se verifica la moderación de voz', async () => {
    const { data, room } = setup();
    const ghost = Object.assign(new Player(), { id: 'p1', nickname: 'Ana', connected: false, cards: '1O,2O', supabaseUserId: 'user-1' });
    data.state.players.set('p1', ghost);
    Object.assign(data, { seatOrder: ['p1'], unlockRecoveryWhenRosterReturns: vi.fn() });
    data.mutedPlayerIds.add('user-1');
    let resume!: (value: string) => void;
    vi.mocked(redis.get).mockReturnValueOnce(new Promise((resolve) => { resume = resolve; }) as ReturnType<typeof redis.get>);
    const oldRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://test';
    try {
      const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      const joining = handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 6_000_000 });
      await vi.waitFor(() => expect(resume).toBeDefined());
      data.state.players.delete('p3');
      resume('1');
      await joining;

      expect(joined.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
      expect(joined.send).not.toHaveBeenCalledWith('room-config', expect.anything());
      expect(joined.leave).toHaveBeenCalledWith(4403, expect.any(String));
      expect(LiveKitModerationService.muteParticipant).not.toHaveBeenCalled();
    } finally {
      if (oldRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = oldRedisUrl;
    }
  });

  it.each(['retirado', 'reemplazado'])('detiene la incorporación normal si el jugador es %s durante la moderación de voz', async (change) => {
    const { data, room } = setup();
    data.state.players.clear();
    data.state.phase = 'LOBBY';
    data.state.dealerId = '';
    const seatOrder: string[] = [];
    Object.assign(data, { seatOrder });
    data.mutedPlayerIds.add('user-1');
    let resume!: (value: string) => void;
    vi.mocked(redis.get).mockClear().mockReturnValueOnce(new Promise((resolve) => { resume = resolve; }) as ReturnType<typeof redis.get>);
    const oldRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://test';
    try {
      const joined = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      const joining = handleConnectionJoin(room, joined, { userId: 'user-1', nickname: 'Ana', chips: 6_000_000 });
      await vi.waitFor(() => expect(redis.get).toHaveBeenCalledWith('voice-muted:room-1:user-1'));
      data.state.players.delete('p3');
      const replacement = { id: 'p3', nickname: 'Otra', connected: true, cards: '', supabaseUserId: 'user-2' };
      const replacementClient = { sessionId: 'p3', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      if (change === 'reemplazado') {
        data.state.players.set('p3', replacement);
        data.clientMap.set('p3', replacementClient);
      }
      resume('1');
      await joining;

      expect(seatOrder).toEqual([]);
      expect(data.state.dealerId).toBe('');
      expect(data.clientMap.get('p3')).toBe(change === 'reemplazado' ? replacementClient : undefined);
      expect(data.updateLobbyMetadata).not.toHaveBeenCalled();
      expect(data.checkStartCountdown).not.toHaveBeenCalled();
      expect(joined.send).not.toHaveBeenCalled();
      expect(joined.leave).toHaveBeenCalledWith(4403, expect.any(String));
    } finally {
      if (oldRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = oldRedisUrl;
    }
  });
});

describe('Transporte, moderación y titularidad durante la reserva', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:6379');
    vi.mocked(LiveKitModerationService.unmuteParticipant).mockResolvedValue(true);
    vi.mocked(LiveKitModerationService.removeParticipant).mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['vigente', 'retirado', 'silenciado otra vez'])('al caducar el silencio avisa solo al titular vigente (%s)', async state => {
    const { room, data, resolve, oldClient, newClient, player } = setup();
    data.mutedPlayerIds.add('user-1');
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(LiveKitModerationService.unmuteParticipant).mockImplementationOnce(async () => {
      if (state === 'retirado') data.state.players.delete('p1');
      if (state === 'silenciado otra vez') data.mutedPlayerIds.add('user-1');
      return true;
    });
    const reservation = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    await reservation;
    expect(redis.get).toHaveBeenCalledExactlyOnceWith('voice-muted:room-1:user-1');
    expect(LiveKitModerationService.unmuteParticipant).toHaveBeenCalledOnce();
    expect(data.mutedPlayerIds.has('user-1')).toBe(state === 'silenciado otra vez');
    if (state === 'vigente') {
      expect(newClient.send).toHaveBeenCalledWith('admin:unmuted', { playerId: 'p1' });
    } else expect(newClient.send).not.toHaveBeenCalledWith('admin:unmuted', expect.anything());
    if (state === 'retirado') {
      expect(newClient.leave).toHaveBeenCalledExactlyOnceWith(4403, expect.any(String));
      expect(newClient.send).not.toHaveBeenCalled();
      expect(data.clientMap.has('p1')).toBe(false);
      expect(player.connected).toBe(false);
    } else {
      expect(newClient.send).toHaveBeenCalledWith('private-cards', ['1O','2O']);
      expect(data.clientMap.get('p1')).toBe(newClient);
    }
  });

  it.each(['sin Redis', 'lectura fallida'])('no inventa una orden de voz con %s', async state => {
    const { room, data, resolve, oldClient, newClient } = setup();
    data.mutedPlayerIds.add('user-1');
    if (state === 'sin Redis') vi.stubEnv('REDIS_URL', undefined);
    else vi.mocked(redis.get).mockRejectedValueOnce(Error('sin respuesta'));
    const reservation = handleConnectionLeave(room, oldClient, 1006);
    resolve(newClient);
    await reservation;
    expect(data.mutedPlayerIds.has('user-1')).toBe(state === 'lectura fallida');
    expect(LiveKitModerationService.unmuteParticipant).not.toHaveBeenCalled();
    expect(newClient.send).not.toHaveBeenCalledWith('admin:unmuted', expect.anything());
    expect(newClient.send).toHaveBeenCalledWith('private-cards', ['1O','2O']);
  });

  it('la supervisión recibe los identificadores de asiento silenciados sin usuarios ni cartas', async () => {
    const { room, data, newClient } = setup();
    Object.assign(data, { broadcast: vi.fn() });
    data.mutedPlayerIds.add('user-1').add('p2');
    vi.mocked(SupabaseService.validateSupervisionToken).mockResolvedValueOnce({ valid:true, adminId:'admin' });
    const observer = Object.assign(newClient, { sessionId:'supervisor' });
    await handleConnectionJoin(room, observer, { spectator:true, supervisionToken:'prueba' });
    expect(vi.mocked(observer.send).mock.calls).toEqual([
      ['spectator:joined', { roomId:'room-1' }],
      ['admin:moderation-state', { mutedPlayerIds:['p1','p2'] }],
    ]);
    expect(room.state.players.has('supervisor')).toBe(false);
    expect(room.clientMap.has('supervisor')).toBe(false);
  });

  it.each([undefined, 'ajeno'])('un usuario fuera del roster no entra durante la recuperación (%s)', async userId => {
    const { room, newClient } = setup();
    room.recoveryLocked=true;
    room.recoveryRosterUserIds=['user-1'];
    await expect(handleConnectionJoin(room,newClient,{userId})).rejects.toThrow('roster original');
    expect(SupabaseService.checkTableAccess).not.toHaveBeenCalled();
    expect(newClient.send).not.toHaveBeenCalled();
  });

  it.each(['sanción', 'bloqueo financiero'])('comprueba de nuevo el acceso tras consultar la base por %s', async state => {
    const { room, newClient, player } = setup();
    player.connected=false;
    vi.mocked(SupabaseService.checkTableAccess).mockImplementationOnce(async()=>{
      if (state==='bloqueo financiero') room.financialReviewLocked=true;
      return {blocked:state==='sanción'};
    });
    await expect(handleConnectionJoin(room,newClient,{userId:'user-1'})).rejects.toThrow(
      state==='sanción' ? 'sanción activa' : 'revisión financiera',
    );
    expect(room.state.players.get('p1')).toBe(player);
    expect(player.connected).toBe(false);
    expect(newClient.send).not.toHaveBeenCalled();
  });

  it.each([4000,1006])('cancela la introducción una vez al abandonar con código %i', async code=>{
    const { room, data, oldClient, player, reject }=setup();
    room.state.phase='STARTING';
    const cancel=vi.fn();
    Object.assign(data,{cancelUnwrittenIntro:cancel});
    const task=handleConnectionLeave(room,oldClient,code);
    if (code===1006) {
      expect(cancel).not.toHaveBeenCalled();
      reject(Error('plazo agotado'));
    }
    await task;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(player);
    expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('conserva la evidencia del pique al agotar la reserva con otro competidor activo', async()=>{
    const { room, data, oldClient, reject }=setup();
    room.state.piquePot=100;
    room.piqueContributions=new Map([['p1',100]]);
    const task=handleConnectionLeave(room,oldClient,1006);
    reject(Error('plazo agotado'));
    await task;
    expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
    expect(data.resetRoomState).not.toHaveBeenCalled();
    expect(room.piqueContributions.get('p1')).toBe(100);
    expect(room.state.piquePot).toBe(100);
  });

  it('mantiene independientes dos reservas simultáneas en la misma sala',async()=>{
    const {room,data,oldClient,newClient,resolve}=setup();
    const second={sessionId:'p2',send:vi.fn(),leave:vi.fn()} as unknown as Client;
    const wait=Promise.withResolvers<Client>();
    data.allowReconnection.mockReturnValueOnce(Object.assign(wait.promise,{reject:vi.fn()}));
    const firstLeave=handleConnectionLeave(room,oldClient,1006);
    const secondLeave=handleConnectionLeave(room,second,1006);
    wait.resolve(newClient);
    await firstLeave;
    expect(data.clientMap.get('p1')).toBe(newClient);
    expect(data.resetRoomState).not.toHaveBeenCalled();
    expect(cancelPendingPlayerReconnection(room,'p1')).toBe(false);
    resolve(second);
    await secondLeave;
    expect(data.clientMap.get('p2')).toBe(second);
    expect(second.send).not.toHaveBeenCalledWith('private-cards',expect.anything());
    expect(data.removePlayer).not.toHaveBeenCalled();
  });
});


describe('Identidad y saldo al sustituir el transporte',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.stubEnv('VITEST',undefined);
    vi.stubEnv('NODE_ENV','development');
    vi.stubEnv('REDIS_URL','redis://127.0.0.1:6379');
    vi.mocked(SupabaseService.checkTableAccess).mockResolvedValue({blocked:false});
    vi.mocked(syncPlayerWallet).mockResolvedValue(0);
  });
  afterEach(()=>{
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  function returning(phase='PIQUE') {
    const {room,data,newClient}=setup();
    const player=Object.assign(new Player(),{id:'p1',nickname:'Ana',supabaseUserId:'user-1',
      chips:6_000_000,connected:false,cards:'1-O,2-O'});
    room.state.players.set('p1',player);
    room.state.phase=phase;
    Object.assign(room.state,{lateralAwards:[{winnerId:'p1'},{winnerId:'p2'}]});
    const client=Object.assign(newClient,{sessionId:'nueva'});
    const join=()=>handleConnectionJoin(room,client,{userId:'user-1',chips:999_999_999});
    return {room,data,player,client,join};
  }

  it('no sustituye al jugador ni revela cartas cuando no hay saldo verificable',async()=>{
    const {room,player,client,join}=returning();
    vi.mocked(SupabaseService.getWalletSnapshot).mockResolvedValueOnce(null);
    await expect(join()).rejects.toThrow('verificar el saldo');
    expect(room.state.players.get('p1')).toBe(player);
    expect(room.state.players.has('nueva')).toBe(false);
    expect(client.send).not.toHaveBeenCalled();
  });

  it.each(['LOBBY','PIQUE','GUERRA_LATERAL'])('recupera por usuario y conserva al ganador del lateral en %s',async phase=>{
    const {room,client,join}=returning(phase);
    if(phase==='GUERRA_LATERAL') setWalletCursor(room,'user-1',12);
    room.references={room:'ref-sala',table:'ref-mesa',game:'ref-mano'};
    vi.mocked(SupabaseService.getWalletSnapshot).mockResolvedValueOnce({balanceCents:8_000_000,cursor:10});
    await join();
    expect(room.state.players.has('p1')).toBe(false);
    expect(room.state.players.get('nueva')?.chips).toBe(phase==='LOBBY'?8_000_000:6_000_000);
    expect(room.state.lateralAwards.map(row=>row.winnerId)).toEqual(['nueva','p2']);
    expect(room.seatOrder).toEqual(['nueva','p2']);
    expect(getWalletCursor(room,'user-1')).toBe(phase==='GUERRA_LATERAL'?12:10);
    expect(client.send).toHaveBeenCalledWith('room-config',expect.objectContaining({table:'ref-mesa',game:phase==='LOBBY'?undefined:'ref-mano'}));
    if(phase==='LOBBY') expect(client.send).not.toHaveBeenCalledWith('private-cards',expect.anything());
    else expect(client.send).toHaveBeenCalledWith('private-cards',['1-O','2-O']);
  });

  it('un jugador en espera conserva su sitio fuera del orden de reparto',async()=>{
    const {room,player,join}=returning();
    room.seatOrder=['p2'];
    player.cards='';
    player.isWaiting=true;
    vi.mocked(SupabaseService.getWalletSnapshot).mockResolvedValueOnce({balanceCents:8_000_000,cursor:10});
    await join();
    expect(room.seatOrder).toEqual(['p2']);
    expect(room.state.players.get('nueva')?.isWaiting).toBe(true);
  });

  it.each(['sustitución','revisión'])('protege el reingreso si cambia el estado durante la consulta de silencio por %s',async change=>{
    const {room,data,client,join}=returning();
    const replacement={sessionId:'nueva',send:vi.fn()} as unknown as Client;
    data.mutedPlayerIds.add('user-1');
    vi.mocked(SupabaseService.getWalletSnapshot).mockResolvedValueOnce({balanceCents:6_000_000,cursor:10});
    vi.mocked(redis.get).mockImplementationOnce(async()=>{
      if(change==='sustitución'){
        data.state.players.delete('nueva');
        data.clientMap.set('nueva',replacement);
      } else room.financialReviewLocked=true;
      return '1';
    });
    await join();
    if(change==='sustitución'){
      expect(client.leave).toHaveBeenCalledExactlyOnceWith(4403,expect.any(String));
      expect(data.clientMap.get('nueva')).toBe(replacement);
      expect(client.send).not.toHaveBeenCalled();
    } else {
      expect(room.financialReviewLocked).toBe(true);
      expect(data.clientMap.get('nueva')).toBe(client);
      expect(syncPlayerWallet).not.toHaveBeenCalled();
    }
    expect(data.checkStartCountdown).not.toHaveBeenCalled();
    expect(data.startTurnTimer).not.toHaveBeenCalled();
  });

  it('al entrar a mitad de mano usa la configuración y el saldo de la mesa sin repartir',async()=>{
    const {room,newClient}=setup();
    const client=Object.assign(newClient,{sessionId:'p3'});
    Object.assign(room.metadata,{disabledChips:[25],minEntry:5_000_000,minPique:900_000,isCustom:true});
    room.references={room:'ref-sala',table:'ref-mesa',game:'ref-mano'};
    vi.mocked(SupabaseService.reserveBetaSeat).mockResolvedValueOnce({balanceCents:7_000_000,cursor:27});
    await handleConnectionJoin(room,client,{userId:'user-3',chips:9});
    expect(room.state.players.get('p3')).toMatchObject({isWaiting:true,chips:7_000_000});
    expect(room.seatOrder).toEqual(['p1','p2']);
    expect(client.send).toHaveBeenCalledExactlyOnceWith('room-config',{
      disabledChips:[25],minEntry:5_000_000,minPique:900_000,isCustom:true,table:'ref-mesa',game:'ref-mano',
    });
    expect(getWalletCursor(room,'user-3')).toBe(27);
  });

  it('una incorporación sin identidad previa emite el aviso sin consultar otra cartera',async()=>{
    const {room,newClient}=setup();
    const client=Object.assign(newClient,{sessionId:'visor'});
    const warn=vi.spyOn(AlertService,'identity').mockImplementation(()=>{});
    room.state.phase='LOBBY';
    room.references={room:'ref-sala',table:'ref-mesa',game:'ref-mano'};
    await handleConnectionJoin(room,client,{nickname:'Invitado',chips:8_000_000});
    expect(warn).toHaveBeenCalledExactlyOnceWith('Invitado','visor','room-1');
    expect(room.state.players.get('visor')?.supabaseUserId).toBe('');
    expect(SupabaseService.getWalletSnapshot).not.toHaveBeenCalled();
    expect(client.send).toHaveBeenCalledWith('room-config',expect.objectContaining({table:'ref-mesa',game:undefined}));
    expect(client.send).not.toHaveBeenCalledWith('private-cards',expect.anything());
  });
});


describe('Dos interrupciones sucesivas del mismo asiento',()=>{
  afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

  it.each(['acuse','vencimiento'])('la reserva antigua no puede retirar al titular ni revelar cartas tras una nueva caída (%s)',async mode=>{
    const {room,data,oldClient,newClient,player,resolve}=setup();
    const outdated=Promise.withResolvers<Client>();
    data.allowReconnection.mockReturnValueOnce(Object.assign(outdated.promise,{reject:vi.fn()}));
    const previous=handleConnectionLeave(room,oldClient,1006);
    const second={sessionId:'p1',send:vi.fn(),leave:vi.fn()} as unknown as Client;
    const current=handleConnectionLeave(room,second,1006);
    if(mode==='acuse') outdated.resolve(second);
    else outdated.reject(Error('caducó la primera reserva'));
    await previous;
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(player.connected).toBe(false);
    expect(second.send).not.toHaveBeenCalled();
    expect(data.clientMap.has('p1')).toBe(false);
    resolve(newClient);
    await current;
    expect(player.connected).toBe(true);
    expect(data.clientMap.get('p1')).toBe(newClient);
    expect(newClient.send).toHaveBeenCalledWith('private-cards',['1O','2O']);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(cancelPendingPlayerReconnection(room,'p1')).toBe(false);
  });

  it.each([4000,1006])('conserva el asiento si el reinicio de la sala vacía requiere revisión (%i)',async code=>{
    const {room,data,oldClient}=setup();
    room.state.phase='LOBBY';
    data.state.players.delete('p2');
    data.resetRoomState.mockImplementationOnce(()=>{room.financialReviewLocked=true;});
    await handleConnectionLeave(room,oldClient,code);
    expect(data.resetRoomState).toHaveBeenCalledOnce();
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.allowReconnection).not.toHaveBeenCalled();
    expect(room.state.players.has('p1')).toBe(true);
  });
});


describe('Beta 1, plaza original ante una caída del proveedor',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.stubEnv('VITEST',undefined);
    vi.stubEnv('NODE_ENV','development');
    vi.mocked(SupabaseService.checkTableAccess).mockResolvedValue({blocked:false});
    vi.mocked(LiveKitModerationService.removeParticipant).mockResolvedValue(true);
  });
  afterEach(()=>{
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['denegada','nueva reserva','sala cerrada','revisión'])('no reabre la plaza con la confirmación anterior si queda %s',async state=>{
    const {room,newClient,player}=setup();
    player.connected=false;
    trackBetaSeat(room,'user-1','reserva');
    vi.mocked(SupabaseService.renewTableSeats).mockImplementationOnce(async()=>{
      if(state==='nueva reserva') trackBetaSeat(room,'user-1','nueva');
      return state!=='denegada';
    });
    const invalidLease=state==='denegada'||state==='nueva reserva';
    if(!invalidLease) vi.mocked(SupabaseService.getWalletSnapshot).mockImplementationOnce(async()=>{
      if(state==='sala cerrada') Object.assign(room,{isDisposedForJoin:true});
      else room.financialReviewLocked=true;
      return {balanceCents:7_000_000,cursor:17};
    });
    await expect(handleConnectionJoin(room,newClient,{userId:'user-1'})).rejects.toThrow(invalidLease?'reserva de Beta 1':'revisión financiera');
    expect(SupabaseService.renewTableSeats).toHaveBeenCalledExactlyOnceWith('room-1',['user-1']);
    expect(SupabaseService.getWalletSnapshot).toHaveBeenCalledTimes(invalidLease?0:1);
    expect(SupabaseService.reserveBetaSeat).not.toHaveBeenCalled();
    expect(newClient.send).not.toHaveBeenCalled();
    expect(room.state.players.get('p1')).toBe(player);
    expect(player.connected).toBe(false);
    expect(getWalletCursor(room,'user-1')).toBeUndefined();
  });

  it.each(['LOBBY','PIQUE'])('la reconexión nativa devuelve solo las referencias vigentes en %s',async phase=>{
    const {room,oldClient,newClient,resolve}=setup();
    room.state.phase=phase;
    room.references={room:'privada',table:'mesa',game:'mano'};
    const work=handleConnectionLeave(room,oldClient,1006);
    resolve(newClient);
    await work;
    expect(newClient.send).toHaveBeenCalledWith('room-config',expect.objectContaining({
      table:'mesa',game:phase==='LOBBY'?undefined:'mano',
    }));
    expect(JSON.stringify(vi.mocked(newClient.send).mock.calls)).not.toContain('privada');
  });

  it.each(['retirado','denegada','sustituida','sin respuesta','recuperada','cerrada','sin reserva'])(
    'comprueba la sesión antes de devolver el asiento tras la interrupción (%s)',async state=>{
      vi.useFakeTimers();
      const {room,oldClient,player,reject,data}=setup();
      Object.assign(player,{deviceId:'actual'});
      Object.assign(room,{sessions:{wasRefused:()=>false,isUnavailable:()=>true}});
      if(state!=='sin reserva') trackBetaSeat(room,'user-1','reserva');
      const devices=vi.mocked(SupabaseService.getPlayerDevices);
      const restore=vi.mocked(SupabaseService.recoverBetaSeat);
      devices.mockImplementationOnce(async()=>{
        if(state==='retirado') data.state.players.delete('p1');
        return null;
      }).mockResolvedValue(new Map([['user-1','actual']]));
      restore.mockImplementation(async()=>{
        if(state==='sustituida') trackBetaSeat(room,'user-1','nueva');
        if(state==='cerrada') room.financialReviewLocked=true;
        if(state==='sin respuesta' && restore.mock.calls.length===1) return null;
        return state!=='denegada';
      });
      const work=handleConnectionLeave(room,oldClient,1006);
      reject(Error('plazo agotado'));
      await vi.advanceTimersByTimeAsync(4999);
      expect(devices).toHaveBeenCalledOnce();
      expect(restore).not.toHaveBeenCalled();
      expect(data.removePlayer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      if(state==='sin reserva') expect(restore).not.toHaveBeenCalled();
      else if(state!=='retirado') expect(restore).toHaveBeenCalledExactlyOnceWith('user-1','room-1','reserva','actual');
      if(state==='sin respuesta'){
        await vi.advanceTimersByTimeAsync(5000);
        expect(restore).toHaveBeenCalledTimes(2);
      }
      if(state==='recuperada'||state==='sin respuesta'||state==='sin reserva'){
        await vi.advanceTimersByTimeAsync(59_999);
        expect(data.removePlayer).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      }
      await work;
      expect(data.removePlayer).toHaveBeenCalledTimes(['denegada','recuperada','sin respuesta','sin reserva'].includes(state)?1:0);
      expect(oldClient.send).not.toHaveBeenCalled();
      expect(data.clientMap.has('p1')).toBe(false);
      expect(cancelPendingPlayerReconnection(room,'p1')).toBe(false);
    },
  );
});

describe('Autorización tardía tras sustituir el transporte',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.stubEnv('REDIS_URL','redis://127.0.0.1:6379');
  });
  afterEach(()=>vi.unstubAllEnvs());

  function sharedTransport() {
    const {room,oldClient,data,newClient:current,resolve}=setup();
    const first=Promise.withResolvers<Client>();
    const intermediate={
      sessionId:'p1', ref:{close:vi.fn()}, send:vi.fn(),
      leave(code:number,reason:string){ this.ref.close(code,reason); },
    };
    const active={close:vi.fn()};
    Object.assign(current,{ref:active});
    data.allowReconnection.mockReturnValueOnce(Object.assign(first.promise,{reject:vi.fn()}));
    const start=()=>{
      const work=handleConnectionLeave(room,oldClient,1006);
      first.resolve(intermediate as unknown as Client);
      return work;
    };
    const replace=async()=>{
      const next=handleConnectionLeave(room,intermediate as unknown as Client,1006);
      // Room.allowReconnection redirige previousClient.ref al nuevo socket.
      intermediate.ref=active;
      resolve(current);
      await next;
      expect(data.clientMap.get('p1')).toBe(current);
      expect(current.send).toHaveBeenCalledWith('private-cards',['1O','2O']);
    };
    return {room,data,current,intermediate,active,start,replace};
  }

  it.each(['Redis','silenciar','reactivar'])('la consulta anterior no cierra ni notifica al nuevo transporte al terminar %s',async stage=>{
    const {data,intermediate,active,start,replace,current}=sharedTransport();
    const entered=Promise.withResolvers<void>();
    const release=Promise.withResolvers<void>();
    data.mutedPlayerIds.add('user-1');
    const pause=async()=>{entered.resolve();await release.promise;};
    vi.mocked(redis.get).mockImplementationOnce(async()=>{
      if(stage==='Redis') await pause();
      return stage==='silenciar'?'1':null;
    }).mockResolvedValue('1');
    const mute=vi.mocked(LiveKitModerationService.muteParticipant).mockResolvedValue(true);
    const unmute=vi.mocked(LiveKitModerationService.unmuteParticipant).mockResolvedValue(true);
    if(stage==='silenciar') mute.mockImplementationOnce(async()=>{await pause();return true;});
    if(stage==='reactivar') unmute.mockImplementationOnce(async()=>{await pause();return true;});
    const previous=start();
    await entered.promise;
    await replace();
    release.resolve();
    await previous;
    expect(active.close).not.toHaveBeenCalled();
    expect(intermediate.send).not.toHaveBeenCalled();
    expect(data.clientMap.get('p1')).toBe(current);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(data.mutedPlayerIds.has('user-1')).toBe(stage!=='reactivar');
    expect(unmute).toHaveBeenCalledTimes(stage==='reactivar'?1:0);
  });

  it('la limpieza antigua no borra una tercera reserva abierta en un mapa nuevo',async()=>{
    const {room,data,start,replace,current}=sharedTransport();
    const entered=Promise.withResolvers<void>();
    const release=Promise.withResolvers<void>();
    const canRestore=vi.fn().mockImplementationOnce(async()=>{entered.resolve();await release.promise;return false;}).mockResolvedValue(true);
    Object.assign(room,{sessions:{isClosing:()=>false,canRestore,isOpen:()=>true,wasRefused:()=>false,isUnavailable:()=>false}});
    const previous=start();
    await entered.promise;
    await replace();
    const third=Promise.withResolvers<Client>();
    const reject=vi.fn(()=>third.reject(Error('cancelada por moderación')));
    data.allowReconnection.mockReturnValueOnce(Object.assign(third.promise,{reject}));
    const latest=handleConnectionLeave(room,current,1006);
    release.resolve();
    await previous;
    expect(cancelPendingPlayerReconnection(room,'p1')).toBe(true);
    await latest;
    expect(reject).toHaveBeenCalledOnce();
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(cancelPendingPlayerReconnection(room,'p1')).toBe(false);
  });
});


it('si Colyseus entrega un solo transporte para dos esperas, solo la última lo activa',async()=>{
  const {room,data,oldClient,newClient,resolve}=setup();
  const first=handleConnectionLeave(room,oldClient,1006);
  const latest=handleConnectionLeave(room,oldClient,1006);
  resolve(newClient);
  await Promise.all([first,latest]);
  expect(newClient.leave).not.toHaveBeenCalled();
  expect(data.clientMap.get('p1')).toBe(newClient);
  expect(vi.mocked(newClient.send).mock.calls.filter(([type])=>type==='private-cards')).toEqual([
    ['private-cards',['1O','2O']],
  ]);
  expect(data.removePlayer).not.toHaveBeenCalled();
});

describe('Reserva de Beta con sesión de dispositivo',()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it.each(['dispositivo','saldo','sesión','denegada','vigente'])('comprueba la misma reserva después de consultar %s',async change=>{
    vi.clearAllMocks();
    vi.stubEnv('VITEST',undefined);
    vi.stubEnv('NODE_ENV','development');
    const {room,newClient}=setup();
    const prior=Object.assign(new Player(),{id:'p1',nickname:'Ana',deviceId:'movil',supabaseUserId:'user-1',
      connected:false,cards:'1-O,2-O',chips:6_000_000});
    room.state.players.set('p1',prior);
    Object.assign(room,{sessions:{isClosing:()=>false}});
    const client=Object.assign(newClient,{sessionId:'nuevo'});
    trackBetaSeat(room,'user-1','original');
    vi.mocked(SupabaseService.recoverBetaSeat).mockResolvedValueOnce(change!=='denegada');
    vi.mocked(SupabaseService.getWalletSnapshot).mockImplementation(async()=>{
      if(change==='saldo') trackBetaSeat(room,'user-1','sustituta');
      return {balanceCents:6_000_000,cursor:4};
    });
    vi.mocked(SupabaseService.getPlayerDevices).mockImplementation(async()=>{
      if(change==='sesión') trackBetaSeat(room,'user-1','sustituta');
      return new Map([['user-1',change==='dispositivo'?'otro':'movil']]);
    });
    const joining=handleConnectionJoin(room,client,{userId:'user-1',deviceId:'movil'});
    if(change==='vigente'){
      await joining;
      expect(client.send).toHaveBeenCalledWith('private-cards',['1-O','2-O']);
      expect(room.state.players.has('p1')).toBe(false);
    } else {
      const failure=await joining.then(()=>undefined,(cause:unknown)=>cause);
      expect(client.send).not.toHaveBeenCalled();
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain(change==='dispositivo'?'Sesión de jugador':'reserva de Beta 1');
      expect(room.state.players.get('p1')).toBe(prior);
      expect(getWalletCursor(room,'user-1')).toBeUndefined();
    }
    expect(SupabaseService.recoverBetaSeat).toHaveBeenCalledExactlyOnceWith('user-1','room-1','original','movil');
    expect(SupabaseService.renewTableSeats).not.toHaveBeenCalled();
    expect(SupabaseService.reserveBetaSeat).not.toHaveBeenCalled();
  });
});

describe('Sesión de Beta al volver con el token de reconexión',()=>{
  afterEach(()=>vi.useRealTimers());
  it.each(['denegada','cerrada','abierta'])('la sesión %s conserva la identidad y el plazo original',async state=>{
    vi.useFakeTimers();
    const {room,data,player,oldClient,newClient,resolve}=setup();
    const canRestore=vi.fn().mockResolvedValue(state!=='denegada');
    const isOpen=vi.fn(()=>state==='abierta');
    Object.assign(room,{sessions:{isClosing:()=>false,canRestore,isOpen,wasRefused:()=>false,isUnavailable:()=>false}});
    const leaving=handleConnectionLeave(room,oldClient,1006);
    await vi.advanceTimersByTimeAsync(50_000);
    resolve(newClient);
    await vi.advanceTimersByTimeAsync(9999);
    expect(canRestore).toHaveBeenCalledExactlyOnceWith(newClient);
    expect(isOpen).toHaveBeenCalledTimes(state==='denegada'?0:1);
    expect(data.removePlayer).not.toHaveBeenCalled();
    expect(player.connected).toBe(state==='abierta');
    await vi.advanceTimersByTimeAsync(1);
    await leaving;
    if(state==='abierta'){
      expect(data.clientMap.get('p1')).toBe(newClient);
      expect(newClient.send).toHaveBeenCalledWith('private-cards',['1O','2O']);
      expect(data.removePlayer).not.toHaveBeenCalled();
    } else {
      expect(data.clientMap.has('p1')).toBe(false);
      expect(newClient.send).not.toHaveBeenCalled();
      expect(data.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
    }
  });
});
