import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { SupabaseService } from '../../../services/SupabaseService';
import { GameState, Player } from '../../../schemas/GameState';
import { MesaRoom } from '../../MesaRoom';
import { releaseTableSeat, trackBetaSeat } from '../../core/TableSeats';
import { setWalletCursor, syncPlayerWallet } from '../../core/WalletSync';
import { handleBetaTransfer } from '../BetaTransferCommand';

vi.mock('../../../services/redis', () => ({ redis: {} }));
vi.mock('../../../services/SupabaseService', () => ({ SupabaseService: {
  transferBetaTable: vi.fn(), releaseTableSeats: vi.fn(), getExternalWalletMovements: vi.fn(),
} }));

const rpc = vi.mocked(SupabaseService.transferBetaTable);
const data = { operationId: '11111111-1111-4111-8111-111111111111', recipientSessionId: 'b', amountCents: 5_000_000 };
const done = {
  success: true, idempotent: false, sender: { cursor: 3, balanceCents: 5_000_000 },
  recipient: { cursor: 4, balanceCents: 15_000_000 },
} as const;
const failure = { success: false, retryable: false, error: 'Envío ya utilizado' } as const;
const timeout = { success: false, retryable: true, error: 'Sin confirmación' } as const;

function setup() {
  const room = new MesaRoom();
  room.setState(new GameState());
  Object.defineProperty(room, 'metadata', { value: {}, configurable: true });
  vi.spyOn(room, 'broadcast').mockImplementation(() => {});
  room.state.isFirstGame = false;
  const [a, b] = ['a', 'b'].map((id, i) => {
    const p = Object.assign(new Player(), { id, nickname: id === 'a' ? 'Ana' : 'Beatriz', supabaseUserId: 'u' + id, chips: 10_000_000 });
    room.state.players.set(p.id, p);
    room.clientMap.set(p.id, { sessionId: id, send: vi.fn() } as unknown as Client);
    trackBetaSeat(room, p.supabaseUserId, 'plaza-' + id);
    setWalletCursor(room, p.supabaseUserId, i + 1);
    return p;
  });
  const client = room.clientMap.get('a')!;
  const send = (input: unknown = data) => handleBetaTransfer(room, client, input);
  const reply = () => vi.mocked(client.send).mock.calls.at(-1)?.[1];
  return { room, a, b, send, reply, client };
}

describe('Envío demo en la sala de espera', () => {
  beforeEach(() => rpc.mockReset());

  it.each([null, {}, { ...data, operationId: 'bad' }, { ...data, operationId: 'AAAA1111-1111-4111-8111-111111111111' },
    { ...data, recipientSessionId: 'a' },
    { ...data, recipientSessionId: 'fuera' }, ...[0, 1, '100000', 100_001, 5_100_000, NaN, Infinity]
      .map(amountCents => ({ ...data, amountCents }))])('rechaza datos inválidos %j', async input => {
    const { send, reply } = setup();
    await send(input);
    expect(reply()).toMatchObject({ success: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(['mano', 'cuenta', 'ausente', 'recuperación', 'revisión', 'deuda', 'espectador', 'sin reserva',
    'cliente anterior', 'sin identidad', 'liquidación', 'espera', 'misma identidad'])('no consulta la base con %s', async state => {
    const { room, a, b, client, send } = setup();
    switch (state) {
      case 'mano': room.state.phase = 'PIQUE'; break;
      case 'cuenta': room.state.countdown = 0; break;
      case 'ausente': b.connected = false; break;
      case 'recuperación': room.recoveryLocked = true; break;
      case 'revisión': room.financialReviewLocked = true; break;
      case 'deuda': room.waitingRoom.debtBlocked.add('a'); break;
      case 'espectador': room.spectators.set('a', client); break;
      case 'sin reserva': b.supabaseUserId = 'new'; setWalletCursor(room, 'new', 2); break;
      case 'cliente anterior': room.clientMap.delete('a'); break;
      case 'sin identidad': a.supabaseUserId = ''; break;
      case 'liquidación': room.closingAwardsInFlight = true; break;
      case 'espera': b.lobbyStatus = 'spectator'; break;
      case 'misma identidad': b.supabaseUserId = a.supabaseUserId; break;
    }
    await send();
    expect(rpc).not.toHaveBeenCalled();
    if (state === 'espectador') expect(client.send).not.toHaveBeenCalled();
  });

  it.each(['sustituido','espectador','cerrado','revisión','recuperación'])(
    'la respuesta tardía respeta el estado del transporte y de la sala (%s)', async reason => {
      const {room,a,b,client,send}=setup();
      const result=Promise.withResolvers<typeof done>();
      rpc.mockReturnValueOnce(result.promise);
      const countdown=vi.spyOn(room,'checkStartCountdown').mockImplementation(()=>{});
      const sending=send();
      if (reason === 'sustituido') room.clientMap.set('a',{sessionId:'a',send:vi.fn()} as unknown as Client);
      if (reason === 'espectador') room.spectators.set('a',client);
      if (reason === 'cerrado') vi.mocked(client.send).mockImplementation(()=>{throw Error('cerrado')});
      if (reason === 'revisión') room.financialReviewLocked=true;
      if (reason === 'recuperación') room.recoveryLocked=true;
      result.resolve(done);
      await sending;
      expect([a.chips,b.chips]).toEqual([5_000_000,15_000_000]);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(room.transfersInFlight).toBe(0);
      expect(client.send).toHaveBeenCalledTimes(['sustituido','espectador'].includes(reason)?0:1);
      expect(countdown).toHaveBeenCalledTimes(['revisión','recuperación'].includes(reason)?0:1);
    },
  );

  it('exige al menos la entrada de la sala en SQL y conserva las fichas ante un rechazo', async () => {
    const { room, a, b, send, reply } = setup();
    Object.defineProperty(room, 'metadata', { value: { minEntry: 6_000_000 } });
    rpc.mockResolvedValueOnce({ ...failure, error: 'Saldo insuficiente' });
    await send();
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ minEntry: 6_000_000 }));
    expect([a.chips, b.chips]).toEqual([10_000_000, 10_000_000]);
    expect(reply()).toMatchObject({ success: false, error: 'Saldo insuficiente', operationId: data.operationId });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('valida el alias de la sesión, ignora identidades inyectadas y admite el mínimo de 1.000 fichas', async () => {
    const { send, reply } = setup();
    rpc.mockResolvedValueOnce({ ...failure, error: 'Envío no disponible' });
    await send({ ...data, recipientAlias: 'Otra', recipientId: 'otra', senderId: 'otro', amountCents: 100_000 });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
      senderId: 'ua', recipientId: 'ub', recipientAlias: 'Beatriz', amountCents: 100_000, minEntry: 5_000_000,
    }));
    expect(reply()).toMatchObject({ success: false });
  });

  it('impide otro envío en vuelo y aplica el recibo a la identidad reconectada exactamente una vez', async () => {
    const { room, a, b, send } = setup();
    let resolve!: (value: typeof done) => void;
    rpc.mockImplementationOnce(() => new Promise(res => { resolve = res; }));
    const first = send();
    await send();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(room.transfersInFlight).toBe(1);
    room.state.players.delete('b');
    const next = Object.assign(new Player(), { id: 'c', nickname: 'Beatriz', supabaseUserId: 'ub', chips: b.chips });
    room.state.players.set('c', next);
    room.clientMap.set('c', { sessionId: 'c', send: vi.fn() } as unknown as Client);
    resolve(done);
    await first;
    expect(room.transfersInFlight).toBe(0);
    expect([a.chips, next.chips]).toEqual([5_000_000, 15_000_000]);
    // Una mano posterior modificó los saldos. Un recibo histórico no los revierte.
    a.chips -= 500_000;
    next.chips += 475_000;
    rpc.mockResolvedValueOnce({ ...done, idempotent: true });
    await send({ ...data, recipientSessionId: 'c' });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect([a.chips, next.chips]).toEqual([4_500_000, 15_475_000]);
  });

  it('CR beta: un ajuste posterior al envío no consume el cursor sin contar el débito', async () => {
    const { room, a, b, send } = setup();
    const held = Promise.withResolvers<typeof done>();
    rpc.mockReturnValueOnce(held.promise);
    const sending = send();
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValue([
      { sequence: 3, type: 'demo_transfer', direction: 'debit', amount_cents: 5_000_000 },
      { sequence: 5, type: 'adjustment', direction: 'credit', amount_cents: 1_000_000 },
    ]);
    await syncPlayerWallet(room, a.supabaseUserId);
    held.resolve(done);
    await sending;
    await syncPlayerWallet(room, a.supabaseUserId);
    expect([a.chips, b.chips]).toEqual([6_000_000, 15_000_000]);
  });

  it('no aplica el recibo a una reserva posterior del mismo jugador', async () => {
    const { room, b, send } = setup();
    rpc.mockImplementationOnce(async () => {
      trackBetaSeat(room, b.supabaseUserId, 'otra-reserva');
      return done;
    });
    await send();
    expect(b.chips).toBe(10_000_000);
    expect(room.transfersInFlight).toBe(0);
  });

  it('recupera una respuesta perdida con la misma operación', async () => {
    const { a, b, send, reply } = setup();
    rpc.mockResolvedValueOnce(timeout).mockResolvedValueOnce({ ...done, idempotent: true });
    await send();
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(reply()).toMatchObject({ success: true });
    expect([a.chips, b.chips]).toEqual([5_000_000, 15_000_000]);
  });

  it.each(['confirmación', 'salida'])('no permite repartir con respuesta incierta hasta %s', async recovery => {
    const { room, a, b, send, reply } = setup();
    rpc.mockResolvedValueOnce(timeout).mockResolvedValueOnce(failure);
    await send();
    expect(reply()).toMatchObject({ success: false, retryable: true });
    expect([a.chips, b.chips]).toEqual([10_000_000, 10_000_000]);
    a.isReady = b.isReady = true;
    room.checkStartCountdown();
    expect(room.state.countdown).toBe(-1);
    await send({ ...data, amountCents: 400_000 });
    expect(rpc).toHaveBeenCalledTimes(2);
    if (recovery === 'confirmación') {
      rpc.mockResolvedValueOnce({ ...done, idempotent: true });
      await send();
      expect(a.chips).toBe(5_000_000);
    } else {
      for (const player of [a, b]) {
        room.state.players.delete(player.id);
        await releaseTableSeat(room, player.supabaseUserId);
        trackBetaSeat(room, player.supabaseUserId, 'otra-' + player.id);
        room.state.players.set(player.id, player);
      }
    }
    a.isReady = b.isReady = true;
    room.checkStartCountdown();
    expect(room.state.countdown).toBe(5);
    room.clock.clear();
  });
});

it('limita los intentos en la misma plaza incluso al cambiar de operación y abre otra ventana al minuto', async () => {
  const { room, send, reply } = setup();
  rpc.mockReset().mockResolvedValue(failure);
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  try {
    for (let n=0; n<6; n++) await send({ ...data, operationId: data.operationId.slice(0,-1) + n });
    expect(rpc).toHaveBeenCalledTimes(5);
    expect(reply()).toMatchObject({ success: false, retryable: true, error: expect.stringMatching(/minuto/) });
    expect(room.transfersInFlight).toBe(0);
    now.mockReturnValue(60_101);
    await send();
    expect(rpc).toHaveBeenCalledTimes(6);
  } finally {
    now.mockRestore();
  }
})

it('envía al emisor el código persistido de la transferencia', async () => {
  const { send, reply } = setup()
  const receipt = { ...done, display_reference: 'TRF-1' }
  rpc.mockResolvedValueOnce(receipt)
  await send()
  expect(reply()).toMatchObject({ success: true, display_reference: 'TRF-1' })
})
