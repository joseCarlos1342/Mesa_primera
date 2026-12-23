import { beforeEach, afterAll, describe, expect, it, vi } from 'vitest';
import { matchMaker } from 'colyseus';
import {
  createLiveKitAuthorizationHandler,
  authorizeRoomVoice,
} from '../LiveKitAuthorizationService';

vi.mock('colyseus', () => ({
  matchMaker: {
    remoteRoomCall: vi.fn(),
  },
}));

const remoteRoomCall = vi.mocked(matchMaker.remoteRoomCall);

function createResponse() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
}

describe('LiveKitAuthorizationService', () => {
  const originalSecret = process.env.INTERNAL_API_SECRET;

  beforeEach(() => {
    process.env.INTERNAL_API_SECRET = 'internal-secret';
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = originalSecret;
  });

  it.each([undefined, null, 1, ['room-1'], {room:'mesa'}].map(roomId => ({roomId})))(
    'rechaza identificadores sin texto ($roomId)', async ({roomId}) => {
    const authorize = vi.fn();
    const response = createResponse();
    await createLiveKitAuthorizationHandler(authorize)(
      {headers: {'x-internal-secret':'internal-secret'}, body:{roomId,userId:'u1'}} as never,
      response as never, vi.fn(),
    );
    expect(response.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(authorize).not.toHaveBeenCalled();
  });

  it.each([['bad/room', 'u1'], ['room-1',''], ['a'.repeat(81),'u1'], ['room-1','x'.repeat(129)]])(
    'rechaza solicitudes inválidas antes de abrir la llamada remota (%s)', async (room, user) => {
      remoteRoomCall.mockClear();
      await expect(authorizeRoomVoice(room, user)).rejects.toThrow('Invalid voice authorization request');
      expect(remoteRoomCall).not.toHaveBeenCalled();
    },
  );

  it('distingue denegación, respuesta ausente y respuesta malformada', async () => {
    remoteRoomCall.mockResolvedValueOnce({authorized:false});
    await expect(authorizeRoomVoice('room-1','u1')).resolves.toEqual({authorized:false});
    for (const invalid of [null, 'error', {}, {authorized:true,role:'player',identity:'u1'}]) {
      remoteRoomCall.mockResolvedValueOnce(invalid);
      await expect(authorizeRoomVoice('room-1','u1')).rejects.toThrow('Invalid voice authorization response');
    }
  });

  it('reduce el permiso de jugador al asiento vigente', async () => {
    const identity = 'seat-12345678-1234-4234-8234-123456789abc';
    const handler = createLiveKitAuthorizationHandler(async () => ({
      authorized:true, role:'player', identity, cards:['04-O'],
    }));
    const response = createResponse();
    await handler({headers:{'x-internal-secret':'internal-secret'}, body:{roomId:'room-1',userId:'u1'}} as never,
      response as never, vi.fn());
    expect(response.json).toHaveBeenCalledExactlyOnceWith({ok:true,authorized:true,role:'player',identity});
  });

  it('el permiso de espectador nunca incluye cartas ni identidad de asiento', async () => {
    remoteRoomCall.mockResolvedValueOnce({
      authorized:true, role:'admin_spectator', identity:'seat-12345678-1234-4234-8234-123456789abc',
      cards:['01-O'], privateState:{turn:'u1'}, ok:false,
    });
    const response = createResponse();
    await createLiveKitAuthorizationHandler()(
      {headers:{'x-internal-secret':'internal-secret'}, body:{roomId:'room-1',userId:'admin-1'}} as never,
      response as never, vi.fn(),
    );
    expect(response.json).toHaveBeenCalledExactlyOnceWith({ok:true,authorized:true,role:'admin_spectator'});
  });

  it('consulta la room real con la identidad del usuario', async () => {
    remoteRoomCall.mockResolvedValueOnce({ authorized: true, role: 'player', identity: 'seat-12345678-1234-4234-8234-123456789abc' });

    await expect(authorizeRoomVoice('room-1', 'user-1')).resolves.toEqual({
      authorized: true,
      role: 'player', identity: 'seat-12345678-1234-4234-8234-123456789abc',
    });
    expect(remoteRoomCall).toHaveBeenCalledWith(
      'room-1',
      'authorizeVoiceParticipant',
      ['user-1'],
    );
  });

  it('rechaza respuestas remotas malformadas en vez de autorizarlas', async () => {
    remoteRoomCall.mockResolvedValueOnce({ authorized: true });

    await expect(authorizeRoomVoice('room-1', 'user-1')).rejects.toThrow(
      'Invalid voice authorization response',
    );
  });

  it('devuelve 403 para secreto inválido sin consultar la room', async () => {
    const handler = createLiveKitAuthorizationHandler(async () => ({
      authorized: true,
      role: 'player', identity: 'seat-12345678-1234-4234-8234-123456789abc',
    }));
    const response = createResponse();

    await handler(
      { headers: { 'x-internal-secret': 'wrong' }, body: { roomId: 'room-1', userId: 'user-1' } } as never,
      response as never, vi.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });
  });

  it('devuelve 400 para payload inválido', async () => {
    const authorize = vi.fn();
    const handler = createLiveKitAuthorizationHandler(authorize);
    const response = createResponse();

    await handler(
      { headers: { 'x-internal-secret': 'internal-secret' }, body: { roomId: '', userId: 4 } } as never,
      response as never, vi.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ ok: false, error: 'Invalid request' });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('devuelve 503 cuando la room no puede ser consultada', async () => {
    const handler = createLiveKitAuthorizationHandler(async () => {
      throw new Error('room unavailable');
    });
    const response = createResponse();

    await handler(
      { headers: { 'x-internal-secret': 'internal-secret' }, body: { roomId: 'room-1', userId: 'user-1' } } as never,
      response as never, vi.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith({ ok: false, error: 'Authorization unavailable' });
  });

  it('devuelve la autorización mínima sin exponer estado de la room', async () => {
    const handler = createLiveKitAuthorizationHandler(async () => ({
      authorized: true,
      role: 'admin_spectator',
    }));
    const response = createResponse();

    await handler(
      { headers: { 'x-internal-secret': 'internal-secret' }, body: { roomId: 'room-1', userId: 'admin-1' } } as never,
      response as never, vi.fn(),
    );

    expect(response.json).toHaveBeenCalledWith({
      ok: true,
      authorized: true,
      role: 'admin_spectator',
    });
  });

  it('devuelve 403 cuando la room rechaza la identidad', async () => {
    const handler = createLiveKitAuthorizationHandler(async () => ({ authorized: false }));
    const response = createResponse();

    await handler(
      { headers: { 'x-internal-secret': 'internal-secret' }, body: { roomId: 'room-1', userId: 'user-1' } } as never,
      response as never, vi.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({ ok: false, authorized: false });
  });
});
