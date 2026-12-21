'use client';

import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import type { SocketBroadcastEvent } from '@/lib/broadcast';
import { createClient } from '@/utils/supabase/client';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

export function playerSocketEndpoint(channel: 'notifications' | 'community') {
  const configured = window.__MESA_PRIMERA_RUNTIME_ENV__?.NEXT_PUBLIC_SOCKET_URL?.trim()
    || process.env.NEXT_PUBLIC_SOCKET_URL?.trim();
  try {
    const endpoint = new URL(configured || `${window.location.protocol}//${window.location.hostname}:2568`);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
    if (!configured && !local) return null;
    if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) return null;
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    return `${endpoint.href.replace(/\/+$/, '')}/${channel}`;
  } catch {
    return null;
  }
}

/** Difusiones del motor; la bandeja individual usa Supabase Realtime. */
export function useNotificationSocket(userId: string | undefined) {
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    if (!userId) return;
    const endpoint = playerSocketEndpoint('notifications');
    if (!endpoint) return;
    let disposed = false;
    let currentToken: string | undefined;

    const disconnect = () => {
      socketRef.current?.removeAllListeners();
      socketRef.current?.disconnect();
      socketRef.current = null;
      currentToken = undefined;
    };

    const { data: { subscription } } = createClient().auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (disposed) return;
      const accessToken = event !== 'SIGNED_OUT' && session?.user.id === userId
        ? session.access_token : undefined;
      if (accessToken === currentToken) return;
      disconnect();
      if (!accessToken) return;
      const socket = io(endpoint, {
        auth: { accessToken },
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 10000,
      });
      currentToken = accessToken;
      socketRef.current = socket;
      // `connect` se emite también al reconectar. El servidor deriva el ID del JWT.
      socket.on('connect', () => { socket.emit('register'); });
      socket.on('notification', (data: SocketBroadcastEvent) => {
        window.dispatchEvent(new CustomEvent('socket-notification', { detail: data }));
      });
    });

    return () => {
      disposed = true;
      subscription.unsubscribe();
      disconnect();
    };
  }, [userId]);

  return socketRef;
}
