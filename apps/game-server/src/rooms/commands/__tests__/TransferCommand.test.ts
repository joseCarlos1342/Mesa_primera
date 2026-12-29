import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { SupabaseService } from '../../../services/SupabaseService';
import { redis } from '../../../services/redis';
import { setWalletCursor } from '../../core/WalletSync';
import { handleTransfer } from '../TransferCommand';

vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    transferFromTable: vi.fn(), hasTableTransferReceipt: vi.fn(),
    getExternalWalletMovements: vi.fn(),
  },
}));
vi.mock('../../../services/redis', () => ({ redis: { publish: vi.fn().mockResolvedValue(1) } }));

const SENDER = '00000000-0000-4000-8000-0000000000a1';
const RECIPIENT = '00000000-0000-4000-8000-0000000000b2';
const OP = '11111111-1111-4111-8111-111111111111';

type TestPlayer = { nickname: string; chips: number; supabaseUserId: string; isWaiting: boolean };
type TestClient = { sessionId: string; send: ReturnType<typeof vi.fn> };

function player(overrides: Partial<TestPlayer> = {}): TestPlayer {
  return { nickname: 'Emisor', chips: 500_000, supabaseUserId: SENDER, isWaiting: false, ...overrides };
}

function setup(opts: { phase?: string; countdown?: number; recipientInRoom?: boolean; sender?: Partial<TestPlayer> } = {}) {
  const senderClient: TestClient = { sessionId: 's1', send: vi.fn() };
  const recipientClient: TestClient = { sessionId: 's2', send: vi.fn() };
  const players = new Map<string, TestPlayer>([['s1', player(opts.sender)]]);
  if (opts.recipientInRoom) players.set('s2', player({ nickname: 'Receptor', chips: 100_000, supabaseUserId: RECIPIENT }));
  const room = {
    roomId: 'sala-1',
    spectators: new Set<string>(),
    state: { phase: opts.phase ?? 'LOBBY', countdown: opts.countdown ?? -1, players },
    clientMap: new Map([['s1', senderClient], ['s2', recipientClient]]),
    transfersInFlight: 0, lockForFinancialReview: vi.fn(),
    transferringUserIds: new Set<string>(),
  };
  setWalletCursor(room as never, SENDER, 10);
  setWalletCursor(room as never, RECIPIENT, 20);
  const run = (message: Record<string, unknown>, c: TestClient = senderClient) =>
    handleTransfer(room as never, c as unknown as Client, message);
  return { room, players, senderClient, recipientClient, run };
}

const valid = { operationId: OP, recipientUserId: RECIPIENT, amountCents: 200_000 };
const lastReply = (c: TestClient) => c.send.mock.calls.at(-1)?.[1];

function ledgerAfterTransfer(amount: number) {
  vi.mocked(SupabaseService.getExternalWalletMovements).mockImplementation(async (userId: string) =>
    userId === SENDER
      ? [{ sequence: 11, type: 'transfer', direction: 'debit', amount_cents: amount }]
      : [{ sequence: 21, type: 'transfer', direction: 'credit', amount_cents: amount }]);
}

describe('TransferCommand', () => {
  beforeEach(() => {
    vi.mocked(SupabaseService.transferFromTable).mockReset();
    vi.mocked(SupabaseService.hasTableTransferReceipt).mockReset().mockResolvedValue(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockReset();
    vi.mocked(redis.publish).mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('un mensaje ausente no alcanza la operación financiera', async () => {
    const {run, senderClient, room} = setup();
    await run(null as never);
    expect(lastReply(senderClient)).toEqual({success:false,error:'Datos inválidos'});
    expect(SupabaseService.transferFromTable).not.toHaveBeenCalled();
    expect(room.transfersInFlight).toBe(0);
  });

  it.each(['salida','otro usuario','espectador','transporte ajeno'])('no publica la transferencia en un asiento obsoleto tras %s', async reason => {
    const {run, senderClient, recipientClient, players, room} = setup({recipientInRoom:true});
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({success:true, recipientName:'Receptor'});
    vi.mocked(SupabaseService.getExternalWalletMovements).mockImplementation(async userId => {
      if (userId === SENDER) return [{sequence:11,type:'transfer',direction:'debit',amount_cents:200_000}];
      if (reason === 'salida') players.delete('s2');
      if (reason === 'otro usuario') players.set('s2',player({supabaseUserId:'otro'}));
      if (reason === 'espectador') room.spectators.add('s2');
      if (reason === 'transporte ajeno') recipientClient.sessionId = 's3';
      return [{sequence:21,type:'transfer',direction:'credit',amount_cents:200_000}];
    });
    await run(valid);
    expect(recipientClient.send).not.toHaveBeenCalled();
    expect(lastReply(senderClient)).toMatchObject({success:true,operationId:OP,newBalance:300_000});
    expect(SupabaseService.transferFromTable).toHaveBeenCalledTimes(1);
    expect(redis.publish).toHaveBeenCalledExactlyOnceWith('wallet_credit', JSON.stringify({userId:RECIPIENT}));
    expect(room.transfersInFlight).toBe(0);
  });

  it('el fallo del aviso no contradice el recibo de una transferencia confirmada', async () => {
    const {run,senderClient,recipientClient,players} = setup({recipientInRoom:true});
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({success:true,recipientName:'Receptor'});
    ledgerAfterTransfer(200_000);
    recipientClient.send.mockImplementation((type:string) => {
      if(type === 'transfer-received') throw Error('transporte cerrado');
    });
    await run(valid);
    const replies = senderClient.send.mock.calls.filter(([type]) => type === 'transfer-result');
    expect(replies).toEqual([['transfer-result',expect.objectContaining({success:true,operationId:OP})]]);
    expect(players.get('s2')!.chips).toBe(300_000);
    expect(SupabaseService.transferFromTable).toHaveBeenCalledTimes(1);
  });

  it('un emisor que se desconecta al recibir el resultado no genera otro acuse', async () => {
    const {run,senderClient,room,players} = setup();
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({success:true,recipientName:'Receptor'});
    ledgerAfterTransfer(200_000);
    senderClient.send.mockImplementation((type:string) => {
      if(type === 'transfer-result') throw Error('desconectado');
    });
    await run(valid);
    expect(senderClient.send.mock.calls.filter(([type]) => type === 'transfer-result')).toHaveLength(1);
    expect(players.get('s1')!.chips).toBe(300_000);
    expect(room.transfersInFlight).toBe(0);
    expect(room.transferringUserIds.size).toBe(0);
  });

  it('aplica débito y crédito leyendo el ledger, sin tocar fichas a mano', async () => {
    const { players, senderClient, recipientClient, run } = setup({ recipientInRoom: true });
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true, display_reference: 'TRF-1', recipientName: 'Receptor' });
    ledgerAfterTransfer(200_000);

    await run(valid);

    expect(SupabaseService.transferFromTable).toHaveBeenCalledWith({
      operationId: OP, senderId: SENDER, roomId: 'sala-1', recipientId: RECIPIENT, amountCents: 200_000,
    });
    expect(players.get('s1')!.chips).toBe(300_000);
    expect(players.get('s2')!.chips).toBe(300_000);
    expect(lastReply(senderClient)).toEqual({
      success: true, operationId: OP, display_reference: 'TRF-1', recipientName: 'Receptor', amountCents: 200_000, newBalance: 300_000,
    });
    expect(recipientClient.send).toHaveBeenCalledWith('transfer-received', { display_reference: 'TRF-1', senderName: 'Emisor', amountCents: 200_000, newBalance: 300_000 });
    expect(redis.publish).toHaveBeenCalledWith('wallet_credit', JSON.stringify({ userId: RECIPIENT }));
  });

  it('reconoce el mismo recibo aunque el primer débito haya agotado las fichas', async () => {
    const {run, senderClient, players} = setup({sender:{chips:200_000}});
    vi.mocked(SupabaseService.transferFromTable)
      .mockResolvedValueOnce({success:true,recipientName:'Luz'})
      .mockResolvedValueOnce({success:true,idempotent:true,recipientName:'Luz'});
    ledgerAfterTransfer(200_000);
    await run(valid);
    vi.mocked(SupabaseService.hasTableTransferReceipt).mockResolvedValueOnce(true);
    const first = lastReply(senderClient);
    expect(first).toMatchObject({success:true,newBalance:0,recipientName:'Luz'});
    await run(valid);
    expect(lastReply(senderClient)).toEqual(first);
    expect(SupabaseService.hasTableTransferReceipt).toHaveBeenCalledExactlyOnceWith({
      operationId:OP, senderId:SENDER, recipientId:RECIPIENT, amountCents:200_000, roomId:'sala-1',
    });
    expect(players.get('s1')!.chips).toBe(0);
  });

  it('con saldo insuficiente y un recibo incierto solo permite reintentar la consulta', async () => {
    const {run,senderClient,room} = setup({sender:{chips:0}});
    vi.mocked(SupabaseService.hasTableTransferReceipt).mockResolvedValueOnce(null);
    await run(valid);
    expect(lastReply(senderClient)).toMatchObject({success:false,operationId:OP,retryable:true});
    expect(SupabaseService.transferFromTable).not.toHaveBeenCalled();
    expect(room.transfersInFlight).toBe(0);
  });

  it('dos lecturas fallidas del débito no publican saldo antiguo ni permiten empezar otra mano', async () => {
    const {run, senderClient, players, room} = setup();
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({success:true});
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValue(null);
    await run(valid);
    expect(lastReply(senderClient)).toMatchObject({success:true,operationId:OP});
    expect(lastReply(senderClient)).not.toHaveProperty('newBalance');
    expect(players.get('s1')!.chips).toBe(500_000);
    expect(room.lockForFinancialReview).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('saldo'));
    expect(SupabaseService.getExternalWalletMovements).toHaveBeenCalledTimes(2);
    expect(SupabaseService.transferFromTable).toHaveBeenCalledTimes(1);
    expect(room.transfersInFlight).toBe(0);
  });

  it('un reintento con el mismo operationId no vuelve a mover fichas ni avisa al receptor', async () => {
    const { players, recipientClient, run } = setup({ recipientInRoom: true });
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true, recipientName: 'Receptor' });
    ledgerAfterTransfer(200_000);
    await run(valid);
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true, idempotent: true, recipientName: 'Receptor' });
    recipientClient.send.mockClear();

    await run(valid);

    expect(players.get('s1')!.chips).toBe(300_000);
    expect(players.get('s2')!.chips).toBe(300_000);
    expect(recipientClient.send).not.toHaveBeenCalledWith('transfer-received', expect.anything());
  });

  it('reintenta la lectura del ledger una vez si la primera no trae el débito', async () => {
    const { players, run } = setup();
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true });
    vi.mocked(SupabaseService.getExternalWalletMovements)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([{ sequence: 11, type: 'transfer', direction: 'debit', amount_cents: 200_000 }]);

    await run(valid);

    expect(SupabaseService.getExternalWalletMovements).toHaveBeenCalledTimes(2);
    expect(players.get('s1')!.chips).toBe(300_000);
  });

  it.each([
    [{ phase: 'APUESTA_4_CARTAS' }],
    [{ phase: 'LOBBY', countdown: 3 }],
  ])('rechaza durante la mano o la cuenta atrás (%o)', async (state) => {
    const { senderClient, run } = setup(state);
    await run(valid);
    expect(SupabaseService.transferFromTable).not.toHaveBeenCalled();
    expect(lastReply(senderClient)).toMatchObject({ success: false, error: 'Podrás transferir cuando termine la mano' });
  });

  it('permite transferir a un jugador en espera aunque haya una mano en curso', async () => {
    const { run } = setup({ phase: 'GUERRA', sender: { isWaiting: true } });
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true });
    ledgerAfterTransfer(200_000);
    await run(valid);
    expect(SupabaseService.transferFromTable).toHaveBeenCalled();
  });

  it.each([
    [{ ...valid, operationId: 'no-uuid' }, 'Datos inválidos'],
    [{ ...valid, recipientUserId: 'otro' }, 'Datos inválidos'],
    [{ ...valid, amountCents: '1000' }, 'Datos inválidos'],
    [{ ...valid, amountCents: 50_000 }, 'El monto mínimo es $1.000, en múltiplos de $1.000'],
    [{ ...valid, amountCents: 150_000 }, 'El monto mínimo es $1.000, en múltiplos de $1.000'],
    [{ ...valid, amountCents: 50_100_000 }, 'El máximo por transferencia es $500.000'],
    [{ ...valid, recipientUserId: SENDER }, 'No puedes transferirte a ti mismo'],
    [{ ...valid, amountCents: 600_000 }, 'Saldo insuficiente en la mesa'],
  ])('valida el mensaje %o', async (message, error) => {
    const { senderClient, run } = setup();
    await run(message);
    expect(SupabaseService.transferFromTable).not.toHaveBeenCalled();
    expect(lastReply(senderClient)).toMatchObject({ success: false, error });
  });

  it('permite corregir el importe si se comprobó que faltan fichas y no hay recibo', async () => {
    const { senderClient, run } = setup();
    await run({ ...valid, amountCents: 600_000 });
    expect(SupabaseService.hasTableTransferReceipt).toHaveBeenCalledTimes(1);
    expect(lastReply(senderClient)).toMatchObject({ success: false, operationId: OP, retryable: false });
  });

  it('ignora espectadores y rechaza jugadores sin cuenta', async () => {
    const { room, senderClient, run } = setup({ sender: { supabaseUserId: '' } });
    await run(valid);
    expect(lastReply(senderClient)).toEqual({ success: false, error: 'Jugador no válido' });
    room.spectators.add('s1');
    senderClient.send.mockClear();
    await run(valid);
    expect(senderClient.send).not.toHaveBeenCalled();
  });

  it('una sola transferencia en vuelo por usuario y libera el bloqueo al terminar', async () => {
    const { room, senderClient, run } = setup();
    let confirm!: (value: { success: boolean }) => void;
    vi.mocked(SupabaseService.transferFromTable).mockReturnValueOnce(new Promise((resolve) => { confirm = resolve; }));
    ledgerAfterTransfer(200_000);
    const first = run(valid);
    expect(room.transfersInFlight).toBe(1);

    await run({ ...valid, operationId: '22222222-2222-4222-8222-222222222222' });
    expect(lastReply(senderClient)).toMatchObject({ error: 'Ya hay una transferencia en curso', retryable: true });

    confirm({ success: true });
    await first;
    expect(room.transfersInFlight).toBe(0);
    expect(room.transferringUserIds.size).toBe(0);
  });

  it('propaga errores de negocio y marca como reintentables los transitorios, sin mover fichas', async () => {
    const { players, senderClient, run } = setup();
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValueOnce({ success: false, error: 'Saldo insuficiente', retryable: false });
    await run(valid);
    expect(lastReply(senderClient)).toEqual({ success: false, error: 'Saldo insuficiente', operationId: OP, retryable: false });

    vi.mocked(SupabaseService.transferFromTable).mockResolvedValueOnce({ success: false, retryable: true });
    await run(valid);
    expect(lastReply(senderClient)).toEqual({ success: false, error: 'Error en la transferencia', operationId: OP, retryable: true });

    vi.mocked(SupabaseService.transferFromTable).mockRejectedValueOnce(new Error('caída'));
    await run(valid);
    expect(lastReply(senderClient)).toMatchObject({ error: 'Error interno al procesar la transferencia', retryable: true });
    expect(players.get('s1')!.chips).toBe(500_000);
  });

  it('confirma aunque Redis no publique el aviso', async () => {
    const { senderClient, run } = setup();
    vi.mocked(SupabaseService.transferFromTable).mockResolvedValue({ success: true });
    vi.mocked(redis.publish).mockRejectedValueOnce(new Error('sin redis'));
    ledgerAfterTransfer(200_000);
    await run(valid);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lastReply(senderClient)).toMatchObject({ success: true, newBalance: 300_000 });
  });
});
