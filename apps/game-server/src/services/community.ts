import { randomUUID } from 'node:crypto';
import type { Namespace, Socket } from 'socket.io';
import { SupabaseService, type SocketIdentity } from './SupabaseService';
import { communitySeats, invitationTable, tableFriend, watchCommunityTables } from './community-tables';
import { answer, chatText, offer, publishSearch, recentMessages, saveMessage,
  withdrawSearch, withinLimit, type PublicMember } from './community-store';
import { enterVoice, leaveVoice } from './community-voice';

type Member = {
  userId: string;
  profile: PublicMember;
  search?: PublicMember;
  connections: Set<Socket>;
};
const unavailable = 'La comunidad no está disponible. Vuelve a intentarlo.';
const closed = 'La invitación venció o la mesa ya no está disponible.';

/** Un motor por entorno. Se cuenta una cuenta una sola vez, incluso en el relevo lobby → mesa. */
export function installCommunity(namespace: Namespace, scheduleExpiry: (socket: Socket) => boolean) {
  const members = new Map<string, Member>();
  let seats = communitySeats();
  const current = (socket: Socket) => socket.connected && socket.data.identity.exp * 1000 > Date.now();
  const outside = (socket: Socket) => current(socket) && !socket.data.waiting && !seats.reserved.has(socket.data.identity.userId);

  function stopVoice(socket: Socket) {
    socket.data.voiceGeneration = (socket.data.voiceGeneration ?? 0) + 1;
    socket.data.voiceRequest = null;
    const seat = socket.data.voice;
    if (!seat) return;
    socket.data.voice = null;
    void leaveVoice(socket.data.identity.userId, seat).catch(() => {});
  }

  function stopSearch(member: Member) {
    if (!member.search) return;
    void withdrawSearch(member.search.key).catch(() => {});
    member.search = undefined;
  }

  function broadcastPresence() {
    const online = new Set(seats.connected);
    const available: PublicMember[] = [];
    for (const member of members.values()) {
      const occupied = seats.reserved.has(member.userId);
      if (!occupied && [...member.connections].some(outside)) {
        online.add(member.userId);
        if (member.search) available.push(member.search);
      } else stopSearch(member);
    }
    for (const member of members.values()) {
      for (const socket of member.connections) {
        if (!current(socket)) continue;
        const blocked = !outside(socket);
        if (blocked) stopVoice(socket);
        socket.emit('presence', { online: online.size, seated: seats.connected.size, blocked,
          me: member.profile.key, searching: Boolean(member.search), searchKey: member.search?.key, available });
        if (!blocked && !socket.data.outside) {
          void recentMessages(Date.now()).then(messages => {
            if (outside(socket)) socket.emit('history', messages);
          }).catch(() => { if (outside(socket)) socket.emit('notice', unavailable); });
        }
        socket.data.outside = !blocked;
      }
    }
  }

  watchCommunityTables(() => {
    seats = communitySeats();
    broadcastPresence();
  });

  namespace.use(async (socket, next) => {
    const identity = socket.data.identity as SocketIdentity;
    if (identity?.role !== 'player') return next(new Error('unauthorized'));
    try {
      const profile = await SupabaseService.communityProfile(identity.userId, socket.handshake.auth.accessToken);
      if (!profile) return next(new Error('unauthorized'));
      socket.data.profile = profile;
      socket.data.waiting = socket.handshake.auth.waiting === true;
      next();
    } catch { next(new Error('unauthorized')); }
  });

  namespace.on('connection', socket => {
    if (!scheduleExpiry(socket)) return;
    const { userId } = socket.data.identity as SocketIdentity;
    const member: Member = members.get(userId) ?? {
      userId, profile: { ...socket.data.profile, key: randomUUID() }, connections: new Set<Socket>(),
    };
    members.set(userId, member);
    member.connections.add(socket);
    const notice = (text: string) => { if (current(socket)) socket.emit('notice', text); };
    const verify = () => SupabaseService.communityProfile(userId, socket.handshake.auth.accessToken);
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const profile = await verify();
        if (!current(socket) || !profile) return socket.disconnect();
        Object.assign(member.profile, profile);
        if (member.search && outside(socket)) await publishSearch(member.search);
      } catch { socket.disconnect(); }
      finally { checking = false; }
    }, 30_000);
    timer.unref();

    socket.on('disconnect', () => {
      clearInterval(timer);
      stopVoice(socket);
      member.connections.delete(socket);
      if (!member.connections.size) {
        stopSearch(member);
        members.delete(userId);
      }
      broadcastPresence();
    });

    function listen(event: string, limit: number, handle: (data: unknown) => Promise<void>) {
      socket.on(event, async (input: unknown) => {
        if (!current(socket)) return;
        const generation = socket.data.voiceGeneration;
        try {
          if (!await withinLimit(userId, socket.handshake.address, event, limit)) {
            notice('Demasiados intentos. Espera unos segundos.');
            return;
          }
          if (event === 'voice:join' && generation !== socket.data.voiceGeneration) return;
          if (current(socket)) await handle(input);
        } catch { notice(unavailable); }
      });
    }

    socket.on('directory', async (input: unknown, reply: unknown) => {
      if (typeof reply !== 'function' || !current(socket)) return;
      try {
        if (!input || typeof input !== 'object' || !await withinLimit(userId, socket.handshake.address, 'directory', 20)) {
          return reply(null);
        }
        let rows: Awaited<ReturnType<typeof SupabaseService.directoryPlayers>>;
        if ('roomId' in input && typeof input.roomId === 'string' && 'seat' in input && typeof input.seat === 'string') {
          const { roomId, seat } = input;
          const id = tableFriend(roomId, userId, seat);
          if (!id) return reply(null);
          rows = await SupabaseService.directoryPlayers(userId, { id });
          if (tableFriend(roomId, userId, seat) !== id) return reply(null);
        } else {
          if (!outside(socket) || !('query' in input) || typeof input.query !== 'string'
            || !/^[\p{L}\p{N}_ ]{0,48}$/u.test(input.query) || !('page' in input)
            || typeof input.page !== 'number' || !Number.isSafeInteger(input.page)
            || input.page < 0 || input.page > 100_000) return reply(null);
          rows = await SupabaseService.directoryPlayers(userId, { page: input.page, query: input.query.trim() });
          if (!outside(socket)) return reply(null);
        }
        if (!current(socket)) return;
        const players = rows.slice(0, 20).map(row => ({
          ...row, online: seats.connected.has(row.id) || [...(members.get(row.id)?.connections ?? [])].some(outside),
        }));
        reply({ players, more: rows.length > 20 });
      } catch { reply(null); }
    });

    listen('search', 6, async enabled => {
      if (!outside(socket) || typeof enabled !== 'boolean') return;
      if (enabled && !member.search) {
        const search = { ...member.profile, key: randomUUID() };
        member.search = search;
        try { await publishSearch(search); }
        catch (error) {
          if (member.search === search) stopSearch(member);
          throw error;
        }
        if (!outside(socket) || member.search !== search) return;
      } else if (!enabled) stopSearch(member);
      broadcastPresence();
    });

    listen('say', 5, async input => {
      const text = chatText(input);
      if (!outside(socket) || !text) return notice('Escribe entre 1 y 300 caracteres.');
      const message = await saveMessage(member.profile, text, Date.now());
      for (const reader of members.values()) {
        for (const client of reader.connections) if (outside(client)) client.emit('message', message);
      }
    });

    listen('invite', 5, async input => {
      if (!input || typeof input !== 'object' || !('roomId' in input) || !('key' in input)
          || typeof input.roomId !== 'string' || typeof input.key !== 'string') return;
      const table = invitationTable(input.roomId, userId);
      if (!table) return notice('Solo puedes invitar desde una mesa en espera con puestos libres.');
      const guest = [...members.values()].find(m => m.search?.key === input.key);
      const search = guest?.search;
      if (!guest || !search || guest === member) return notice('Ese jugador ya no busca mesa.');
      const invitation = { ...table, host: userId, from: member.profile.name,
        id: randomUUID(), expires: Date.now() + 60_000 };
      if (!await offer(search, invitation)) return notice('El jugador ya tiene una invitación o dejó de buscar.');
      const live = invitationTable(input.roomId, userId);
      if (!current(socket) || guest.search !== search || !live || invitation.expires <= Date.now()
          || live.entry !== invitation.entry || live.pique !== invitation.pique) {
        // Liberar únicamente la oferta obsoleta, nunca la que pudo sustituirla.
        await answer(search.key, invitation.id);
        return notice(closed);
      }
      for (const client of guest.connections) {
        if (outside(client)) client.emit('invitation', { ...table, from: invitation.from,
          id: invitation.id, expires: invitation.expires });
      }
      notice('Invitación enviada a ' + guest.profile.name + '.');
    });

    listen('answer', 5, async input => {
      if (!outside(socket) || !member.search || !input || typeof input !== 'object'
          || !('id' in input) || typeof input.id !== 'string' || input.id.length !== 36
          || !('accept' in input) || typeof input.accept !== 'boolean') return;
      const search = member.search;
      const invite = await answer(search.key, input.id);
      if (!invite) return notice(closed);
      if (!outside(socket) || member.search !== search) return;
      for (const client of member.connections) if (outside(client)) client.emit('answered', invite.id);
      if (!input.accept) return;
      const [profile, balance] = await Promise.all([verify(), SupabaseService.getWalletBalance(userId)]);
      const table = invitationTable(invite.roomId, invite.host);
      if (!profile || !outside(socket) || member.search !== search || !table || invite.expires <= Date.now()
          || table.entry !== invite.entry || table.pique !== invite.pique) return notice(closed);
      if (balance === null || !Number.isSafeInteger(balance) || balance < table.entry) {
        return notice('No se pudo confirmar saldo suficiente para esta mesa.');
      }
      socket.emit('join', { roomId: table.roomId, entry: table.entry });
    });

    socket.on('voice:leave', () => stopVoice(socket));
    listen('voice:join', 4, async () => {
      if (!outside(socket) || socket.data.voiceRequest || socket.data.voice) return;
      const request = Symbol();
      socket.data.voiceRequest = request;
      const active = () => outside(socket) && socket.data.voiceRequest === request;
      try {
        const grant = await enterVoice(userId, member.profile, active);
        if (!grant) return notice('Voz no disponible o abierta en otra pestaña.');
        if (!active()) return void leaveVoice(userId, grant.seat).catch(() => {});
        socket.data.voice = grant.seat;
        socket.emit('voice:ready', { token: grant.token, url: grant.url });
      } finally {
        if (active()) socket.data.voiceRequest = null;
      }
    });

    broadcastPresence();
  });
}
