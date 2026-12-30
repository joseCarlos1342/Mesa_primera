'use client';
import { useCallback, useState, useEffect, useRef } from 'react';
import { Bell, CheckCheck, ChevronRight, Info, MessageCircle, UserPlus, Gamepad2, Trash2, Wallet } from 'lucide-react';
import { PlayerSheet } from '@/components/player/PlayerSheet';
import { createClient } from '@/utils/supabase/client';
import { format } from 'date-fns';
import { useRouter } from 'next/navigation';
import { deleteNotification } from '@/app/actions/social-actions';

interface NotificationCenterProps {
  userId: string;
}

interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  data?: { senderId?: string; chatWith?: string } | null;
}

function newestFirst(a: AppNotification, b: AppNotification) {
  return Date.parse(b.created_at) - Date.parse(a.created_at);
}

export function NotificationCenter({ userId }: NotificationCenterProps) {
  return <NotificationInbox key={userId} userId={userId} />;
}

function NotificationInbox({ userId }: NotificationCenterProps) {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  const pendingReads = useRef(new Set<string>());
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const loading = useRef<{ removed: Set<string>; reads: Map<string, string> } | null>(null);
  const unreadCount = notifications.filter((notification) => !notification.read_at).length;
  const supabase = createClient();
  const router = useRouter();

  const fetchNotifications = useCallback(async () => {
    const page = { removed: new Set<string>(), reads: new Map<string, string>() };
    loading.current = page;
    try {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(20);

      if (error || !data) throw new Error();
      if (loading.current !== page) return;
      // La página puede confirmar una lectura antes que el evento de otro dispositivo.
      const rows = data as AppNotification[];
      for (const row of rows) {
        if (row.read_at) pendingReads.current.delete(row.id);
      }
      setNotifications(current => {
        const byId = new Map(current.map(n => [n.id, n]));
        for (const row of rows) {
          if (page.removed.has(row.id)) continue;
          const existing = byId.get(row.id);
          byId.set(row.id, { ...row, read_at: existing?.read_at ?? page.reads.get(row.id) ?? row.read_at });
        }
        return [...byId.values()].sort(newestFirst);
      });
      setLoadState('ready');
    } catch {
      if (loading.current === page) setLoadState('error');
    } finally {
      if (loading.current === page) loading.current = null;
    }
  }, [supabase, userId]);

  useEffect(() => {
    if (!userId) return;
    active.current = true;
    let subscribed = true;
    void fetchNotifications();

    // 2. Subscribe to new notifications
    const channel = supabase
      .channel(`user-notifications-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        (payload: { new: AppNotification }) => {
          if (!subscribed) return;
          const newNotif = payload.new;
          setNotifications(prev => prev.some(n => n.id === newNotif.id) ? prev : [newNotif, ...prev].sort(newestFirst));
          
          // Play sound
          try {
            const audio = new Audio('/sounds/notification.mp3');
            audio.volume = 0.5;
            audio.play().catch(() => {});
          } catch { /* audio play not critical */ }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        ({ new: row }: { new: Pick<AppNotification, 'id' | 'read_at'> }) => {
          if (!subscribed || !row.read_at) return;
          pendingReads.current.delete(row.id);
          loading.current?.reads.set(row.id, row.read_at);
          setNotifications(prev => prev.map(n =>
            n.id === row.id && !n.read_at ? { ...n, read_at: row.read_at } : n
          ));
        }
      )
      .subscribe();

    return () => {
      subscribed = false;
      active.current = false;
      loading.current = null;
      supabase.removeChannel(channel);
    };
  }, [userId, supabase, fetchNotifications]);

  const markAllRead = async () => {
    // El botón solo existe con avisos pendientes y se desactiva durante el envío.
    // Corte del servidor: incluye avisos antiguos fuera de la página, no los posteriores.
    const cutoff = notifications[0].created_at;
    pendingReads.current = new Set(notifications.filter(n => !n.read_at).map(n => n.id));
    const unconfirmed = 'No pudimos confirmar la lectura de todos los avisos. Inténtalo de nuevo.';
    setBusy(true);
    setNotice('');
    try {
      const { data, error } = await supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('user_id', userId)
        .is('read_at', null)
        .lte('created_at', cutoff)
        .select('id, read_at');

      if (error) return setNotice(unconfirmed);

      // Solo se reflejan las filas que la base confirmó; el resto sigue sin leer.
      const rows = (data ?? []) as Array<{ id: string; read_at: string | null }>;
      const confirmed = new Map(rows.map(row => [row.id, row.read_at]));
      // La consulta inicial puede incluir avisos que aún no estaban en pantalla.
      for (const { id, read_at } of rows) {
        if (read_at) {
          pendingReads.current.delete(id);
          loading.current?.reads.set(id, read_at);
        }
      }
      if (pendingReads.current.size) setNotice(unconfirmed);
      setNotifications(prev => prev.map(n => (
        confirmed.has(n.id) ? { ...n, read_at: n.read_at ?? confirmed.get(n.id) ?? null } : n
      )));
    } catch {
      setNotice(unconfirmed);
    } finally {
      pendingReads.current.clear();
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setNotice('');
    try {
      const result = await deleteNotification(id);
      if (!result.success) throw new Error();
      // Una respuesta inicial más antigua no debe devolver el aviso a la lista.
      loading.current?.removed.add(id);
      setNotifications(prev => prev.filter(item => item.id !== id));
    } catch {
      setNotice('No pudimos borrar el aviso. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  const handleNavigate = async (n: AppNotification) => {
    await remove(n.id);
    // Abrir sigue disponible aunque falle el borrado, solo en la cuenta original.
    if (!active.current) return;
    setIsOpen(false);

    // Navigation logic
    switch (n.type) {
      case 'game_invite':
        router.push('/lobby');
        break;
      case 'friend_request':
        router.push('/friends?tab=requests');
        break;
      case 'friend_accepted':
      case 'friend_removed':
        router.push('/friends');
        break;
      case 'direct_message': {
        const friendId = n.data?.senderId || n.data?.chatWith;
        router.push(friendId ? `/friends?chat=${friendId}` : '/friends');
        break;
      }
      case 'support_reply':
      case 'issue_reply':
        window.dispatchEvent(new CustomEvent('open-support-chat', {
          detail: n.type === 'issue_reply' ? 'issues' : 'list',
        }));
        break;
      default:
        if (WALLET_TYPES.has(n.type)) router.push('/wallet');
        break;
    }
  };

  const formatNotificationBody = (body: string) => {
    if (!body) return '';
    // Format amounts like $100000.000000000000 or $50000 — amounts are already in COP pesos, NOT cents
    return body.replace(/\$(\d+(?:\.\d+)?)/g, (_match, amountStr) => {
      const amount = Math.round(parseFloat(amountStr));
      return new Intl.NumberFormat('es-CO', {
        style: 'currency',
        currency: 'COP',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(amount);
    });
  };

  const formatNotifDate = (dateStr: string) => {
    try {
      return format(new Date(dateStr), 'dd/MM HH:mm');
    } catch {
      return '';
    }
  };

  const hasDestination = (type: string) => NAVIGABLE_TYPES.has(type);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label={unreadCount > 0 ? `Notificaciones, ${unreadCount} sin leer` : 'Notificaciones'}
        aria-haspopup="dialog"
        className={`relative inline-flex h-12 w-12 items-center justify-center rounded-lg border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
          unreadCount > 0
            ? 'border-brand-gold bg-[#0a2c20] text-brand-gold-light'
            : 'border-[#8b6b2e]/60 text-[#d9d3bf] hover:border-brand-gold hover:text-brand-gold-light'
        }`}
      >
        <Bell className="h-6 w-6" aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-brand-gold px-1 font-mono text-sm font-semibold tabular-nums text-[#0a0a0a] shadow-[0_0_0_2px_#0a0a0a]"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      <PlayerSheet
        open={isOpen}
        onClose={() => setIsOpen(false)}
        title="Notificaciones"
        description={
          unreadCount > 0 ? `${unreadCount} sin leer`
            : loadState !== 'ready' ? undefined
            : notifications.length > 0 ? 'Todas leídas.' : 'Estás al día.'
        }
        closeLabel="Cerrar notificaciones"
        footer={
          unreadCount > 0 ? (
            <button
              type="button"
              onClick={markAllRead}
              disabled={busy}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-[#8b6b2e]/80 text-lg font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
            >
              <CheckCheck className="h-5 w-5" aria-hidden="true" />
              Marcar todas como leídas
            </button>
          ) : undefined
        }
      >
        {loadState === 'loading' && (
          <p role="status" className="py-4 text-base text-body-warm">Cargando notificaciones…</p>
        )}
        {loadState === 'error' && (
          <div className="mb-3 space-y-2">
            <p role="alert" className="text-base text-text-premium">No pudimos cargar las notificaciones.</p>
            <button type="button" className="min-h-11 rounded-lg px-3 text-base font-semibold text-brand-gold-light underline"
              onClick={() => {
                setLoadState('loading');
                void fetchNotifications();
              }}
            >
              Reintentar
            </button>
          </div>
        )}
        {notice && (
          <p role="alert" className="mb-3 border-l-4 border-danger pl-3 text-base font-semibold text-text-premium">
            {notice}
          </p>
        )}
        {notifications.length === 0 && loadState === 'ready' ? (
          <div className="flex flex-col items-center py-10 text-center">
            <span aria-hidden="true" className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[#8b6b2e]/60 bg-[#0a0a0a] text-brand-gold-light">
              <Bell className="h-6 w-6" />
            </span>
            <p className="font-display text-[1.375rem] font-bold text-text-premium">No tienes notificaciones</p>
            <p className="mt-2 max-w-[32ch] text-base text-[#bdb7a6]">Aquí verás invitaciones, solicitudes de amistad y movimientos de saldo.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[#8b6b2e]/30 border-y border-[#8b6b2e]/30">
            {notifications.map((n) => {
              const Icon = notificationIcon(n.type);
              const unread = !n.read_at;
              return (
                <li key={n.id} className="flex gap-3 py-4">
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border ${
                      unread ? 'border-brand-gold/70 bg-[#0a2c20] text-brand-gold-light' : 'border-[#8b6b2e]/40 bg-[#0a0a0a] text-[#bdb7a6]'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className={`text-lg font-semibold leading-snug ${unread ? 'text-text-premium' : 'text-[#d9d3bf]'}`}>
                        {unread && <span className="sr-only">Sin leer: </span>}
                        {n.title}
                      </h3>
                      <time className="shrink-0 pt-0.5 font-mono text-sm tabular-nums text-[#bdb7a6]" dateTime={n.created_at}>
                        {formatNotifDate(n.created_at)}
                      </time>
                    </div>
                    <p className="mt-1 text-base leading-relaxed text-[#d9d3bf] [overflow-wrap:anywhere]">{formatNotificationBody(n.body)}</p>
                    <div className="mt-3 flex items-center gap-2">
                      {hasDestination(n.type) && (
                        <button
                          type="button"
                          aria-label={`Abrir notificación: ${n.title}`}
                          onClick={() => handleNavigate(n)}
                          disabled={busy}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[#8b6b2e]/80 px-4 text-base font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                        >
                          Abrir
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => remove(n.id)}
                        disabled={busy}
                        aria-label={`Borrar notificación: ${n.title}`}
                        className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#f08a7e] transition-colors hover:bg-[#2a0f0c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:opacity-50"
                      >
                        <Trash2 className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </PlayerSheet>
    </>
  );
}

const WALLET_TYPES = new Set([
  'transfer_received',
  'balance_adjustment',
  'deposit_pending',
  'withdrawal_pending',
  'deposit_completed',
  'withdrawal_completed',
  'deposit_success',
  'withdraw_success',
  'withdrawal_success',
  'deposit_failed',
  'withdrawal_failed',
  'wallet_update',
]);

const NAVIGABLE_TYPES = new Set([
  'game_invite',
  'friend_request',
  'friend_accepted',
  'friend_removed',
  'direct_message',
  'support_reply',
  'issue_reply',
  ...WALLET_TYPES,
]);

function notificationIcon(type: string) {
  if (type?.startsWith('friend')) return UserPlus;
  if (type === 'game_invite') return Gamepad2;
  if (type === 'direct_message' || type === 'support_reply') return MessageCircle;
  if (type?.startsWith('deposit') || type?.startsWith('withdraw') || WALLET_TYPES.has(type)) return Wallet;
  return Info;
}
