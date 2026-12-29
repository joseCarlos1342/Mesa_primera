import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRpc, getUser, single, devices } = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.SUPABASE_URL = "http://localhost:54321";
  return { mockRpc: vi.fn(), getUser: vi.fn(), single: vi.fn(), devices: vi.fn() };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    rpc: mockRpc, auth: { getUser },
    from: () => ({ select: () => ({ eq: () => ({ single, in: () => ({ abortSignal: devices }) }) }) }),
  })),
}));

vi.mock("../ReplayFileService", () => ({
  ReplayFileService: {},
}));

vi.mock("../redis", () => ({ redis: {} }));

import { SupabaseService } from "../SupabaseService";
import { CrashRecoveryService, type CrashRecoveryDependencies } from '../CrashRecoveryService';
import { getRecoveryHealth, resetRecoveryHealth } from '../RecoveryObservability';
import { createHash } from 'node:crypto';
import { stableJson } from '../RecoveryPolicy';
import type { RecoverySnapshotV1 } from '../../rooms/MesaRoom';
import {boot} from '@colyseus/testing';
import { getAvailableTestPort } from '../../rooms/__tests__/mesa-room-test-helpers';
import type { Client } from 'colyseus';
import config from '@colyseus/tools';
import { createRecoveredDiscardRoom } from '../../rooms/RecoveredDiscardRoom';
import { readDiscardReceipt, readSuccessorReceipt } from '../RecoverySuccessor';

describe('identidad del asiento de jugador', () => {
  it('vincula la sesión de Auth al perfil vigente sin fiarse del dispositivo del navegador', async () => {
    const sub = '10000000-0000-4000-8000-000000000001';
    const session_id = '20000000-0000-4000-8000-000000000001';
    const fingerprint = '3d6ed8e3-ff7b-6033-ac48-c21b12e4e0f5';
    const jwt = (claims: object) => 'a.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.b';
    const token = jwt({ sub, session_id });
    getUser.mockResolvedValue({ data: { user: { id: sub } }, error: null });
    devices.mockResolvedValue({ data: [{ id: sub, last_device_id: fingerprint }], error: null });
    expect(await SupabaseService.getVerifiedPlayerDevice(token, sub)).toBe(fingerprint);
    for (const invalid of [jwt({ sub }), jwt({ sub: 'otro', session_id }), 'token', jwt({ sub, session_id: sub })]) {
      expect(await SupabaseService.getVerifiedPlayerDevice(invalid, sub)).toBeNull();
    }
    expect(await SupabaseService.getVerifiedPlayerDevice(token, 'otro')).toBeNull();
    devices.mockResolvedValueOnce({ data: [], error: null });
    expect(await SupabaseService.getVerifiedPlayerDevice(token, sub)).toBeNull();
    devices.mockRejectedValueOnce(new Error('offline'));
    expect(await SupabaseService.getVerifiedPlayerDevice(token, sub)).toBeNull();
    getUser.mockResolvedValueOnce({ data: {}, error: {} });
    expect(await SupabaseService.getVerifiedPlayerDevice(token, sub)).toBeNull();
  });

  it('exige rol player confirmado y el mismo usuario autenticado, también en recovery', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    for (const role of ['admin', null, 'player']) {
      single.mockResolvedValue({ data: { role }, error: null });
      expect(await SupabaseService.validateRecoveryIdentity('token', 'u1')).toBe(role === 'player');
    }
    expect(await SupabaseService.validateRecoveryIdentity('token', 'u2')).toBe(false);
    single.mockResolvedValue({ data: null, error: { message: 'offline' } });
    expect(await SupabaseService.validateRecoveryIdentity('token', 'u1')).toBe(false);
  });
});

describe('recibo privado del sucesor en el adaptador PostgreSQL', () => {
  const input = {
    gameId: '00000000-0000-0000-0000-000000000019', sourceFence: 2, checkpointVersion: 10,
    ownerId: 'a66cbb59-c03c-4db5-83f4-6517e9018e8f', roomId: 'new-a',
  };
  const users = ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'];
  const prepare = () => SupabaseService.claimRecoverySuccessor(input);
  const snapshot = (): RecoverySnapshotV1 => ({
    version: 1, currentGameId: input.gameId, seatOrder: ['s1', 's2'], rosterUserIds: [...users], deck: ['03-C'],
    gameState: {
      phase: 'PIQUE', turnPlayerId: 's2', dealerId: 's1', activeManoId: 's1', pot: 0, piquePot: 0,
      minPlayers: 2, maxPlayers: 7, countdown: -1, lastSeed: '', lastAction: '', showdownTimer: 0,
      currentMaxBet: 0, highestBetPlayerId: '', isFirstGame: false, bottomCard: '', minPique: 0,
      proposedPique: 0, proposedPiqueBy: '', piqueVotesFor: 0, piqueVotesAgainst: 0, piqueVotersTotal: 0,
    },
    players: ['s1', 's2'].map((id, i) => ({
      sessionId: id, publicState: {
        id, nickname: '', avatarUrl: '', isFolded: false, hasActed: false, isReady: true, isWaiting: false,
        isAllIn: false, passedWithJuego: false, chips: 100, handBetCents: 0, roundBet: 0, turnOrder: i + 1, cardCount: 1, revealedCards: '',
      },
      serverState: { cards: i ? '01-O' : '02-C', deviceId: '', pendingDiscardCards: [], supabaseUserId: users[i],
        totalMainBet: 0, declaredJuego: false, declinedGuerraJuegoBet: false },
    })),
    runtime: {
      apuesta4OriginalManoId: '', pasoPendienteIds: [], currentTimeline: [], rngCounter: 0, juegoCallers: [],
      pendingPiqueWinnerId: '', pendingPiqueWinnerIds: [], pendingPiqueContestantIds: [], pendingPiqueContinuation: 'DESCARTE',
      pendingPiqueReopenCallers: [], pendingLlevoJuegoPlayerId: '', piqueVoters: [], piqueProposerId: '',
      piquePassPlayerIds: [], piquePreBetPasserIds: [], piqueReopenActive: false, piqueReopenPendingIds: [],
      dealerRotatedThisGame: false, piqueRestartCount: 0, piqueFoldCount: [], forcedShowdownRevealWinnerId: '',
      pendingPasoJuegoPlayerId: '', pendingPasoJuegoPhase: '', phaseBeforePiqueReveal: '', pendingPiqueSettlement: null,
    },
  });
  const receipt = (state = snapshot()) => ({
    claimed: true, game_id: input.gameId, owner_id: input.ownerId, room_id: input.roomId, fence: 5,
    checkpoint_version: 10, state_hash: createHash('sha256').update(stableJson(state)).digest('hex'), private_state: state,
  });
  beforeEach(() => { mockRpc.mockReset(); });

  const operationId = '00000000-0000-0000-0000-000000000031';
  it('envía el primer descarte con el propietario del proceso y distingue denegación de acuse incierto', async () => {
    const service = new CrashRecoveryService();
    const cmd = {...input, baseVersion:10, actorId:users[0], cards:['02-C'], operationId, connected:users};
    mockRpc.mockResolvedValueOnce({data:{accepted:true,operation_id:operationId},error:null});
    expect(await service.applyRecoveredDiscard(cmd)).toBe(true);
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('apply_recovered_discard', {
      p_game_id:input.gameId,p_room_id:input.roomId,p_owner_id:expect.not.stringMatching(input.ownerId),
      p_base_version:10,p_source_fence:2,p_actor_id:users[0],p_cards:cmd.cards,p_operation_id:operationId,p_connected:users,
    });
    mockRpc.mockResolvedValueOnce({data:{accepted:false},error:null});
    expect(await service.applyRecoveredDiscard(cmd)).toBe(false);
    for (const reply of [{data:{accepted:true,operation_id:users[0]},error:null},{data:null,error:{message:'02-C'}}]) {
      mockRpc.mockResolvedValueOnce(reply);
      await expect(service.applyRecoveredDiscard(cmd)).rejects.toThrow(/^No se confirmó el descarte$/);
    }
    service.stop();
    await expect(service.applyRecoveredDiscard(cmd)).rejects.toThrow();
    expect(mockRpc).toHaveBeenCalledTimes(4);
  });

  it('lee la versión posterior solo con recibo, Mano que ya actuó y turno siguiente elegible', async () => {
    const row = {...discardReceipt(), checkpoint_version:12, discard_operation_id:users[0]};
    const state = row.private_state;
    state.gameState.turnPlayerId = 's2';
    const mano = state.players[0];
    mano.publicState.hasActed = true;
    mano.serverState.pendingDiscardCards = ['07-C','05-C','03-B'];
    state.deck.push(...mano.serverState.pendingDiscardCards);
    const load = () => {
      mockRpc.mockResolvedValueOnce({data:row,error:null});
      return SupabaseService.loadSuccessorDiscard(input);
    };
    expect(await load()).toMatchObject({discardOperationId:users[0],operationId,checkpointVersion:12,privateState:state});
    state.players[1].publicState.isFolded = true;
    await expect(load()).rejects.toThrow('Recibo de descarte inválido');
    state.players[1].publicState.isFolded = false;
    mano.publicState.hasActed = false;
    await expect(load()).rejects.toThrow('Recibo de descarte inválido');
  });
  it('el paso con testigo requiere todos los transportes del roster y el cliente del actor', async () => {
    const row=receipt(), state=row.private_state, service=new CrashRecoveryService();
    const capture={...input,fence:5,stateHash:row.state_hash,privateState:state};
    const clients=users.map((_,i)=>({sessionId:`vivo-${i}`}));
    const seats=users.map((supabaseUserId,i)=>({id:clients[i].sessionId,supabaseUserId,connected:true}));
    const room={roomId:input.roomId,currentGameId:input.gameId,clients,
      state:{players:new Map(seats.map(p=>[p.id,p]))}, clientMap:new Map(clients.map(c=>[c.sessionId,c]))};
    const check=(client=clients[1])=>service.acceptConnectedSuccessorCheck(capture,room,client,operationId);
    seats[0].connected=false;
    expect(await check()).toBe(false);
    seats[0].connected=true;
    expect(await check({...clients[1]})).toBe(false);
    expect(mockRpc).not.toHaveBeenCalled();
    mockRpc.mockResolvedValueOnce({data:{accepted:true,operation_id:operationId,checkpoint_version:10},error:null});
    expect(await check()).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('accept_witnessed_successor_check',expect.objectContaining({
      p_actor_id:users[1],p_connected:users,p_canonical_state:stableJson(state),
    }));
    service.stop();
  });
  function discardReceipt(ownerId = input.ownerId) {
    const state = snapshot();
    const baseHash = receipt(state).state_hash;
    state.gameState.phase = 'DESCARTE';
    state.gameState.turnPlayerId = state.gameState.activeManoId;
    return { loaded: true, owner_id: ownerId, room_id: input.roomId, game_id: input.gameId,
      fence: 5, checkpoint_version: 11, base_state_hash: baseHash, operation_id: operationId, private_state: state };
  }

  it.each([null, 'respuesta', []])('rechaza un recibo sin estructura %j', data => {
    expect(() => readDiscardReceipt(input, data)).toThrow('Recibo de descarte inválido');
    expect(() => readSuccessorReceipt(input, data)).toThrow('Recibo de sucesor inválido');
  });

  it('rechaza partidas sin estado y descartes duplicados o que siguen en la mano', () => {
    const row = {...discardReceipt(), checkpoint_version: 12, discard_operation_id: operationId};
    const state = row.private_state;
    state.gameState.turnPlayerId = 's2';
    const mano = state.players[0];
    mano.publicState.hasActed = true;
    mano.publicState.cardCount = 2;
    mano.serverState.cards = '01-C,02-C';
    mano.serverState.pendingDiscardCards = ['03-C','04-C'];
    state.deck = ['03-C','04-C'];
    expect(readDiscardReceipt(input, row)?.checkpointVersion).toBe(12);
    expect(() => readDiscardReceipt(input, {...row, private_state:{...state, gameState:null}}))
      .toThrow('Recibo de descarte inválido');
    for (const pending of [['03-C'], ['03-C','03-C'], ['03-C','01-C'], ['03-C',' ']]) {
      mano.serverState.pendingDiscardCards = pending;
      state.deck = [...pending];
      expect(() => readDiscardReceipt(input, row)).toThrow('Recibo de descarte inválido');
    }
  });

  it.each(['ausente','retirada','en espera'])('exige una Mano activa en los pasos siguientes (%s)', reason => {
    const row = {...discardReceipt(), checkpoint_version: 13, discard_operation_id: operationId, step_operation_id: operationId};
    const state = row.private_state;
    state.gameState.phase = 'COMPLETAR_DESCARTE';
    state.gameState.turnPlayerId = 's2';
    for (const [i, seat] of state.players.entries()) {
      seat.serverState.cards = i ? '01-O,02-O,03-O,04-O' : '01-C,02-C,03-C,04-C';
      Object.assign(seat.publicState, {hasActed:true, cardCount:4});
    }
    state.deck = ['05-C'];
    expect(readDiscardReceipt(input,row)?.stepOperationId).toBe(operationId);
    if (reason === 'ausente') state.gameState.activeManoId = 'sin-asiento';
    if (reason === 'retirada') state.players[0].publicState.isFolded = true;
    if (reason === 'en espera') state.players[0].publicState.isWaiting = true;
    expect(() => readDiscardReceipt(input, row)).toThrow('Recibo de descarte inválido');
  });

  function recoveredRoom() {
    const state = discardReceipt().private_state;
    const capture = { ...input, checkpointVersion: 11, privateState: state, fence: 5,
      operationId, baseStateHash: receipt(state).state_hash };
    const service = {
      loadSuccessorDiscard: vi.fn<CrashRecoveryService['loadSuccessorDiscard']>().mockResolvedValue(capture),
      applyRecoveredDiscard: vi.fn<CrashRecoveryService['applyRecoveredDiscard']>().mockResolvedValue(false),
      applyNextRecoveredDiscard: vi.fn<CrashRecoveryService['applyNextRecoveredDiscard']>().mockResolvedValue(false),
      dealRecoveredReplacements: vi.fn<CrashRecoveryService['dealRecoveredReplacements']>().mockResolvedValue(false),
    };
    const DiscardRoom = createRecoveredDiscardRoom(service, input);
    const room = new DiscardRoom();
    room.roomId = input.roomId;
    const hide = vi.spyOn(room, 'setPrivate').mockResolvedValue(undefined);
    const timer = vi.spyOn(room.clock, 'setTimeout');
    const disconnect = vi.spyOn(room, 'disconnect').mockResolvedValue(undefined);
    type Handler = (client: Client, message?: unknown) => unknown;
    const handlers = new Map<string, Handler>();
    vi.spyOn(room, 'onMessage').mockImplementation((name, handler) => {
      if (typeof handler !== 'function') throw Error('Falta el manejador');
      handlers.set(String(name), handler as Handler);
      return () => handlers.delete(String(name));
    });
    function connect(userId = users[0]) {
      const send = vi.fn();
      const client = { auth: userId, ref: {readyState: WebSocket.OPEN}, send } as unknown as Client;
      room.clients.push(client);
      return {client, send, join: () => room.onJoin(client, {}, userId),
        discard: (msg: unknown) => handlers.get('discard')!(client, msg),
        sync: () => handlers.get('request-resync')!(client) };
    }
    return {room, service, capture, hide, timer, disconnect, connect};
  }

  it.each(['sin captura', 'sin Mano'])('no habilita descartes %s', async reason => {
    const {room, service, capture, hide, timer} = recoveredRoom();
    if (reason === 'sin captura') service.loadSuccessorDiscard.mockResolvedValue(null);
    else capture.privateState.gameState.activeManoId = 'desconocida';
    const failure = await room.onCreate().catch((cause: unknown) => cause);
    expect(failure).toEqual(new Error('Descarte no disponible'));
    expect(hide).toHaveBeenCalledExactlyOnceWith(true);
    expect(timer).not.toHaveBeenCalled();
  });

  it('mantiene la sala privada durante una ventana de 60 segundos sin renovarla por reingresos', async () => {
    const {room, connect, timer, disconnect, service} = recoveredRoom();
    await room.onCreate();
    const first = connect();
    service.loadSuccessorDiscard.mockResolvedValueOnce(null);
    await expect(first.join()).rejects.toThrow('Descarte no disponible');
    expect(first.send).toHaveBeenCalledExactlyOnceWith('recovery-unavailable', {});
    room.onLeave(first.client);
    const current = connect();
    await current.join();
    await expect(connect().join()).rejects.toThrow('Asiento ocupado');
    room.onLeave(first.client);
    await first.sync();
    await first.discard({operationId, cards: []});
    expect(first.send).toHaveBeenCalledTimes(1);
    expect(service.applyRecoveredDiscard).not.toHaveBeenCalled();
    await current.sync();
    expect(current.send).toHaveBeenCalledTimes(2);
    expect(current.send).toHaveBeenLastCalledWith('private-cards', ['02-C']);
    expect(timer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 60_000);
    expect(disconnect).not.toHaveBeenCalled();
    timer.mock.calls[0][0]();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('descarta lecturas anteriores sin reenviar cartas ni pedir otro reparto', async () => {
    const {room, connect, service, capture} = recoveredRoom();
    await room.onCreate();
    const seat = connect();
    await connect(users[1]).join();
    service.loadSuccessorDiscard.mockResolvedValueOnce({...capture, checkpointVersion: 14});
    await seat.join();
    const previous = structuredClone(capture);
    previous.checkpointVersion = 13;
    previous.privateState.gameState.phase = 'COMPLETAR_DESCARTE';
    previous.privateState.players[0].serverState.pendingDiscardCards = ['03-C'];
    service.loadSuccessorDiscard.mockResolvedValueOnce(previous);
    await seat.sync();
    expect(seat.send).toHaveBeenCalledExactlyOnceWith('private-cards', ['02-C']);
    expect(service.dealRecoveredReplacements).not.toHaveBeenCalled();
    service.loadSuccessorDiscard.mockResolvedValueOnce({...previous, checkpointVersion: 15});
    await seat.sync();
    expect(service.dealRecoveredReplacements).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connected: [users[1], users[0]], roomId: input.roomId, baseVersion: 10,
    }));
    expect(service.loadSuccessorDiscard).toHaveBeenCalledTimes(5);
  });

  it('un transporte nuevo tampoco puede retroceder la versión de la mano', async () => {
    const {room, connect, service, capture} = recoveredRoom();
    await room.onCreate();
    const old = connect();
    service.loadSuccessorDiscard.mockResolvedValueOnce({...capture,checkpointVersion:14});
    await old.join();
    room.onLeave(old.client);
    const next = connect();
    service.loadSuccessorDiscard.mockResolvedValueOnce({...capture,checkpointVersion:13});
    await expect(next.join()).rejects.toThrow('Descarte no disponible');
    expect(next.send).not.toHaveBeenCalled();
    expect(service.dealRecoveredReplacements).not.toHaveBeenCalled();
  });

  it('el reparto espera al último transporte antes de solicitar una única operación',async () => {
    const {room, connect, service, capture} = recoveredRoom();
    capture.privateState.gameState.phase='COMPLETAR_DESCARTE';
    capture.privateState.players[0].serverState.pendingDiscardCards=['03-C'];
    const result=Promise.withResolvers<boolean>();
    service.dealRecoveredReplacements.mockReturnValueOnce(result.promise);
    await room.onCreate();
    const first = connect();
    await first.join();
    expect(service.dealRecoveredReplacements).not.toHaveBeenCalled();
    const second = connect(users[1]);
    await second.join();
    await first.sync();
    expect(service.dealRecoveredReplacements).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      connected:users,baseVersion:10,operationId:expect.any(String),
    }));
    result.resolve(false);
    await result.promise;
    expect(service.loadSuccessorDiscard).toHaveBeenCalledTimes(4);
  });

  it('rechaza mensajes inválidos y descartes antes de la primera lectura sin escribir', async () => {
    const {room, connect, service, capture} = recoveredRoom();
    await room.onCreate();
    const seat = connect();
    const read = Promise.withResolvers<typeof capture>();
    service.loadSuccessorDiscard.mockReturnValueOnce(read.promise);
    const joining = seat.join();
    await seat.discard({operationId, cards: []});
    expect(seat.send).toHaveBeenCalledExactlyOnceWith('discard-result', {accepted:false});
    read.resolve(capture);
    await joining;
    for (const message of [null, 'discard', {}, {operationId, cards: ['01-O','01-O']},
        {operationId, cards: ['08-O']}, {operationId, cards: [7]}]) {
      seat.send.mockClear();
      await seat.discard(message);
      expect(seat.send).toHaveBeenCalledExactlyOnceWith('discard-result', {accepted:false});
    }
    expect(service.applyRecoveredDiscard).not.toHaveBeenCalled();
    expect(service.applyNextRecoveredDiscard).not.toHaveBeenCalled();
  });

  it('solo entrega el error de la operación o de la lectura al transporte vigente', async () => {
    const {room, connect, service, capture} = recoveredRoom();
    await room.onCreate();
    const seat = connect();
    await seat.join();
    const command = {operationId, cards:['02-C']};
    service.applyRecoveredDiscard.mockRejectedValueOnce(Error('acuse perdido'));
    await seat.discard(command);
    expect(seat.send).toHaveBeenLastCalledWith('recovery-unavailable', {});
    seat.send.mockClear();
    const read = Promise.withResolvers<typeof capture>();
    const write = Promise.withResolvers<boolean>();
    service.loadSuccessorDiscard.mockReturnValueOnce(read.promise);
    service.applyRecoveredDiscard.mockReturnValueOnce(write.promise);
    const syncing = seat.sync();
    const applying = seat.discard(command);
    room.onLeave(seat.client);
    const next = connect();
    await next.join();
    read.reject(Error('lectura tardía'));
    write.reject(Error('acuse tardío'));
    await Promise.all([syncing, applying]);
    expect(service.applyRecoveredDiscard).toHaveBeenCalledTimes(2);
    expect(seat.send).not.toHaveBeenCalled();
    expect(next.send).toHaveBeenCalledExactlyOnceWith('private-cards', ['02-C']);
  });

  it('tres transportes: descarta solo la Mano y vuelve por identidad tras perder el acuse', async () => {
    const ids = [...users, '00000000-0000-0000-0000-000000000003'];
    const origin = discardReceipt();
    const state = origin.private_state;
    const third = structuredClone(state.players[1]);
    third.sessionId = third.publicState.id = 's3';
    third.serverState.supabaseUserId = ids[2];
    third.serverState.cards = '';
    Object.assign(third.publicState,{cardCount:0,isFolded:true,isWaiting:true});
    state.players.push(third); state.rosterUserIds.push(ids[2]); state.seatOrder.push('s3');
    state.players[0].serverState.cards = '02-C,04-C,05-E,06-O'; state.players[0].publicState.cardCount = 4;
    const auth = vi.spyOn(SupabaseService,'getSocketIdentity').mockImplementation(async token =>
      ids.includes(String(token)) ? {userId:String(token),role:'player'} : null);
    const access = vi.spyOn(SupabaseService,'checkTableAccess').mockResolvedValue({blocked:false});
    const service = new CrashRecoveryService();
    let committed = false, writes = 0, live = true;
    const lost = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>(), deliver = Promise.withResolvers<void>();
    let delayRead = false;
    mockRpc.mockImplementation(async (name, args) => {
      if (name === 'load_successor_discard') {
        const data = live ? {...origin,owner_id:args.p_owner_id,room_id:args.p_room_id,
          ...(committed ? {discard_operation_id:operationId,checkpoint_version:12} : {})} : {loaded:false};
        if (delayRead) { delayRead=false; readStarted.resolve(); await deliver.promise; }
        return {error:null,data};
      }
      // Quien no es la Mano va a la vía de los descartes restantes; aquí la base lo rechaza.
      if (name === 'apply_next_recovered_discard') return {data:{accepted:false},error:null};
      expect(name).toBe('apply_recovered_discard');
      if (!committed && args.p_connected.length !== ids.length) return {data:{accepted:false},error:null};
      if (args.p_actor_id !== ids[0]) return {data:{accepted:false},error:null};
      expect(args.p_cards).toEqual(['02-C']); expect(args.p_operation_id).toBe(operationId);
      if (!committed) {
        committed = true; writes++;
        state.players[0].serverState.cards = '04-C,05-E,06-O'; state.players[0].serverState.pendingDiscardCards = ['02-C'];
        Object.assign(state.players[0].publicState,{cardCount:3,hasActed:true}); state.deck.push('02-C'); state.gameState.turnPlayerId = 's2';
        await lost.promise;
      }
      return {data:{accepted:true,operation_id:operationId},error:null};
    });
    const RoomClass = createRecoveredDiscardRoom(service,input);
    const server = await boot(config({initializeGameServer:s => {s.define('descarte',RoomClass);}}), await getAvailableTestPort());
    try {
      const room = await server.createRoom('descarte');
      const join = (i:number) => server.connectTo(room,{userId:ids[i],accessToken:ids[i]});
      await expect(server.connectTo(room,{userId:ids[1],accessToken:ids[0]})).rejects.toThrow();
      const a = await join(0), b = await join(1);
      const inbox = (client:typeof a) => {
        const messages:{type:string;data:unknown}[]=[];
        client.onMessage('*',(type,data)=>messages.push({type:String(type),data}));
        return messages;
      };
      const first=inbox(a), second=inbox(b);
      const cmd={cards:['02-C'],operationId};
      a.send('discard',{...cmd,connected:ids});
      await vi.waitFor(()=>expect(first).toContainEqual({type:'discard-result',data:{accepted:false}}));
      expect(writes).toBe(0);
      const c=await join(2), thirdInbox=inbox(c);
      b.send('request-resync'); c.send('request-resync');
      await vi.waitFor(()=>expect(second).toContainEqual({type:'private-cards',data:['01-O']}));
      await vi.waitFor(()=>expect(thirdInbox).toContainEqual({type:'private-cards',data:[]}));
      b.send('discard',{...cmd,actorId:ids[0]});
      await vi.waitFor(()=>expect(second).toContainEqual({type:'discard-result',data:{accepted:false}}));
      const closing=room.clients.find((x: Client) =>x.sessionId===c.sessionId)!;
      const socket=vi.spyOn(closing.ref,'readyState','get').mockReturnValue(2);
      first.length=0;
      a.send('discard',cmd);
      await vi.waitFor(()=>expect(first).toContainEqual({type:'discard-result',data:{accepted:false}}));
      expect(committed).toBe(false);
      socket.mockRestore();
      a.send('discard',cmd);
      await vi.waitFor(()=>expect(committed).toBe(true));
      await a.leave(); lost.resolve();
      const again=await join(0), retry=inbox(again);
      expect(again.sessionId).not.toBe(a.sessionId);
      again.send('request-resync');
      await vi.waitFor(()=>expect(retry).toContainEqual({type:'private-cards',data:['04-C','05-E','06-O']}));
      await c.leave();
      again.send('discard',cmd);
      await vi.waitFor(()=>expect(retry).toContainEqual({type:'discard-result',data:{accepted:true,operationId}}));
      expect(writes).toBe(1);
      for (const m of [...second,...thirdInbox]) expect(JSON.stringify(m)).not.toMatch(/04-C|05-E|06-O|02-C/);
      // Esperar también la sincronización automática posterior al acuse.
      await vi.waitFor(()=>expect(retry.filter(m=>m.type==='private-cards').length).toBeGreaterThanOrEqual(2));
      delayRead=true; again.send('request-resync'); await readStarted.promise;
      live=false; retry.length=0; again.send('request-resync');
      await vi.waitFor(()=>expect(retry).toContainEqual({type:'recovery-unavailable',data:{}}));
      deliver.resolve();
      again.send('request-resync');
      await vi.waitFor(()=>expect(retry.filter(m=>m.type==='recovery-unavailable')).toHaveLength(2));
      expect(retry.some(m=>m.type==='private-cards')).toBe(false);
    } finally {
      deliver.resolve(); lost.resolve(); service.stop(); await server.cleanup(); await server.shutdown(); auth.mockRestore(); access.mockRestore();
    }
  });

  it('envía los descartes restantes y el reparto con el propietario del proceso y distingue denegación de acuse incierto', async () => {
    const service = new CrashRecoveryService();
    const next = {...input, baseVersion:10, actorId:users[1], cards:['01-O'], operationId, connected:users};
    const deal = {...input, baseVersion:10, operationId, connected:users};
    const calls = [
      ['apply_next_recovered_discard', () => service.applyNextRecoveredDiscard(next), /^No se confirmó el descarte$/],
      ['deal_recovered_replacements', () => service.dealRecoveredReplacements(deal), /^No se confirmó el reparto$/],
    ] as const;
    for (const [rpc, call, uncertain] of calls) {
      mockRpc.mockReset();
      mockRpc.mockResolvedValueOnce({data:{accepted:true,operation_id:operationId},error:null});
      expect(await call()).toBe(true);
      mockRpc.mockResolvedValueOnce({data:{accepted:false},error:null});
      expect(await call()).toBe(false);
      for (const reply of [{data:{accepted:true,operation_id:users[0]},error:null},{data:{accepted:false,extra:1},error:null},{data:null,error:{message:'01-O'}}]) {
        mockRpc.mockResolvedValueOnce(reply);
        await expect(call()).rejects.toThrow(uncertain);
      }
      mockRpc.mockRejectedValueOnce(new Error('01-O'));
      await expect(call()).rejects.toThrow(uncertain);
      expect(mockRpc).toHaveBeenCalledTimes(6);
      expect(mockRpc.mock.calls.every(([name]) => name === rpc)).toBe(true);
    }
    expect(mockRpc).toHaveBeenCalledWith('deal_recovered_replacements', {
      p_game_id:input.gameId,p_room_id:input.roomId,p_source_fence:2,p_base_version:10,
      p_owner_id:expect.not.stringMatching(input.ownerId),p_operation_id:operationId,p_connected:users,
    });
    service.stop();
    await expect(service.applyNextRecoveredDiscard(next)).rejects.toThrow();
    await expect(service.dealRecoveredReplacements(deal)).rejects.toThrow();
    expect(mockRpc).toHaveBeenCalledTimes(6);
  });

  it('lee los pasos posteriores solo con descartes en orden de asiento y reemplazos completos', async () => {
    const row = {...discardReceipt(), checkpoint_version:13, discard_operation_id:users[0], step_operation_id:users[1]};
    const state = row.private_state;
    Object.assign(state.gameState,{phase:'COMPLETAR_DESCARTE',turnPlayerId:'s2'});
    const [mano, other] = state.players;
    Object.assign(mano.publicState,{hasActed:true,cardCount:3}); Object.assign(other.publicState,{hasActed:true,cardCount:2});
    mano.serverState.cards = '02-C,04-C,05-E'; mano.serverState.pendingDiscardCards = ['06-O'];
    other.serverState.cards = '01-O,03-B'; other.serverState.pendingDiscardCards = ['07-C','05-C'];
    state.deck = ['03-C','06-O','07-C','05-C'];
    const load = (data:unknown = row) => {
      mockRpc.mockResolvedValueOnce({data,error:null});
      return SupabaseService.loadSuccessorDiscard(input);
    };
    expect(await load()).toMatchObject({stepOperationId:users[1],discardOperationId:users[0],checkpointVersion:13,privateState:state});
    const invalid: Array<() => unknown> = [
      () => ({...row, checkpoint_version:12}),
      () => ({...row, step_operation_id:'otro'}),
      () => { const r = structuredClone(row); r.private_state.deck = ['03-C','07-C','06-O','05-C']; return r; },
      () => { const r = structuredClone(row); r.private_state.gameState.turnPlayerId = 's1'; return r; },
      () => { const r = structuredClone(row); r.private_state.players[1].publicState.hasActed = false; return r; },
      () => { const r = structuredClone(row); r.private_state.players[1].publicState.cardCount = 3; return r; },
      () => { const r = structuredClone(row); r.private_state.gameState.phase = 'GUERRA'; return r; },
    ];
    for (const make of invalid) await expect(load(make())).rejects.toThrow(/^Recibo de descarte inválido$/);
    // Reparto completo: sin pendientes y con cuatro cartas cada activo.
    const dealt = structuredClone(row);
    dealt.private_state.players[0].serverState = {...mano.serverState, cards:'02-C,04-C,05-E,03-C', pendingDiscardCards:[]};
    dealt.private_state.players[1].serverState = {...other.serverState, cards:'01-O,03-B,06-O,07-C', pendingDiscardCards:[]};
    dealt.private_state.players.forEach(p => { p.publicState.cardCount = 4; });
    dealt.private_state.deck = ['05-C'];
    expect(await load(dealt)).toMatchObject({stepOperationId:users[1],privateState:dealt.private_state});
    dealt.private_state.players[1].publicState.cardCount = 3;
    await expect(load(dealt)).rejects.toThrow(/^Recibo de descarte inválido$/);
  });

  it('tres transportes: descartes restantes en orden de asiento y reparto sin admins, ledger ni filtraciones', async () => {
    const ids = [...users, '00000000-0000-0000-0000-000000000003'];
    const firstOp = '00000000-0000-0000-0000-000000000041';
    const origin = discardReceipt();
    let state = origin.private_state;
    const third = structuredClone(state.players[1]);
    third.sessionId = third.publicState.id = 's3'; third.serverState.supabaseUserId = ids[2];
    state.players.push(third); state.rosterUserIds.push(ids[2]); state.seatOrder.push('s3');
    const hands = ['04-C,05-E,06-O','01-O,03-B,07-E,02-E','03-O,05-B,06-E,01-C'];
    state.players.forEach((p,i) => { p.serverState.cards = hands[i]; p.publicState.cardCount = hands[i].split(',').length; });
    Object.assign(state.players[0].publicState,{hasActed:true}); state.players[0].serverState.pendingDiscardCards = ['02-C'];
    state.deck = ['03-C','07-B','04-O','01-B','02-C'];
    state.gameState.turnPlayerId = 's2';
    let version = 12, stepOp: string | undefined, writes = 0, dealCalls: string[] = [];
    const steps = new Map<string,string>();
    const dealHeld = Promise.withResolvers<void>(), dealCommitted = Promise.withResolvers<void>();
    const full = (connected:string[]) => [...connected].sort().join() === [...ids].sort().join();
    mockRpc.mockImplementation(async (name, args) => {
      if (name === 'load_successor_discard') return {error:null,data:{...origin,owner_id:args.p_owner_id,room_id:args.p_room_id,
        checkpoint_version:version,discard_operation_id:firstOp,private_state:structuredClone(state),...(stepOp ? {step_operation_id:stepOp} : {})}};
      expect(args).toMatchObject({p_game_id:input.gameId,p_source_fence:2,p_base_version:10});
      const key = name === 'deal_recovered_replacements' ? 'deal' : `${args.p_actor_id}:${args.p_cards}`;
      if (name === 'apply_recovered_discard') return {error:null,data:args.p_operation_id === firstOp && key === `${ids[0]}:02-C` ? {accepted:true,operation_id:firstOp} : {accepted:false}};
      if (steps.has(args.p_operation_id)) return {error:null,data:steps.get(args.p_operation_id) === key ? {accepted:true,operation_id:args.p_operation_id} : {accepted:false}};
      if (!full(args.p_connected)) return {error:null,data:{accepted:false}};
      const next = structuredClone(state);
      const seat = (id:string) => next.players.find(p => p.sessionId === id)!;
      if (name === 'apply_next_recovered_discard') {
        const actor = seat(next.gameState.turnPlayerId);
        if (actor.serverState.supabaseUserId !== args.p_actor_id) return {error:null,data:{accepted:false}};
        actor.serverState.cards = actor.serverState.cards.split(',').filter(c => !args.p_cards.includes(c)).join(',');
        actor.serverState.pendingDiscardCards = [...args.p_cards];
        Object.assign(actor.publicState,{hasActed:true,cardCount:actor.serverState.cards.split(',').filter(Boolean).length});
        next.deck.push(...args.p_cards);
        const after = next.seatOrder.find(id => !seat(id).publicState.hasActed);
        if (after) next.gameState.turnPlayerId = after; else next.gameState.phase = 'COMPLETAR_DESCARTE';
      } else {
        expect(name).toBe('deal_recovered_replacements');
        dealCalls.push(args.p_operation_id);
        if (dealCalls.length === 1) throw new Error('03-C');
        if (next.gameState.phase !== 'COMPLETAR_DESCARTE') return {error:null,data:{accepted:false}};
        for (const id of next.seatOrder) {
          const p = seat(id);
          for (const _ of p.serverState.pendingDiscardCards) p.serverState.cards += `,${next.deck.shift()}`;
          p.serverState.pendingDiscardCards = []; p.publicState.cardCount = 4;
        }
      }
      state = next; version++; stepOp = args.p_operation_id; steps.set(args.p_operation_id,key); writes++;
      if (name === 'deal_recovered_replacements') { dealCommitted.resolve(); await dealHeld.promise; }
      return {error:null,data:{accepted:true,operation_id:args.p_operation_id}};
    });
    const auth = vi.spyOn(SupabaseService,'getSocketIdentity').mockImplementation(async token =>
      token === 'admin' ? {userId:ids[0],role:'admin'} : ids.includes(String(token)) ? {userId:String(token),role:'player'} : null);
    const access = vi.spyOn(SupabaseService,'checkTableAccess').mockResolvedValue({blocked:false});
    const service = new CrashRecoveryService();
    const server = await boot(config({initializeGameServer:s => {s.define('reemplazos',createRecoveredDiscardRoom(service,input));}}), await getAvailableTestPort());
    try {
      const room = await server.createRoom('reemplazos');
      await expect(server.connectTo(room,{userId:ids[0],accessToken:'admin'})).rejects.toThrow();
      const join = (i:number) => server.connectTo(room,{userId:ids[i],accessToken:ids[i]});
      const inbox = (client:Awaited<ReturnType<typeof join>>) => {
        const messages:{type:string;data:unknown}[] = [];
        client.onMessage('*',(type,data) => messages.push({type:String(type),data}));
        return messages;
      };
      const [a,b,c] = [await join(0), await join(1), await join(2)];
      const [ia,ib,ic] = [inbox(a),inbox(b),inbox(c)];
      for (const client of [a,b,c]) client.send('request-resync');
      await vi.waitFor(() => expect(ic).toContainEqual({type:'private-cards',data:hands[2].split(',')}));
      // Fuera de turno lo rechaza la base; la Mano reconoce su recibo por la vía del primer descarte.
      c.send('discard',{operationId:'00000000-0000-0000-0000-000000000051',cards:['05-B']});
      await vi.waitFor(() => expect(ic).toContainEqual({type:'discard-result',data:{accepted:false}}));
      a.send('discard',{operationId:firstOp,cards:['02-C']});
      await vi.waitFor(() => expect(ia).toContainEqual({type:'discard-result',data:{accepted:true,operationId:firstOp}}));
      const op2 = '00000000-0000-0000-0000-000000000052', op3 = '00000000-0000-0000-0000-000000000053';
      b.send('discard',{operationId:op2,cards:['03-B']});
      await vi.waitFor(() => expect(ib).toContainEqual({type:'private-cards',data:['01-O','07-E','02-E']}));
      expect(mockRpc).toHaveBeenCalledWith('apply_next_recovered_discard',expect.objectContaining({p_actor_id:ids[1],p_operation_id:op2,p_connected:ids}));
      // Sin el transporte abierto de B no se escribe el último descarte.
      const closing = room.clients.find((x: Client) => x.sessionId === b.sessionId)!;
      const socket = vi.spyOn(closing.ref,'readyState','get').mockReturnValue(2);
      c.send('discard',{operationId:op3,cards:['05-B','06-E']});
      await vi.waitFor(() => expect(ic.filter(m => m.type === 'discard-result')).toHaveLength(2));
      expect(writes).toBe(1);
      socket.mockRestore();
      c.send('discard',{operationId:op3,cards:['05-B','06-E']});
      await vi.waitFor(() => expect(ic).toContainEqual({type:'discard-result',data:{accepted:true,operationId:op3}}));
      // El primer intento de reparto no tiene acuse; el siguiente sync repite el mismo UUID.
      await vi.waitFor(() => expect(dealCalls).toHaveLength(1));
      expect(writes).toBe(2);
      b.send('request-resync');
      await dealCommitted.promise;
      expect(dealCalls).toEqual([dealCalls[0],dealCalls[0]]);
      expect(mockRpc).toHaveBeenLastCalledWith('deal_recovered_replacements',expect.objectContaining({p_connected:expect.arrayContaining(ids)}));
      // A ya tiene sus reemplazos confirmados; su salida no interrumpe la entrega a B y C.
      await a.leave();
      dealHeld.resolve();
      const finals = ['04-C,05-E,06-O,03-C','01-O,07-E,02-E,07-B','03-O,01-C,04-O,01-B'].map(h => h.split(','));
      await vi.waitFor(() => expect(ib).toContainEqual({type:'private-cards',data:finals[1]}));
      await vi.waitFor(() => expect(ic).toContainEqual({type:'private-cards',data:finals[2]}));
      const again = await join(0), ia2 = inbox(again);
      again.send('request-resync');
      await vi.waitFor(() => expect(ia2).toContainEqual({type:'private-cards',data:finals[0]}));
      expect(writes).toBe(3); expect(dealCalls).toHaveLength(2);
      expect(mockRpc.mock.calls.some(([rpc]) => /ledger|bet|award|refund|wallet/i.test(String(rpc)))).toBe(false);
      const leak = (messages:typeof ia, own:number) => finals.flatMap((h,i) => i === own ? [] : h.filter(card => !finals[own].includes(card)))
        .filter(card => messages.some(m => JSON.stringify(m).includes(card)));
      expect([leak([...ia,...ia2],0),leak(ib,1),leak(ic,2)]).toEqual([[],[],[]]);
    } finally {
      dealHeld.resolve(); service.stop(); await server.cleanup(); await server.shutdown(); auth.mockRestore(); access.mockRestore();
    }
  });

  it('carga el descarte con la identidad del proceso y la versión origen', async () => {
    const service = new CrashRecoveryService();
    mockRpc.mockImplementationOnce(async (_rpc, args) => ({ data: discardReceipt(args.p_owner_id), error: null }));
    const result = await service.loadSuccessorDiscard(input);
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('load_successor_discard', {
      p_game_id: input.gameId, p_room_id: input.roomId, p_checkpoint_version: 10, p_source_fence: 2,
      p_owner_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    const ownerId = mockRpc.mock.calls[0][1].p_owner_id;
    expect(ownerId).not.toBe(input.ownerId);
    expect(result).toEqual({ ...input, ownerId, checkpointVersion: 11, fence: 5, operationId,
      baseStateHash: discardReceipt().base_state_hash, privateState: discardReceipt().private_state });
    mockRpc.mockResolvedValueOnce({ data: { loaded: false }, error: null });
    await expect(service.loadSuccessorDiscard(input)).resolves.toBeNull();
    service.stop();
    await expect(service.loadSuccessorDiscard(input)).rejects.toThrow();
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });

  it.each([
    { loaded: false }, { owner_id: users[0] }, { game_id: users[0] }, { room_id: 'otra' },
    { fence: 2 }, { fence: 2 ** 53 }, { checkpoint_version: 10 }, { checkpoint_version: 12 },
    { operation_id: 'otro' }, { base_state_hash: 'g'.repeat(64) }, { private_state: null },
    { private_state: snapshot() }, { extra: true },
  ])('rechaza recibos de descarte contradictorios (%#)', async patch => {
    mockRpc.mockResolvedValueOnce({ data: { ...discardReceipt(), ...patch }, error: null });
    await expect(SupabaseService.loadSuccessorDiscard(input)).rejects.toThrow(/^Recibo de descarte inválido$/);
  });

  it.each<[string, (state: RecoverySnapshotV1) => void]>([
    ['otra partida', s => { s.currentGameId = users[0]; }],
    ['otra versión', s => { Object.assign(s, { version: 2 }); }],
    ['otro actor', s => { s.gameState.turnPlayerId = 's2'; }],
    ['mano sin asiento', s => { s.gameState.activeManoId = s.gameState.turnPlayerId = 'ausente'; }],
  ])('rechaza un snapshot de descarte con %s', async (_label, mutate) => {
    const data = discardReceipt();
    mutate(data.private_state);
    mockRpc.mockResolvedValueOnce({ data, error: null });
    await expect(SupabaseService.loadSuccessorDiscard(input)).rejects.toThrow(/^Recibo de descarte inválido$/);
  });

  it('no solicita una versión sucesora irrepresentable', async () => {
    await expect(SupabaseService.loadSuccessorDiscard({ ...input, checkpointVersion: Number.MAX_SAFE_INTEGER })).rejects.toThrow();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('solo acepta recuentos enteros entre cero y 64', async () => {
    for (const count of [0, 1, 64]) {
      mockRpc.mockResolvedValueOnce({ data: count, error: null });
      await expect(SupabaseService.materializeSuccessorDiscards()).resolves.toBe(count);
    }
    expect(mockRpc.mock.calls).toEqual(Array(3).fill(['materialize_successor_discards']));
    for (const data of [-1, 65, 1.5, null, '1']) {
      mockRpc.mockResolvedValueOnce({ data, error: null });
      await expect(SupabaseService.materializeSuccessorDiscards()).rejects.toThrow();
    }
  });

  it('los fallos RPC de descarte no revelan detalles privados', async () => {
    for (const call of [() => SupabaseService.loadSuccessorDiscard(input), () => SupabaseService.materializeSuccessorDiscards()]) {
      mockRpc.mockResolvedValueOnce({ data: 0, error: { message: '01-O' } }).mockRejectedValueOnce(new Error('02-C'));
      for (let i = 0; i < 2; i++) await expect(call()).rejects.toThrow(/^No se confirmó [^0-9]+$/);
    }
  });

  it('confirma solo el paso del actor, sin enviar cartas, saldo ni propietario del llamador', async () => {
    const service = new CrashRecoveryService();
    const operationId = '00000000-0000-0000-0000-000000000031';
    const row = receipt();
    const capture = { ...input, fence: 5, stateHash: row.state_hash, privateState: row.private_state };
    mockRpc.mockResolvedValueOnce({data:{accepted:true,operation_id:operationId,checkpoint_version:10},error:null});
    expect(await service.acceptSuccessorCheck(capture, users[1], operationId)).toBe(true);
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('accept_successor_check', {
      p_game_id:input.gameId,p_room_id:input.roomId,p_owner_id:expect.stringMatching(/^[0-9a-f-]{36}$/),
      p_fence:5,p_checkpoint_version:10,p_state_hash:row.state_hash,p_actor_id:users[1],p_operation_id:operationId,
    });
    expect(mockRpc.mock.calls[0][1].p_owner_id).not.toBe(input.ownerId);
    for (const data of [null,{accepted:true},{accepted:true,operation_id:operationId,checkpoint_version:9}]) {
      mockRpc.mockResolvedValueOnce({data,error:null});
      await expect(service.acceptSuccessorCheck(capture, users[1], operationId)).rejects.toThrow('No se confirmó');
    }
    mockRpc.mockResolvedValueOnce({data:{accepted:false},error:null});
    expect(await service.acceptSuccessorCheck(capture, users[0], operationId)).toBe(false);
    service.stop();
    await expect(service.acceptSuccessorCheck(capture, users[1], operationId)).rejects.toThrow();
    expect(mockRpc).toHaveBeenCalledTimes(5);
  });

  it('entrega el último turno solo al ganador y usa exclusivamente la RPC explícita', async () => {
    const row = receipt();
    mockRpc.mockResolvedValueOnce({ data: row, error: null });
    await expect(prepare()).resolves.toEqual({ ...input, fence: 5, stateHash: row.state_hash, privateState: row.private_state });
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('claim_recovery_successor', {
      p_game_id: input.gameId, p_source_fence: 2, p_checkpoint_version: 10, p_owner_id: input.ownerId, p_room_id: input.roomId,
    });
  });
  it('un rechazo explícito no contiene captura', async () => {
    mockRpc.mockResolvedValueOnce({ data: { claimed: false }, error: null });
    await expect(prepare()).resolves.toBeNull();
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    { game_id: input.ownerId }, { owner_id: input.gameId }, { room_id: 'old' }, { checkpoint_version: 9 },
    { fence: 2 }, { fence: 1 }, { fence: '3' }, { fence: 3.5 }, { fence: 2 ** 53 },
    { claimed: 'true' }, { claimed: false }, { state_hash: '0'.repeat(64) }, { error: '01-O' },
  ])('rechaza acuses contradictorios o de otra identidad (%#)', async patch => {
    mockRpc.mockResolvedValueOnce({ data: { ...receipt(), ...patch }, error: null });
    await expect(prepare()).rejects.toThrow(/^Recibo de sucesor inválido$/);
  });
  it.each<[string, (state: RecoverySnapshotV1) => void]>([
    ['otra partida', s => { s.currentGameId = input.ownerId; }],
    ['actor ajeno', s => { s.gameState.turnPlayerId = 'other'; }],
    ['versión de motor ajena', s => { Object.assign(s, { version: 2 }); }],
    ['fase no recuperable', s => { s.gameState.phase = 'LOBBY'; }],
    ['asiento duplicado', s => { s.seatOrder[1] = 's1'; }],
    ['identidad pública ajena', s => { s.players[0].publicState.id = 's2'; }],
    ['saldo negativo', s => { s.players[0].publicState.chips = -1; }],
    ['aporte fraccionario', s => { s.players[0].serverState.totalMainBet = 0.25; }],
    ['pozo no verificable', s => { Object.assign(s.gameState, { pot: null }); }],
    ['mano privada ausente', s => { Reflect.deleteProperty(s.players[0].serverState, 'cards'); }],
    ['número de cartas incoherente', s => { s.players[0].publicState.cardCount++; }],
    ['usuario ajeno', s => { s.rosterUserIds[0] = input.ownerId; }],
    ['usuario vacío', s => { s.rosterUserIds[0] = s.players[0].serverState.supabaseUserId = ' '; }],
    ['runtime incompleto', s => { Reflect.deleteProperty(s.runtime, 'currentTimeline'); }],
    ['intención de pago', s => { s.runtime.pendingPiqueSettlement = { operationId: 'private', gameId: input.gameId,
      roundNo: 1, winnerSessionId: 's2', winnerUserId: users[1], refundCents: 100, payers: [], aborting: false, attempts: 0 }; }],
  ])('rechaza %s incluso con hash correcto', async (_name, mutate) => {
    const state = snapshot();
    mutate(state);
    mockRpc.mockResolvedValueOnce({ data: receipt(state), error: null });
    await expect(prepare()).rejects.toThrow(/^Recibo de sucesor inválido$/);
  });
  it('no propaga datos privados de excepciones ni errores RPC, ni reintenta', async () => {
    mockRpc.mockRejectedValueOnce(new Error('01-O')).mockResolvedValueOnce({ data: receipt(), error: { message: '02-C' } });
    for (let i = 0; i < 2; i++) await expect(prepare()).rejects.toThrow(/^No se confirmó la reserva del sucesor$/);
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });
  it.each([{ gameId: '' }, { ownerId: 'otro' }, { roomId: ' ' }, { roomId: 'x'.repeat(129) },
    { sourceFence: 0 }, { sourceFence: Number.MAX_SAFE_INTEGER }, { checkpointVersion: 1.5 }])(
    'no reclama con identidad o versión inválida (%#)', async patch => {
      await expect(SupabaseService.claimRecoverySuccessor({ ...input, ...patch })).rejects.toThrow();
      expect(mockRpc).not.toHaveBeenCalled();
    });
});

describe("SupabaseService recovery queries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('la reserva de diagnóstico distingue un lote válido de un acuse ambiguo', async () => {
    mockRpc.mockResolvedValueOnce({data:1,error:null}).mockResolvedValueOnce({data:null,error:null});
    await expect(SupabaseService.reserveExpiredResumedReviews('owner')).resolves.toBe(1);
    expect(mockRpc).toHaveBeenCalledWith('reserve_expired_resumed_reviews',{p_reviewer_id:'owner'});
    await expect(SupabaseService.reserveExpiredResumedReviews('owner')).rejects.toThrow('No se confirmó');
  });

  it.each([
    [{renewed:true}, null, true], [{renewed:false}, null, false], [null, null, false],
    [{renewed:'true'}, null, false], [{renewed:true,error:'conflicto'}, null, false],
    [{renewed:true}, {message:'offline'}, false],
  ])('heartbeat: exige confirmación fenced inequívoca: %j / %j', async (data, error, expected) => {
    const signal = new AbortController().signal;
    const abortSignal = vi.fn().mockResolvedValue({data, error});
    mockRpc.mockReturnValueOnce({abortSignal});
    expect(await SupabaseService.renewResumedGameLease({gameId:'g', recoveredRoomId:'r', ownerId:'o', fence:2}, signal)).toBe(expected);
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('renew_resumed_game_lease', {
      p_game_id:'g', p_recovered_room_id:'r', p_owner_id:'o', p_claim_fence:2,
    });
    expect(abortSignal).toHaveBeenCalledWith(signal);
  });

  it('heartbeat: sin service_role no intenta renovar', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.resetModules();
    try {
      const { SupabaseService: offline } = await import('../SupabaseService.js');
      expect(await offline.renewResumedGameLease({gameId:'g', recoveredRoomId:'r', ownerId:'o', fence:2}, new AbortController().signal)).toBe(false);
      expect(mockRpc).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); vi.resetModules(); }
  });

  it.each([[{saved:true,checkpoint_version:9},true],[{saved:true,checkpoint_version:8},false],[{saved:false},false]])('turno posterior, versión siguiente: %j',async(data,ok)=>{
    mockRpc.mockResolvedValue({data,error:null});
    expect(await SupabaseService.recordRecoveryNextTurn({gameId:'g',roomId:'r',ownerId:'o',fence:1,baseVersion:8,baseStateHash:'a',stateHash:'b',privateState:{},rosterUserIds:['u']})).toBe(ok);
    expect(mockRpc).toHaveBeenCalledWith('record_recovery_next_turn',expect.objectContaining({p_base_version:8,p_base_state_hash:'a',p_state_hash:'b'}));
  });

  it.each([[{saved:true, checkpoint_version:8},true],[{saved:true, checkpoint_version:7},false],[{saved:false},false],[null,false]])('recibo privado del roster: %j',async(data,expected)=>{
    mockRpc.mockResolvedValue({data,error:null});
    const input={gameId:'g',roomId:'r',ownerId:'o',fence:2,baseVersion:7,baseStateHash:'old',stateHash:'new',privateState:{version:1},rosterUserIds:['a','b']};
    expect(await SupabaseService.recordRecoveryRosterCheckpoint(input)).toBe(expected);
    expect(mockRpc).toHaveBeenCalledWith('record_recovery_roster_checkpoint',{p_game_id:'g',p_room_id:'r',p_owner_id:'o',p_fence:2,p_base_version:7,p_base_state_hash:'old',p_state_hash:'new',p_private_state:{version:1},p_roster_user_ids:['a','b']});
  });

  it.each([[null, false], [{success:true, saved:false}, false], [{success:true}, false], [{success:true, saved:true}, true]])('checkpoint durable: %j → %s', async (data, success) => {
    mockRpc.mockResolvedValueOnce({data, error:null});
    expect((await SupabaseService.saveRecoveryCheckpoint({gameId:'g', roomId:'r', checkpointVersion:1, stateHash:'h', privateState:{}, rosterUserIds:['p']})).success).toBe(success);
  });

  it('reenvía exactamente la misma captura si se pierde la respuesta', async () => {
    mockRpc.mockRejectedValueOnce(new Error('socket closed')).mockResolvedValueOnce({data:{saved:true,checkpoint_version:8},error:null});
    const input = { gameId:'g', roomId:'r', ownerId:'o', fence:2, baseVersion:7, baseStateHash:'old', stateHash:'new', privateState:{version:1}, rosterUserIds:['a','b'] };
    await expect(SupabaseService.recordRecoveryRosterCheckpoint(input)).resolves.toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc.mock.calls[1]).toEqual(mockRpc.mock.calls[0]);
  });

  it("carga checkpoints pendientes tipados mediante la RPC protegida", async () => {
    mockRpc.mockResolvedValue({
      data: [{
        game_id: "game-1",
        room_id: "room-1",
        checkpoint_version: 4,
        state_hash: "sha256:state",
        private_state: { phase: "PIQUE" },
        roster_user_ids: ["player-1", "player-2"],
        recovery_deadline_at: "2026-07-12T12:02:00.000Z",
      }],
      error: null,
    });

    await expect(SupabaseService.loadPendingRecoveryCheckpoints()).resolves.toEqual([
      {
        gameId: "game-1",
        roomId: "room-1",
        checkpointVersion: 4,
        stateHash: "sha256:state",
        privateState: { phase: "PIQUE" },
        rosterUserIds: ["player-1", "player-2"],
        recoveryDeadlineAt: new Date("2026-07-12T12:02:00.000Z"),
      },
    ]);
    expect(mockRpc).toHaveBeenCalledWith("load_pending_game_recovery_checkpoints_v2");
  });

  it("propaga el fallo de la RPC para no confundirlo con una lista vacía", async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error("database unavailable") });

    await expect(SupabaseService.loadPendingRecoveryCheckpoints()).rejects.toThrow("database unavailable");
  });

  it.each([null, {}, 'invalid', 42])('rechaza una respuesta de checkpoints que no es array: %j', async (data) => {
    mockRpc.mockResolvedValue({ data, error: null });
    await expect(SupabaseService.loadPendingRecoveryCheckpoints()).rejects.toThrow('respuesta inválida');
  });

  it('acepta una lista vacía real de checkpoints', async () => {
    mockRpc.mockResolvedValue({ data: [], error: null });
    await expect(SupabaseService.loadPendingRecoveryCheckpoints()).resolves.toEqual([]);
  });

  it.each([
    [null], [{}], [{ game_id: 'game-1' }],
    [{ game_id: 'game-1', room_id: 'room-1', checkpoint_version: 4, state_hash: 'hash', private_state: {}, roster_user_ids: ['player-1'] }, null],
  ])('rechaza por completo checkpoints con filas inválidas: %j', async (...rows) => {
    mockRpc.mockResolvedValue({ data: rows, error: null });
    await expect(SupabaseService.loadPendingRecoveryCheckpoints()).rejects.toThrow('respuesta inválida');
  });

  it('una fila incompleta degrada health y programa reintento sin procesar filas válidas parciales', async () => {
    resetRecoveryHealth();
    mockRpc.mockResolvedValue({ data: [{ game_id: 'game-1', room_id: 'room-1', checkpoint_version: 4, state_hash: 'hash', private_state: {}, roster_user_ids: ['player-1'] }, {}], error: null });
    const schedule = vi.fn();
    const create = vi.fn();
    const alert = vi.fn().mockResolvedValue(undefined);
    const service = new CrashRecoveryService({
      loadPendingRecoveryCheckpoints: () => SupabaseService.loadPendingRecoveryCheckpoints(),
      createRecoveryIncident: create,
      schedule,
      emitRecoveryManualReviewAlert: alert,
      emitRecoveryInfrastructureAlert: vi.fn().mockResolvedValue(undefined),
    } as unknown as CrashRecoveryDependencies);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(getRecoveryHealth()).toEqual({ status: 'degraded', reason: 'checkpoint_load_failed' });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith({ gameId: 'game-1', roomId: 'room-1', reason: expect.any(String) });
    service.stop();
    resetRecoveryHealth();
  });

  it('rechaza la carga sin service_role en vez de devolver lista vacía', async () => {
    const previous = process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      vi.resetModules();
      const { SupabaseService: withoutKey } = await import('../SupabaseService.js');
      await expect(withoutKey.loadPendingRecoveryCheckpoints()).rejects.toThrow('service_role');
      expect(mockRpc).not.toHaveBeenCalled();
    } finally {
      process.env.SUPABASE_SERVICE_ROLE_KEY = previous;
      vi.resetModules();
    }
  });

  it("guarda la sala recuperada en el incidente", async () => {
    mockRpc.mockResolvedValue({ data: { success: true }, error: null });

    await expect(SupabaseService.saveRecoveredRoomMapping({
      gameId: "game-1",
      originalRoomId: "room-1",
      recoveredRoomId: "room-recovered-1",
      ownerId: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
      fence: 1,
    })).resolves.toEqual({ success: true });
    expect(mockRpc).toHaveBeenCalledWith("save_game_recovery_room_mapping", {
      p_game_id: "game-1",
      p_original_room_id: "room-1",
      p_recovered_room_id: "room-recovered-1",
      p_owner_id: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
      p_claim_fence: 1,
    });
  });

  it("reclama un incidente pendiente con un owner de proceso", async () => {
    mockRpc.mockResolvedValue({ data: { claimed: true, fence: 1 }, error: null });

    await expect(SupabaseService.claimRecoveryIncident({
      gameId: "game-1",
      ownerId: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
    })).resolves.toEqual({ claimed: true, fence: 1 });
    expect(mockRpc).toHaveBeenCalledWith("claim_game_recovery_incident", {
      p_game_id: "game-1",
      p_owner_id: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
    });
  });

  it("expone el deadline absoluto y deriva refunds desde la RPC protegida", async () => {
    mockRpc
      .mockResolvedValueOnce({
        data: { success: true, recovery_deadline_at: "2026-07-12T12:02:00.000Z" },
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ user_id: "player-1", amount_cents: 500_000 }],
        error: null,
      });

    const incident = await SupabaseService.createRecoveryIncident({
      gameId: "game-1",
      roomId: "room-1",
      detectedAt: new Date("2026-07-12T12:00:00.000Z"),
      causeCode: "process_restart",
    });
    await expect(SupabaseService.deriveRecoveryRefunds("game-1")).resolves.toEqual({
      success: true,
      refunds: [{ userId: "player-1", amountCents: 500_000 }],
    });

    expect(incident.recoveryDeadlineAt).toEqual(new Date("2026-07-12T12:02:00.000Z"));
    expect(mockRpc).toHaveBeenLastCalledWith("derive_game_recovery_refunds", {
      p_game_id: "game-1",
    });
  });

  it("marca manual_review exclusivamente mediante la RPC protegida", async () => {
    mockRpc.mockResolvedValue({ data: { success: true }, error: null });

    await expect(SupabaseService.markRecoveryIncidentManualReview({
      gameId: "game-1",
      reason: "ledger incompleto",
    })).resolves.toEqual({ success: true });
    expect(mockRpc).toHaveBeenCalledWith("mark_game_recovery_incident_manual_review", {
      p_game_id: "game-1",
      p_reason: "ledger incompleto",
    });
  });

  it.each([null,{}, {success:false,updated:true},{success:true,updated:'true'}])('una resolución malformada %j es incierta', async data => {
    mockRpc.mockResolvedValue({data,error:null});
    expect(await SupabaseService.resolveRecoveryIncident({gameId:'g',recoveredRoomId:'r',ownerId:'o',fence:2})).toMatchObject({uncertain:true,updated:false});
  });

  it.each([[{confirmed:true},true],[{confirmed:false},false],[{confirmed:'true'},false],[{confirmed:true,error:'contradicción'},false],[null,false]])('confirma solo el recibo exacto: %j',async(data,expected)=>{
    mockRpc.mockResolvedValue({data,error:null});
    expect(await SupabaseService.confirmRecoveryResumed({gameId:'g',recoveredRoomId:'r',ownerId:'o',fence:2},8,'hash')).toBe(expected);
    expect(mockRpc).toHaveBeenCalledWith('confirm_recovery_resumed',{p_game_id:'g',p_recovered_room_id:'r',p_owner_id:'o',p_claim_fence:2,p_checkpoint_version:8,p_state_hash:'hash'});
  });

  it("solo considera resuelta una recuperación si la RPC fenced actualiza el incidente pending", async () => {
    mockRpc.mockResolvedValue({ data: { success: true, updated: false }, error: null });

    await expect(SupabaseService.resolveRecoveryIncident({
      gameId: "game-1",
      recoveredRoomId: "recovered-room-1",
      ownerId: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
      fence: 4,
    })).resolves.toEqual({
      success: true,
      updated: false,
    });
    expect(mockRpc).toHaveBeenCalledWith("resolve_game_recovery_incident", {
      p_game_id: "game-1",
      p_recovered_room_id: "recovered-room-1",
      p_owner_id: "a66cbb59-c03c-4db5-83f4-6517e9018e8f",
      p_claim_fence: 4,
    });
  });
});
