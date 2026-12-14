'use client';

import { useCallback, useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/client';

type Emit = (event: string, payload: unknown) => void;

export function useSupportSocket(
  ownerId: string | undefined,
  listen: (socket: Socket) => void | (() => void),
  ticketId?: string | null,
) {
  const channel = useRef<{ ownerId: string; emit: Emit } | null>(null);
  const currentSocket = useRef<Socket | null>(null);
  const bind = useRef<(socket: Socket) => void>(() => {});
  const unbind = useRef<(() => void) | null>(null);

  // Cambiar de consulta no debe desconectar al emisor mientras el motor autoriza un aviso.
  useEffect(() => {
    bind.current = socket => {
      const join = () => { if (ticketId) socket.emit('support:join', ticketId); };
      socket.on('connect', join);
      const cleanup = listen(socket);
      if (socket.connected) join();
      unbind.current = () => {
        unbind.current = null;
        cleanup?.();
        if (ticketId) socket.emit('support:leave', ticketId);
        socket.removeAllListeners();
      };
    };
    if (currentSocket.current) bind.current(currentSocket.current);
    return () => unbind.current?.();
  }, [listen, ticketId]);

  useEffect(() => {
    if (!ownerId) return;
    let disposed = false;
    let token: string | undefined;
    let initializing = true;
    const pending: Array<[string, unknown]> = [];
    channel.current = {
      ownerId,
      emit(event, payload) {
        const socket = currentSocket.current;
        if (socket) socket.emit(event, payload);
        else if (initializing) pending.push([event, payload]);
      },
    };

    function disconnect() {
      const socket = currentSocket.current;
      if (!socket) return;
      unbind.current?.();
      socket.disconnect();
      currentSocket.current = null;
      token = undefined;
    }

    // INITIAL_SESSION evita que un getSession tardío restaure un token anterior.
    const { data: { subscription } } = createClient().auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (disposed) return;
      initializing = false;
      if (event === 'SIGNED_OUT' || !session?.access_token || session.user.id !== ownerId) {
        pending.length = 0;
        disconnect();
        return;
      }
      if (token === session.access_token) return;
      disconnect();
      token = session.access_token;
      const url = window.__MESA_PRIMERA_RUNTIME_ENV__?.NEXT_PUBLIC_SOCKET_URL || process.env.NEXT_PUBLIC_SOCKET_URL
        || `${window.location.protocol}//${window.location.hostname}:2568`;
      const current = io(`${url}/support`, { auth: { accessToken: token }, withCredentials: true });
      currentSocket.current = current;
      bind.current(current);
      for (const [name, payload] of pending.splice(0)) current.emit(name, payload);
    });

    return () => {
      disposed = true;
      subscription.unsubscribe();
      channel.current = null;
      disconnect();
    };
  }, [ownerId]);

  return useCallback<Emit>((event, payload) => {
    if (ownerId && channel.current?.ownerId === ownerId) channel.current.emit(event, payload);
  }, [ownerId]);
}
