import { onTestFinished } from 'vitest';
import type { ColyseusTestServer } from '@colyseus/testing';
import { createServer } from 'node:net';
import type { MesaRoom } from '../MesaRoom';
import type { Player } from '../../schemas/GameState';

interface CreateMesaTestContextOptions {
  tableId: string;
  playerCount?: number;
  chips?: number;
}

export async function createMesaTestContext(
  colyseus: ColyseusTestServer,
  options: CreateMesaTestContextOptions,
) {
  const {
    tableId,
    playerCount = 3,
    chips = 10_000_000,
  } = options;

  const room = await colyseus.createRoom<any>('mesa_primera', { tableId });
  const clients = [];

  for (let index = 0; index < playerCount; index += 1) {
    const client = await colyseus.connectTo(room, {
      userId: `test-user-${index + 1}`,
      username: `Player${index + 1}`,
      avatarUrl: '',
      chips,
    });
    clients.push(client);
  }

  await waitForStatePropagation();

  const ids = Array.from(room.state.players.keys()) as string[];
  const players = ids.map((id) => room.state.players.get(id)!);
  const internalRoom = colyseus.getRoomById(room.roomId) as any;

  // Colyseus conserva las salas hasta afterAll. Un turno de una prueba
  // anterior no debe disparar pagos durante el caso siguiente.
  onTestFinished(() => internalRoom.clock.clear());

  return {
    room,
    internalRoom,
    clients,
    ids,
    players,
  };
}

export async function waitForStatePropagation(delayMs: number = 100) {
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** Para fixtures de liquidación: las fichas iniciales ya representan el saldo tras apostar. */
export function seedMainPot(room: MesaRoom, players: readonly Player[], contributions: readonly number[]): void {
  if (players.length !== contributions.length) throw new Error('Fixture de aportes incompleto');
  players.forEach((player, i) => { player.totalMainBet = contributions[i]; });
  room.state.pot = contributions.reduce((sum, amount) => sum + amount, 0);
}

export async function getAvailableTestPort() {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') {
          resolve(address.port);
          return;
        }

        reject(new Error('No se pudo reservar un puerto libre para Colyseus testing'));
      });
    });
  });
}

// Los casos que montan PIQUE sin pasar por startGame necesitan una sesión ya creada.
export function seedPiqueSession(room: {recoveryGameSessionReady: boolean; recoveryRosterUserIds: string[]; getPlayers(): {isWaiting:boolean; supabaseUserId:string}[]}) {
  room.recoveryGameSessionReady = true;
  room.recoveryRosterUserIds = room.getPlayers().filter(p => !p.isWaiting).map(p => p.supabaseUserId);
}

/**
 * Simula un aporte de pique ya confirmado por el ledger en la ronda actual
 * (lo que hace PlayerActionCommand tras `recordBet`). Sin aporte registrado,
 * el motor no devuelve ni cobra banda: pasa a revisión financiera.
 */
export function seedPiqueBet(internalRoom: any, sessionId: string, amount: number) {
  seedPiqueSession(internalRoom);
  internalRoom.state.phase = 'PIQUE';
  if (internalRoom.piqueRoundNo < 1) internalRoom.piqueRoundNo = 1;
  internalRoom.piqueContributions.set(sessionId, amount);
  internalRoom.state.piquePot = amount;
}
