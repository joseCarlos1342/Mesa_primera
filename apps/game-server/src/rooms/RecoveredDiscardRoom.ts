import {Room, type Client} from 'colyseus';
import type {CrashRecoveryService} from '../services/CrashRecoveryService';
import type {RecoverySuccessorInput} from '../services/RecoverySuccessor';
import {SupabaseService} from '../services/SupabaseService';

type Origin = Pick<RecoverySuccessorInput,'gameId'|'sourceFence'|'checkpointVersion'>;
type Service = Pick<CrashRecoveryService,'loadSuccessorDiscard'|'applyRecoveredDiscard'>;
interface Seat {client:Client; version:number; read:number}
interface Discard {operationId:string; cards:string[]}

function isDiscard(message:unknown): message is Discard {
  if (!message || typeof message !== 'object') return false;
  const {operationId,cards} = message as Partial<Discard>;
  return typeof operationId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(operationId)
    && Array.isArray(cards) && cards.length <= 4 && new Set(cards).size === cards.length
    && cards.every(card => typeof card === 'string' && /^0?[1-7]-[OCEB]$/.test(card));
}

/** Fábrica interna; no registrar en el matchmaking público. No inicia timers de juego ni reparte. */
export function createRecoveredDiscardRoom(service:Service, {gameId,sourceFence,checkpointVersion}:Origin) {
  return class RecoveredDiscardRoom extends Room {
    private seats = new Map<string,Seat>();
    private roster = new Set<string>();

    private origin() { return {gameId,sourceFence,checkpointVersion,roomId:this.roomId}; }

    async onCreate() {
      await this.setPrivate(true);
      const capture = await service.loadSuccessorDiscard(this.origin());
      if (!capture) throw new Error('Descarte no disponible');
      // Un intento fallido o una sala vacía no destruyen la ventana de reingreso.
      // Este límite de vida no renueva el permiso más corto de PostgreSQL.
      this.autoDispose = false;
      this.clock.setTimeout(() => { void this.disconnect(); },60_000);
      this.roster = new Set(capture.privateState.rosterUserIds);
      this.maxClients = this.roster.size;
      this.onMessage('request-resync', client => this.sync(client));
      this.onMessage('discard', (client, message:unknown) => this.discard(client,message));
    }

    async onAuth(_client:Client, options:{userId?:unknown;accessToken?:unknown}) {
      const identity = await SupabaseService.getSocketIdentity(options?.accessToken);
      if (identity?.role !== 'player' || identity.userId !== options?.userId || !this.roster.has(identity.userId) ||
          (await SupabaseService.checkTableAccess(identity.userId)).blocked) throw new Error('Acceso no disponible');
      return identity.userId;
    }

    async onJoin(client:Client, _options:unknown, userId:string) {
      if (this.seats.has(userId)) throw new Error('Asiento ocupado');
      this.seats.set(userId,{client,version:0,read:0});
      if (!await this.sync(client)) throw new Error('Descarte no disponible');
    }

    onLeave(client:Client) {
      if (this.seats.get(client.auth)?.client === client) this.seats.delete(client.auth);
    }

    private live(client:Client) {
      return this.seats.get(client.auth)?.client === client && this.clients.includes(client)
        && 'readyState' in client.ref && client.ref.readyState === WebSocket.OPEN;
    }

    private async sync(client:Client) {
      const seat = this.seats.get(client.auth);
      if (!seat || !this.live(client)) return false;
      const read = ++seat.read;
      try {
        const capture = await service.loadSuccessorDiscard(this.origin());
        const player = capture?.privateState.players.find(p => p.serverState.supabaseUserId === client.auth);
        if (!capture || !player) throw new Error();
        if (!this.live(client) || read !== seat.read) return false;
        if (capture.checkpointVersion >= seat.version) {
          seat.version = capture.checkpointVersion;
          client.send('private-cards', player.serverState.cards.split(',').filter(Boolean));
        }
        return true;
      } catch {
        if (this.live(client) && read === seat.read) client.send('recovery-unavailable',{});
        return false;
      }
    }

    private async discard(client:Client, message:unknown) {
      if (!this.live(client)) return;
      // Capturar el roster de transportes antes del primer await, nunca del mensaje ni de un snapshot.
      const connected = [...this.seats].filter(([,s]) => s.version > 0 && this.live(s.client)).map(([id]) => id);
      if (!isDiscard(message) || !connected.includes(client.auth)) {
        client.send('discard-result',{accepted:false});
        return;
      }
      const {operationId,cards} = message;
      try {
        const accepted = await service.applyRecoveredDiscard({gameId,roomId:this.roomId,sourceFence,baseVersion:checkpointVersion,
          actorId:client.auth,operationId,cards,connected});
        if (!this.live(client)) return;
        client.send('discard-result',accepted ? {accepted:true,operationId} : {accepted:false});
        if (accepted) await this.sync(client);
      } catch {
        if (this.live(client)) client.send('recovery-unavailable',{});
      }
    }
  };
}
