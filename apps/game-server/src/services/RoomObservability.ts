import type { MesaRoom } from '../rooms/MesaRoom';

const counts = {
  room_created: 0, room_disposed: 0, reconnect_success: 0, reconnect_timeout: 0,
};

// No aceptar opciones de conexión, identificadores personales ni eventos de la mano.
export function recordRoomEvent(room: MesaRoom, event: keyof typeof counts) {
  counts[event]++;
  console.info(JSON.stringify({
    ts: new Date().toISOString(), level: 'info', event, roomId: room.roomId, phase: room.state.phase,
  }));
}

export function roomMetrics() {
  return { ...counts };
}
