import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    getExternalWalletMovements: vi.fn(), getPlayerDevices: vi.fn(),
    renewTableSeats: vi.fn().mockResolvedValue(true),
    releaseTableSeats: vi.fn().mockResolvedValue(true),
  },
}));

const subscriber = new EventEmitter() as EventEmitter & { subscribe: ReturnType<typeof vi.fn> };
vi.mock('../../../services/redis', () => ({
  createRedisSubscriber: vi.fn(() => {
    subscriber.removeAllListeners();
    subscriber.subscribe = vi.fn().mockResolvedValue(undefined);
    return subscriber;
  }),
}));

import { AlertService } from '../../../services/AlertService';
import { SupabaseService } from '../../../services/SupabaseService';
import {
  WALLET_CREDIT_CHANNEL,
  clearWalletCursor,
  handleWalletCreditMessage,
  hasWalletCursor,
  hasPendingWalletSync,
  setWalletCursor,
  syncAllSeatedWallets,
  syncPlayerWallet,
} from '../WalletSync';
import {
  TABLE_SEAT_HEARTBEAT_MS,
  heartbeatTableSeats,
  trackBetaSeat, verifyBetaSeats,
  releaseAllTableSeats,
  releaseTableSeat,
  startTableSeatHeartbeat,
} from '../TableSeats';
import { createRedisSubscriber } from '../../../services/redis';
import { handleSessionKick, setupSessionKickListener, BetaSessionGuard } from '../../../services/SessionEnforcer';

const USER_A = '00000000-0000-4000-8000-00000000000a';
const USER_B = '00000000-0000-4000-8000-00000000000b';

type FakePlayer = { nickname: string; supabaseUserId: string; chips: number; deviceId?: string };

function makeRoom(players: Record<string, FakePlayer>, phase = 'LOBBY') {
  const send = vi.fn();
  const room = {
    roomId: 'sala-1',
    state: { phase, players: new Map(Object.entries(players)) },
    clientMap: new Map(Object.keys(players).map((id) => [id, { sessionId:id, send }])),
    spectators: new Set<string>(),
    clients: [],
    clock: { setInterval: vi.fn() },
  };
  return { room: room as any, send };
}

const movements = vi.mocked(SupabaseService.getExternalWalletMovements);

describe('WalletSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('suma una recarga en plena mano y avisa al cliente', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 } }, 'APUESTA_4_CARTAS');
    setWalletCursor(room, USER_A, 10);
    movements.mockResolvedValueOnce([{ sequence: 11, type: 'deposit', direction: 'credit', amount_cents: 5_000_000 }]);

    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(5_000_000);

    expect(movements).toHaveBeenCalledWith(USER_A, 10);
    expect(room.state.players.get('s1').chips).toBe(5_000_000);
    expect(send).toHaveBeenCalledWith('wallet-updated', { deltaCents: 5_000_000, chips: 5_000_000 });
  });

  it('mantiene la recarga y reevalúa el asiento aunque falle el envío al socket', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 } });
    room.onPlayerChipsChanged = vi.fn();
    setWalletCursor(room, USER_A, 10);
    movements.mockResolvedValue([{ sequence: 11, type: 'deposit', direction: 'credit', amount_cents: 250 }]);
    send.mockImplementationOnce(() => { throw new Error('socket cerrado'); });

    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(250);
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    expect(movements).toHaveBeenLastCalledWith(USER_A, 11);
    expect(room.state.players.get('s1').chips).toBe(250);
    expect(room.onPlayerChipsChanged).toHaveBeenCalledExactlyOnceWith('s1');
    expect(send).toHaveBeenCalledExactlyOnceWith('wallet-updated', { deltaCents: 250, chips: 250 });
    expect(hasPendingWalletSync(room)).toBe(false);
  });

  it('el rechazo asíncrono al actualizar el asiento no invalida una recarga confirmada', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 50 } });
    room.onPlayerChipsChanged = vi.fn().mockRejectedValue(new Error('sala cerrada'));
    setWalletCursor(room, USER_A, 20);
    movements.mockResolvedValue([{ sequence: 21, type: 'deposit', direction: 'credit', amount_cents: 35 }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(35);
      expect(warn).toHaveBeenCalledWith('[WalletSync] No se pudo reevaluar el asiento.');
      await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
      expect(movements).toHaveBeenLastCalledWith(USER_A, 21);
      expect(send).toHaveBeenCalledExactlyOnceWith('wallet-updated', { deltaCents: 35, chips: 85 });
    } finally {
      warn.mockRestore();
    }
  });

  it('cancela una lectura en cola si el jugador sale antes de consultar el ledger', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 25 } });
    setWalletCursor(room, USER_A, 20);
    const pending = syncPlayerWallet(room, USER_A);
    expect(hasPendingWalletSync(room)).toBe(true);
    clearWalletCursor(room, USER_A);
    await expect(pending).resolves.toBe(0);
    expect(hasPendingWalletSync(room)).toBe(false);
    expect(movements).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(room.state.players.get('s1').chips).toBe(25);
  });

  it('reserva el lote completo si una liquidación de pique depende del mismo titular', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 100 } });
    setWalletCursor(room, USER_A, 10);
    room.financialReviewLocked = true;
    room.pendingPiqueSettlement = {};
    room.hasPendingPiqueSettlementForUser = vi.fn(() => true);
    movements.mockResolvedValue([
      { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: 70 },
      { sequence: 12, type: 'adjustment', direction: 'debit', amount_cents: 30 },
    ]);
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    expect(room.hasPendingPiqueSettlementForUser).toHaveBeenCalledExactlyOnceWith(USER_A);
    expect(room.state.players.get('s1').chips).toBe(100);
    expect(send).not.toHaveBeenCalled();
    room.pendingPiqueSettlement = undefined;
    room.financialReviewLocked = false;
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(40);
    expect(movements.mock.calls).toEqual([[USER_A, 10], [USER_A, 10]]);
    expect(room.state.players.get('s1').chips).toBe(140);
  });

  it('conserva el cursor y bloquea una sola vez si un ajuste compite con el crédito de apuesta', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 25 } });
    room.currentGameId = 'partida-1';
    room.hasPendingApuesta4Credit = vi.fn(() => true);
    room.lockForFinancialReview = vi.fn(() => { room.financialReviewLocked = true; });
    const alert = vi.spyOn(AlertService, 'recoveryManualReview').mockRejectedValue(new Error('sin red'));
    try {
      setWalletCursor(room, USER_A, 20);
      movements.mockResolvedValue([{ sequence: 21, type: 'adjustment', direction: 'debit', amount_cents: 35 }]);
      await expect(Promise.all([syncPlayerWallet(room, USER_A), syncPlayerWallet(room, USER_A)])).resolves.toEqual([0, 0]);
      expect(movements.mock.calls).toEqual([[USER_A, 20], [USER_A, 20]]);
      expect(room.lockForFinancialReview).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledExactlyOnceWith('partida-1', 'sala-1');
      expect(room.state.players.get('s1').chips).toBe(25);
      expect(send).not.toHaveBeenCalled();
    } finally {
      alert.mockRestore();
    }
  });

  it('libera la cola y vuelve a leer el mismo cursor si la verificación del crédito falla', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 50 } });
    room.hasPendingApuesta4Credit = vi.fn(() => false).mockImplementationOnce(() => { throw new Error('crédito desconocido'); });
    setWalletCursor(room, USER_A, 20);
    movements.mockResolvedValue([{ sequence: 21, type: 'deposit', direction: 'credit', amount_cents: 35 }]);

    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    expect(room.state.players.get('s1').chips).toBe(50);
    expect(send).not.toHaveBeenCalled();
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(35);
    expect(movements.mock.calls).toEqual([[USER_A, 20], [USER_A, 20]]);
    expect(room.state.players.get('s1').chips).toBe(85);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('no aplica dos veces la misma fila del ledger', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 100 } });
    setWalletCursor(room, USER_A, 10);
    const row = { sequence: 11, type: 'deposit', direction: 'credit' as const, amount_cents: 1_000 };
    movements.mockResolvedValue([row]);

    await Promise.all([syncPlayerWallet(room, USER_A), syncPlayerWallet(room, USER_A)]);
    await syncPlayerWallet(room, USER_A);

    expect(room.state.players.get('s1').chips).toBe(1_100);
    expect(movements).toHaveBeenLastCalledWith(USER_A, 11);
  });

  it('aplica débitos y créditos de transferencias una sola vez, aunque el aviso se repita', async () => {
    const { room } = makeRoom({
      s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 500_000 },
      s2: { nickname: 'Beto', supabaseUserId: USER_B, chips: 100_000 },
    });
    setWalletCursor(room, USER_A, 10);
    setWalletCursor(room, USER_B, 20);
    movements.mockImplementation(async (userId: string, after: number) => (userId === USER_A
      ? [{ sequence: 11, type: 'transfer', direction: 'debit' as const, amount_cents: 200_000 }]
      : [{ sequence: 21, type: 'transfer', direction: 'credit' as const, amount_cents: 200_000 }])
      .filter((row) => row.sequence > after));

    await Promise.all([syncPlayerWallet(room, USER_A), syncPlayerWallet(room, USER_A)]);
    handleWalletCreditMessage(room, JSON.stringify({ userId: USER_B }));
    handleWalletCreditMessage(room, JSON.stringify({ userId: USER_B }));
    await syncPlayerWallet(room, USER_B);

    expect(room.state.players.get('s1').chips).toBe(300_000);
    expect(room.state.players.get('s2').chips).toBe(300_000);
    movements.mockReset();
  });

  it('aplica ajustes negativos sin dejar fichas por debajo de cero', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 300 } });
    setWalletCursor(room, USER_A, 1);
    movements.mockResolvedValueOnce([
      { sequence: 2, type: 'adjustment', direction: 'debit', amount_cents: 500 },
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(-300);

    expect(room.state.players.get('s1').chips).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ignora tipos que la sala ya contabiliza y filas viejas o inválidas', async () => {
    const { room, send } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 100 } });
    setWalletCursor(room, USER_A, 5);
    movements.mockResolvedValueOnce([
      { sequence: 4, type: 'deposit', direction: 'credit', amount_cents: 999 },
      { sequence: 6, type: 'bet', direction: 'debit', amount_cents: 50 },
      { sequence: 7, type: 'deposit', direction: 'credit', amount_cents: 0 },
    ]);

    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    expect(room.state.players.get('s1').chips).toBe(100);
    expect(send).not.toHaveBeenCalled();
  });

  it('no consulta el ledger sin cursor y no aplica si el jugador ya salió', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 100 } });
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    expect(movements).not.toHaveBeenCalled();
    await expect(syncPlayerWallet(room, '')).resolves.toBe(0);

    setWalletCursor(room, USER_A, 1);
    expect(hasWalletCursor(room, USER_A)).toBe(true);
    movements.mockImplementationOnce(async () => {
      room.state.players.delete('s1');
      return [{ sequence: 2, type: 'deposit', direction: 'credit', amount_cents: 10 }];
    });
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);

    clearWalletCursor(room, USER_A);
    clearWalletCursor(room, '');
    expect(hasWalletCursor(room, USER_A)).toBe(false);
  });

  it('respeta un cursor reiniciado durante la consulta y tolera errores del ledger', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 100 } });
    setWalletCursor(room, USER_A, 1);
    movements.mockImplementationOnce(async () => {
      setWalletCursor(room, USER_A, 3);
      return [{ sequence: 2, type: 'deposit', direction: 'credit', amount_cents: 10 }];
    });
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);

    movements.mockImplementationOnce(async () => {
      clearWalletCursor(room, USER_A);
      return [{ sequence: 4, type: 'deposit', direction: 'credit', amount_cents: 10 }];
    });
    setWalletCursor(room, USER_A, 3);
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);

    setWalletCursor(room, USER_A, 3);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    movements.mockRejectedValueOnce(new Error('ledger caído'));
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    movements.mockResolvedValueOnce(null);
    await expect(syncPlayerWallet(room, USER_A)).resolves.toBe(0);
    warn.mockRestore();

    setWalletCursor(room, USER_A, -1);
    setWalletCursor(room, '', 1);
    expect(room.state.players.get('s1').chips).toBe(100);
  });

  it('sincroniza a todos los jugadores identificados', async () => {
    const { room } = makeRoom({
      s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 },
      s2: { nickname: 'Beto', supabaseUserId: USER_B, chips: 0 },
      s3: { nickname: 'Anon', supabaseUserId: '', chips: 0 },
    });
    setWalletCursor(room, USER_A, 0);
    setWalletCursor(room, USER_B, 0);
    movements.mockResolvedValue([{ sequence: 1, type: 'deposit', direction: 'credit', amount_cents: 200 }]);

    await syncAllSeatedWallets(room);

    expect(movements).toHaveBeenCalledTimes(2);
    expect(room.state.players.get('s1').chips).toBe(200);
    expect(room.state.players.get('s2').chips).toBe(200);
  });

  it('el aviso de Redis solo dispara la sincronización de usuarios de esta sala', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 } });
    setWalletCursor(room, USER_A, 0);
    movements.mockResolvedValue([{ sequence: 1, type: 'deposit', direction: 'credit', amount_cents: 700 }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    handleWalletCreditMessage(room, 'no-json{');
    handleWalletCreditMessage(room, JSON.stringify({ userId: 'no-es-uuid' }));
    handleWalletCreditMessage(room, JSON.stringify({ userId: USER_B }));
    expect(movements).not.toHaveBeenCalled();

    handleWalletCreditMessage(room, JSON.stringify({ userId: USER_A, amountCents: 999_999_999 }));
    await syncPlayerWallet(room, USER_A);

    expect(room.state.players.get('s1').chips).toBe(700);
    warn.mockRestore();
  });
});

describe('SessionEnforcer + wallet_credit', () => {
  it('un fallo al crear el canal no expulsa a jugadores ni pierde su saldo', () => {
    const {room,send}=makeRoom({s1:{nickname:'Ana',supabaseUserId:USER_A,chips:500,deviceId:'d1'}});
    const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try {
      vi.mocked(createRedisSubscriber).mockImplementationOnce(()=>{throw Error('sin Redis')});
      setupSessionKickListener(room);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(room.state.players.get('s1').chips).toBe(500);
      expect(send).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('la baja de una sesión sin transporte no se entrega a otra cuenta', () => {
    const {room,send}=makeRoom({
      s1:{nickname:'Ana',supabaseUserId:USER_A,chips:500,deviceId:'d1'},
      s2:{nickname:'Luz',supabaseUserId:USER_B,chips:300,deviceId:'d2'},
    });
    room.clientMap.delete('s1');
    handleSessionKick(room,USER_A,'d3');
    expect(send).not.toHaveBeenCalled();
    expect(room.state.players.get('s2').chips).toBe(300);
  });

  it('Beta deniega la restauración sin dispositivo ni confirmación de perfil', async () => {
    const {room,send}=makeRoom({s1:{nickname:'Ana',supabaseUserId:USER_A,chips:500}});
    const restore=vi.fn();
    const guard=room.sessions=new BetaSessionGuard(room,restore);
    const old={sessionId:'s1',ref:{readyState:WebSocket.OPEN}};
    const devices=vi.mocked(SupabaseService.getPlayerDevices);
    devices.mockReset();
    await expect(guard.canRestore(old as never)).resolves.toBe(false);
    expect(guard.wasRefused(old as never)).toBe(true);
    const actor=room.state.players.get('s1');
    Object.assign(actor,{deviceId:'d1',connected:true});
    handleSessionKick(room,USER_A,undefined as never);
    await guard.reconcile(USER_B);
    expect(devices).not.toHaveBeenCalled();
    devices.mockResolvedValueOnce(null);
    await expect(guard.canRestore({...old} as never)).resolves.toBe(false);
    expect(guard.isUnavailable(actor)).toBe(true);
    expect(restore).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const leave=vi.fn();
    room.clientMap.set('s1',{send,leave});
    devices.mockResolvedValueOnce(new Map([[USER_A,'nuevo']]));
    await guard.reconcile();
    await guard.reconcile();
    expect(devices).toHaveBeenCalledTimes(2);
    expect(leave).toHaveBeenCalledExactlyOnceWith(4001,'Session replaced');
  });

  it('suscribe ambos canales y no confunde un aviso de saldo con un kick', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0, deviceId: 'dev-1' } });
    setupSessionKickListener(room);
    expect(subscriber.subscribe).toHaveBeenCalledWith('session_kick', WALLET_CREDIT_CHANNEL);

    setWalletCursor(room, USER_A, 0);
    movements.mockResolvedValue([{ sequence: 1, type: 'deposit', direction: 'credit', amount_cents: 50 }]);
    subscriber.emit('message', WALLET_CREDIT_CHANNEL, JSON.stringify({ userId: USER_A }));
    subscriber.emit('message', 'otro-canal', JSON.stringify({ userId: USER_A, deviceId: 'dev-2' }));
    await syncPlayerWallet(room, USER_A);

    const client = room.clientMap.get('s1');
    expect(client.send).not.toHaveBeenCalledWith('ForceLogout', expect.anything());
    expect(room.state.players.get('s1').chips).toBe(50);
  });
});

describe('TableSeats', () => {
  beforeEach(() => vi.clearAllMocks());

  it('CR beta: no renueva el grupo si falta la reserva de un jugador sentado', async () => {
    const { room } = makeRoom({
      s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 },
      s2: { nickname: 'Beto', supabaseUserId: USER_B, chips: 0 },
    });
    trackBetaSeat(room, USER_A, 'reserva');
    await expect(verifyBetaSeats(room)).resolves.toBe(false);
    expect(SupabaseService.renewTableSeats).not.toHaveBeenCalled();
  });

  it('registra, renueva y libera asientos de la sala', async () => {
    const { room } = makeRoom({
      s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 },
      s2: { nickname: 'Anon', supabaseUserId: '', chips: 0 },
    });

    trackBetaSeat(room, USER_A, 'lease');
    expect(await verifyBetaSeats(room)).toBe(true);
    expect(SupabaseService.renewTableSeats).toHaveBeenCalledExactlyOnceWith('sala-1', [USER_A]);

    await heartbeatTableSeats(room);
    expect(SupabaseService.renewTableSeats).toHaveBeenLastCalledWith('sala-1', [USER_A]);

    // Sigue sentado con otra sesión: no se libera.
    await releaseTableSeat(room, USER_A);
    expect(SupabaseService.releaseTableSeats).not.toHaveBeenCalled();

    room.state.players.delete('s1');
    await releaseTableSeat(room, USER_A);
    await releaseTableSeat(room, '');
    expect(SupabaseService.releaseTableSeats).toHaveBeenCalledWith('sala-1', [USER_A], 'lease');

    await heartbeatTableSeats(room);
    expect(SupabaseService.renewTableSeats).toHaveBeenCalledTimes(2);

    await releaseAllTableSeats(room);
    expect(SupabaseService.releaseTableSeats).toHaveBeenLastCalledWith('sala-1');
  });

  it('programa el heartbeat cada 30 s y no propaga errores de la base', async () => {
    const { room } = makeRoom({ s1: { nickname: 'Ana', supabaseUserId: USER_A, chips: 0 } });
    startTableSeatHeartbeat(room);
    expect(room.clock.setInterval).toHaveBeenCalledWith(expect.any(Function), TABLE_SEAT_HEARTBEAT_MS);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(SupabaseService.renewTableSeats).mockRejectedValueOnce(new Error('db caída'));
    const tick = room.clock.setInterval.mock.calls[0][0] as () => void;
    tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalledWith('[TableSeats] heartbeat falló.');
    warn.mockRestore();
  });
});
