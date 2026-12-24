'use client';

import { useState, useCallback } from 'react';
import type { Socket } from 'socket.io-client';
import { ArrowLeft, CheckCircle2, History, Inbox, MessageCircle, User, X } from 'lucide-react';
import { Badge, CountBadge, StatusDot, type Tone } from './ui/badge';
import { Button } from './ui/button';
import { cn } from '@/lib/utils';
import { SupportChat } from '@/components/SupportChat';
import { getAvatarSvg } from '@/utils/avatars';
import { closeSupportTicket, listAllTickets, type SupportTicket, type SupportTicketStatus } from '@/app/actions/support';
import { useSupportSocket } from '../use-support-socket';

type TicketWithUser = SupportTicket & {
  user: { username: string; full_name: string; avatar_url: string | null };
  /** Derived: new messages from player that admin hasn't seen */
  awaitingResponse?: boolean;
};

type TicketFilter = 'pending' | 'attended' | 'finalized';

const STATUS_LABELS: Record<SupportTicketStatus, string> = {
  pending: 'Pendiente',
  attended: 'Atendido',
  finalized: 'Finalizado',
};

const STATUS_TONES: Record<SupportTicketStatus, Tone> = {
  pending: 'warning',
  attended: 'info',
  finalized: 'success',
};

const FILTERS: Array<{ value: TicketFilter; label: string }> = [
  { value: 'pending', label: 'PENDIENTES' },
  { value: 'attended', label: 'ATENDIDOS' },
  { value: 'finalized', label: 'FINALIZADOS' },
];

function TicketAvatar({ ticket, size = 'md' }: { ticket: TicketWithUser; size?: 'md' | 'lg' }) {
  const svg = ticket.user?.avatar_url ? getAvatarSvg(ticket.user.avatar_url) : null;
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-adm-line-strong bg-adm-surface-2 text-[12px] font-semibold text-adm-fg-muted ${size === 'lg' ? 'size-10' : 'size-9'}`}>
      {svg ? <span className="size-full">{svg}</span> : ticket.user ? ticket.user.username?.[0]?.toUpperCase() || 'U' : <User className="size-4" />}
    </span>
  );
}

type SupportListProps = { initialTickets: TicketWithUser[]; adminId: string; initialTicketId?: string };

export function SupportConversationList(props: SupportListProps) {
  return <OperatorTickets key={props.adminId} {...props} />;
}

function OperatorTickets({ initialTickets, adminId, initialTicketId }: SupportListProps) {
  const [tickets, setTickets] = useState<TicketWithUser[]>(
    initialTickets.map(t => ({
      ...t,
      awaitingResponse: t.status !== 'finalized' && t.last_message_from === 'player',
    }))
  );
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(() => initialTickets.some((ticket) => ticket.id === initialTicketId) ? initialTicketId! : null);
  const [filter, setFilter] = useState<TicketFilter>('pending');
  const [isClosing, setIsClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  // La lista conserva las filas de páginas anteriores al reconectar.
  const [knownTickets] = useState(() => new Set(initialTickets.map(ticket => ticket.id)));
  const listen = useCallback((s: Socket) => {

    // El socket solo anuncia la referencia. La sesión AAL2 autoriza la consulta.
    let active = true;
    let version = 0;
    let syncing = false;
    const pending = new Set<string>();
    const changed = new Set<string>();
    function invalidate(id: string) {
      version++;
      if (pending.has(id)) changed.add(id);
    }

    // La conexión nueva puede haber perdido altas y cambios de estado. Una
    // respuesta de la sesión anterior nunca debe restaurar la bandeja.
    async function refresh() {
      version++;
      if (!active || syncing) return;
      syncing = true;
      try {
        while (active) {
          const atStart = version;
          const result = await listAllTickets().catch(() => null);
          if (!active) return;
          if (atStart !== version) continue;
          if (!result?.data) return;
          const { data } = result;
          for (const row of data) knownTickets.add(row.id);
          setTickets(previous => {
            const closed = new Set(previous.filter(row => row.status === 'finalized').map(row => row.id));
            const fresh = new Map(data.map(row => [row.id, {
              ...row, awaitingResponse: row.status !== 'finalized' && row.last_message_from === 'player',
            }]));
            // Conservar las filas fuera de la primera página y los cierres locales.
            return [...Array.from(fresh.values()).filter(row => !closed.has(row.id)),
              ...previous.filter(row => closed.has(row.id) || !fresh.has(row.id))];
          });
          return;
        }
      } finally {
        syncing = false;
      }
    }
    s.on('connect', refresh);
    s.on('support:ticket-created', async ({ ticketId }: { ticketId: string }) => {
      if (!ticketId || pending.has(ticketId)) return;
      version++;
      pending.add(ticketId);
      try {
        let ticket: TicketWithUser | undefined;
        do {
          changed.delete(ticketId);
          const result = await listAllTickets(undefined, ticketId);
          ticket = result.data?.find(row => row.id === ticketId);
        } while (active && changed.has(ticketId));
        if (!active) return;
        if (!ticket) return await refresh();
        const row = { ...ticket, awaitingResponse: ticket.status !== 'finalized' && ticket.last_message_from === 'player' };
        if (knownTickets.has(ticketId)) return;
        knownTickets.add(ticketId);
        setTickets(prev => [row, ...prev]);
        if (row.awaitingResponse) playNotification();
      } catch {
        await refresh();
      } finally {
        pending.delete(ticketId);
        changed.delete(ticketId);
      }
    });

    // New message in a ticket
    s.on('support:message-created', (data: { ticketId: string; message: string; from: 'player' | 'admin'; timestamp: string }) => {
      invalidate(data.ticketId);
      setTickets(prev => prev.map(t => {
        if (t.id !== data.ticketId) return t;
        // CRITICAL: Never change status of finalized tickets
        if (t.status === 'finalized') return t;
        const updated = {
          ...t,
          last_message_at: data.timestamp,
          last_message_from: data.from,
          last_message_preview: data.message.slice(0, 100),
          message_count: t.message_count + 1,
          updated_at: data.timestamp,
          awaitingResponse: data.from === 'player',
        };
        if (data.from === 'player') playNotification();
        return updated;
      }));
    });

    // Ticket status changed to attended
    s.on('support:ticket-attended', (data: { ticketId: string }) => {
      invalidate(data.ticketId);
      setTickets(prev => prev.map(t =>
        t.id === data.ticketId && t.status === 'pending'
          ? { ...t, status: 'attended' as const }
          : t
      ));
    });

    // Ticket finalized
    s.on('support:ticket-finalized', (data: { ticketId: string; closedByRole: 'player' | 'admin' }) => {
      invalidate(data.ticketId);
      setTickets(prev => prev.map(t =>
        t.id === data.ticketId
          ? { ...t, status: 'finalized' as const, closed_at: new Date().toISOString(), closed_by_role: data.closedByRole, awaitingResponse: false }
          : t
      ));
    });

    return () => { active = false; };
  }, [knownTickets]);
  const emitSocketEvent = useSupportSocket(adminId, listen);

  const handleClose = useCallback(async (ticketId: string) => {
    setIsClosing(true);
    setCloseError(null);
    try {
      const result = await closeSupportTicket(ticketId);
      if (result.error) {
        setCloseError('No se pudo finalizar el chat. Inténtalo nuevamente.');
        return;
      }
      setTickets(prev => prev.map(t =>
        t.id === ticketId
          ? { ...t, status: 'finalized' as const, closed_at: new Date().toISOString(), closed_by_role: 'admin', awaitingResponse: false }
          : t
      ));
       emitSocketEvent('support:ticket-finalized', { ticketId, closedByRole: 'admin' });
      setSelectedTicketId(current => current === ticketId ? null : current);
    } catch {
      setCloseError('No se pudo finalizar el chat. Inténtalo nuevamente.');
    } finally {
      setIsClosing(false);
    }
  }, [emitSocketEvent]);

  const filteredTickets = tickets.filter(t => t.status === filter);
  const activeTicket = tickets.find(t => t.id === selectedTicketId);

  const countFor = (status: SupportTicketStatus) => tickets.filter((t) => t.status === status).length;

  return (
    <div className="grid min-h-[32rem] overflow-hidden rounded-xl border border-adm-line bg-adm-surface lg:h-[calc(100dvh-13rem)] lg:grid-cols-[22rem_1fr]">
      {/* Bandeja */}
      <div className={cn('min-h-0 flex-col border-adm-line lg:flex lg:border-r', selectedTicketId ? 'hidden' : 'flex')}>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-adm-line p-2">
          <h3 className="sr-only">Canales de soporte</h3>
          <div role="group" aria-label="Estado de los chats" className="grid w-full grid-cols-3 gap-1 rounded-[6px] bg-adm-surface-2 p-0.5">
            {FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-label={label}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={cn(
                  'inline-flex h-9 items-center justify-center gap-1.5 rounded-[4px] text-[13px] font-medium capitalize transition-colors lg:h-8',
                  filter === value ? 'bg-adm-surface text-adm-fg shadow-[0_1px_2px_rgb(0_0_0/0.08)]' : 'text-adm-fg-muted hover:text-adm-fg',
                )}
              >
                {label.charAt(0) + label.slice(1).toLowerCase()}
                <CountBadge count={countFor(value)} />
              </button>
            ))}
          </div>
        </div>

        <ul className="min-h-0 flex-1 divide-y divide-adm-line overflow-y-auto overscroll-contain">
          {filteredTickets.map((ticket) => {
            const active = selectedTicketId === ticket.id;
            return (
              <li key={ticket.id}>
                <button
                  type="button"
                  onClick={() => setSelectedTicketId(ticket.id)}
                  aria-current={active ? 'true' : undefined}
                  className={cn('flex w-full items-start gap-3 px-3 py-3 text-left transition-colors', active ? 'bg-adm-hover' : 'hover:bg-adm-hover/60')}
                >
                  <TicketAvatar ticket={ticket} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className={cn('truncate text-[14px]', ticket.awaitingResponse ? 'font-semibold text-adm-fg' : 'font-medium text-adm-fg')}>
                        {ticket.user?.full_name || ticket.user?.username || 'Usuario'}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-adm-fg-subtle">
                        {new Date(ticket.last_message_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </span>
                    <span className={cn('mt-0.5 block truncate text-[13px]', ticket.awaitingResponse ? 'text-adm-fg' : 'text-adm-fg-muted')}>
                      &ldquo;{ticket.last_message_preview}&rdquo;
                    </span>
                    <span className="mt-1.5 flex items-center gap-2">
                      <Badge tone={STATUS_TONES[ticket.status]}>{STATUS_LABELS[ticket.status]}</Badge>
                      <span className="font-mono text-[11px] text-adm-fg-subtle">Ticket: {ticket.display_reference ?? ticket.id.slice(0, 8)}</span>
                      {ticket.awaitingResponse && <StatusDot tone="danger" pulse label="Esperando respuesta" className="ml-auto" />}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}

          {filteredTickets.length === 0 && (
            <li className="flex flex-col items-center gap-3 px-6 py-12 text-center">
              <span className="flex size-10 items-center justify-center rounded-full border border-adm-line-strong text-adm-fg-muted">
                {filter === 'finalized' ? <History className="size-5" /> : <Inbox className="size-5" />}
              </span>
              <span className="text-[13px] text-adm-fg-muted">
                No hay {filter === 'pending' ? 'tickets pendientes' : filter === 'attended' ? 'tickets atendidos' : 'historial'}
              </span>
            </li>
          )}
        </ul>
      </div>

      {/* Conversación: a pantalla completa en móvil */}
      <div
        className={cn(
          'min-h-0 flex-col bg-adm-surface lg:static lg:z-auto lg:flex',
          selectedTicketId ? 'fixed inset-0 z-40 flex pt-[env(safe-area-inset-top)] lg:pt-0' : 'hidden',
        )}
      >
        {selectedTicketId && activeTicket ? (
          <>
            <div className="flex shrink-0 items-center gap-3 border-b border-adm-line px-2 py-2 lg:px-4 lg:py-3">
              <button
                type="button"
                onClick={() => setSelectedTicketId(null)}
                aria-label="Volver a la bandeja"
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-[6px] text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg lg:hidden"
              >
                <ArrowLeft className="size-5" />
              </button>
              <TicketAvatar ticket={activeTicket} size="lg" />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-[15px] font-semibold text-adm-fg">{activeTicket.user?.full_name || 'Chat Principal'}</h3>
                <p className="flex items-center gap-1.5 text-[12px] text-adm-fg-muted">
                  <StatusDot tone={activeTicket.status === 'finalized' ? 'neutral' : 'success'} />
                  <span>Sesión #{activeTicket.display_reference ?? activeTicket.id.slice(0, 8)} · {STATUS_LABELS[activeTicket.status]}</span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {activeTicket.status !== 'finalized' ? (
                  <Button size="sm" variant="primary" onClick={() => handleClose(selectedTicketId)} disabled={isClosing} icon={<CheckCircle2 aria-hidden />}>
                    <span className="hidden sm:inline">Finalizar chat</span>
                    <span className="sm:hidden">Finalizar</span>
                  </Button>
                ) : (
                  <Badge tone="success" dot>Finalizado</Badge>
                )}
                <Button size="icon" variant="ghost" onClick={() => setSelectedTicketId(null)} title="Cerrar vista" aria-label="Cerrar vista" className="hidden lg:inline-flex">
                  <X aria-hidden />
                </Button>
              </div>
            </div>
            {closeError ? <p role="alert" className="border-b border-adm-danger/30 bg-adm-danger/10 px-4 py-2 text-[13px] text-adm-fg">{closeError}</p> : null}
            <div className="relative min-h-0 flex-1">
              <SupportChat
                userId={activeTicket.user_id}
                adminId={adminId}
                isAdmin={true}
                embedded={true}
                ticketId={selectedTicketId}
                key={selectedTicketId}
              />
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <span className="flex size-10 items-center justify-center rounded-full border border-adm-line-strong text-adm-fg-muted">
              <MessageCircle className="size-5" />
            </span>
            <div className="max-w-xs space-y-1">
              <h4 className="text-sm font-semibold text-adm-fg">Centro de Comando</h4>
              <p className="text-[13px] text-adm-fg-muted">Elige una conversación para responder al jugador.</p>
            </div>
            <dl className="grid w-full max-w-sm grid-cols-3 divide-x divide-adm-line rounded-[6px] border border-adm-line">
              {(['pending', 'attended', 'finalized'] as const).map((status) => (
                <div key={status} className="px-3 py-2.5">
                  <dd className="font-mono text-[18px] tabular-nums text-adm-fg">{countFor(status)}</dd>
                  <dt className="text-[12px] text-adm-fg-muted">{status === 'pending' ? 'Pendientes' : status === 'attended' ? 'Atendidos' : 'Finalizados'}</dt>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}

function playNotification() {
  try {
    const audio = new Audio('/sounds/notification.mp3');
    audio.volume = 0.5;
    audio.play().catch(() => {});
  } catch { /* audio play not critical */ }
}
