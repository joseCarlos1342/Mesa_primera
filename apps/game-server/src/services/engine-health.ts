import type { RequestHandler } from 'express';
import { matchMaker } from 'colyseus';
import { isDraining, isEngineReady } from '../runtime-state';
import { betaWebOrigin } from './beta-integrations';
import { roomMetrics } from './RoomObservability';
import { getRecoveryHealth, recoveryMetrics } from './RecoveryObservability';

function deploymentVersion() {
  if (process.env.MESA_BETA_TARGET !== 'beta1-demo') return 'local';
  const version = process.env.MESA_ENGINE_VERSION;
  return version && /^[a-f0-9]{40}$/.test(version) ? version : null;
}

export const liveness: RequestHandler = (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ status: 'alive', version: deploymentVersion() });
};

export const readiness: RequestHandler = async (_req, res) => {
  let activeRooms = 0, activePlayers = 0, activeGames = 0;
  let roomCountersReliable = false;
  try {
    const rooms = await matchMaker.query({ name: 'mesa' });
    activeRooms = rooms.length;
    for (const room of rooms) {
      const { activePlayers: players, totalReservedSeats: seats } = room.metadata ?? {};
      if (!Number.isSafeInteger(players) || !Number.isSafeInteger(seats) || players < 0 || seats < players || seats > 7) {
        throw new Error('Contadores de mesa inválidos');
      }
      activePlayers += players;
      // La ventana de reconexión de 60 s también impide recrear el contenedor.
      if (seats > 0) activeGames++;
    }
    roomCountersReliable = true;
  } catch {
    // El deploy solo acepta contadores completos. No registrar la respuesta del driver.
    console.warn(JSON.stringify({ event: 'room_counters_failed', errCode: 'unavailable' }));
  }
  const draining = isDraining();
  const recovery = getRecoveryHealth();
  const version = deploymentVersion();
  const configured = process.env.MESA_BETA_TARGET !== 'beta1-demo' || Boolean(version && betaWebOrigin());
  const ready = configured && isEngineReady() && !draining && roomCountersReliable && recovery.status === 'ok';
  res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({
    status: draining ? 'draining' : ready ? 'ok' : 'unavailable',
    version, timestamp: new Date().toISOString(), draining,
    activeRooms, activePlayers, activeGames, roomCountersReliable, roomMetrics: roomMetrics(),
    recovery: { ...recovery, metrics: recoveryMetrics.snapshot() },
  });
};
