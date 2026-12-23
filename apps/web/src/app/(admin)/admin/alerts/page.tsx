'use client';

import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { labels, tracked } from '@/lib/tracking'
import { useEffect, useState, useCallback, useRef } from 'react';
import { createClient } from '@/utils/supabase/client';
import { getActiveGames } from '@/app/actions/admin-tables';
import { AlertTriangle, ShieldAlert, Wrench, HelpCircle, Clock, CheckCircle2, XCircle, Eye, Tv, Users, Gamepad2, RefreshCw } from 'lucide-react';
import { Badge, StatusDot, type Tone } from '@/components/admin/ui/badge';
import { Button, ButtonLink } from '@/components/admin/ui/button';
import { Card } from '@/components/admin/ui/card';
import { EmptyState, Skeleton } from '@/components/admin/ui/empty-state';
import { Input } from '@/components/admin/ui/field';
import { PageHeader, SectionHeading } from '@/components/admin/ui/page-header';
import { cn } from '@/lib/utils';

interface HelpRequest {
  display_reference?: string;
  room_reference?: string;
  id: string;
  user_id: string;
  room_id: string;
  reason: string;
  message: string | null;
  status: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  admin_notes: string | null;
  // joined
  username?: string;
}

async function numberRequests(client: ReturnType<typeof createClient>, rows: HelpRequest[]) {
  const [requests, rooms] = await Promise.all([
    tracked(client, 'help', rows, row => row.id),
    labels(client, 'room', rows.map(row => row.room_id)),
  ]);
  return requests.map(row => ({ ...row, room_reference: rooms.get(row.room_id) }));
}

const REASON_META: Record<string, { label: string; icon: typeof AlertTriangle; tone: Tone }> = {
  dispute:     { label: 'Disputa',       icon: AlertTriangle, tone: 'warning' },
  unfair_play: { label: 'Juego Desleal', icon: ShieldAlert,   tone: 'danger' },
  technical:   { label: 'Técnico',       icon: Wrench,        tone: 'info' },
  other:       { label: 'Otro',          icon: HelpCircle,    tone: 'neutral' },
};

const STATUS_META: Record<string, { label: string; tone: Tone }> = {
  pending:   { label: 'Pendiente',  tone: 'warning' },
  attending: { label: 'Atendiendo', tone: 'info' },
  resolved:  { label: 'Resuelto',   tone: 'success' },
  dismissed: { label: 'Descartado', tone: 'neutral' },
};

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'ahora';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function isCompleteHelpRequest(request: Partial<HelpRequest>): request is HelpRequest {
  return Boolean(request.id && request.user_id && request.room_id && request.reason && request.status && request.created_at);
}

export default function AdminAlertsPage() {
  const requestId = useSearchParams()?.get('request') || null;
  return <HelpRequests key={requestId ?? 'all'} requestId={requestId} />;
}

function HelpRequests({ requestId }: { requestId: string | null }) {
  const [requests, setRequests] = useState<HelpRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const [updating, setUpdating] = useState<string | null>(null);
  const [notesInput, setNotesInput] = useState<Record<string, string>>({});
  const [activeRooms, setActiveRooms] = useState<Awaited<ReturnType<typeof getActiveGames>>>([]);
  const [roomsError, setRoomsError] = useState(false);
  const [roomsLoading, setRoomsLoading] = useState(true);
  const filterRef = useRef(filter);
  const realtimeRequestsRef = useRef(new Map<string, Partial<HelpRequest>>());
  const realtimeInFlightRef = useRef(new Set<string>());
  const loadRequestIdRef = useRef(0);
  filterRef.current = filter;

  const supabase = createClient();

  // Fetch active Colyseus rooms
  const fetchRooms = useCallback(async () => {
    try {
      setRoomsLoading(true);
      setActiveRooms(await getActiveGames({ requireComplete: true }));
      setRoomsError(false);
    } catch (e) {
      console.warn('[Alerts] Error fetching rooms:', e);
      setActiveRooms([]);
      setRoomsError(true);
    } finally {
      setRoomsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRooms();
    const interval = setInterval(fetchRooms, 15_000); // Refresh every 15s
    return () => clearInterval(interval);
  }, [fetchRooms]);

  // Initial fetch
  useEffect(() => {
    const loadRequestId = ++loadRequestIdRef.current;
    async function load() {
      setLoadFailed(false);
      setLoading(true);
      const query = supabase
        .from('table_help_requests')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (requestId) query.eq('id', requestId);
      else if (filter === 'active') {
        query.in('status', ['pending', 'attending']);
      }

      const { data: rows, error } = await query;
      if (error || !Array.isArray(rows)) throw new Error('No se pudieron consultar las solicitudes');
      const data = await numberRequests(supabase, rows as HelpRequest[]);
      if (loadRequestId !== loadRequestIdRef.current) return;
      // Fetch usernames
      const userIds = [...new Set(data.map((r: HelpRequest) => r.user_id))];
      const { data: profiles } = await supabase
        .from('profiles')
        .select('id, username')
        .in('id', userIds);

      if (loadRequestId !== loadRequestIdRef.current) return;
      const profileMap = new Map<string, string>((profiles || []).map((p: { id: string; username: string }) => [p.id, p.username] as const));
      const loaded = data.map((r: HelpRequest) => ({ ...r, username: profileMap.get(r.user_id) || 'Desconocido' }));
      const reconciled = new Map<string, HelpRequest>(loaded.map((request: HelpRequest) => [request.id, request] as const));
      realtimeRequestsRef.current.forEach((eventRequest, id) => {
        const current = reconciled.get(id);
        if (current) {
          reconciled.set(id, { ...current, ...eventRequest });
        } else if (isCompleteHelpRequest(eventRequest)) {
          reconciled.set(id, eventRequest);
        }
      });
      const reconciledRequests: HelpRequest[] = [...reconciled.values()];
      setRequests(reconciledRequests.filter((request) => {
        if (requestId) return request.id === requestId;
        const hasRealtimeUpdate = realtimeRequestsRef.current.has(request.id);
        return !hasRealtimeUpdate || filterRef.current === 'all' || request.status === 'pending' || request.status === 'attending';
      }));
      setLoading(false);
    }
    void load().catch(() => {
      if (loadRequestId !== loadRequestIdRef.current) return;
      setLoadFailed(true);
      setLoading(false);
    });
  }, [filter, supabase, requestId]);

  // Realtime subscription
  useEffect(() => {
    const channel = supabase
      .channel('admin-help-alerts')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'table_help_requests' },
        async (payload: { eventType: string; new: Record<string, unknown> }) => {
          if (requestId && payload.new.id !== requestId) return;
          if (payload.eventType === 'INSERT') {
            const newReq = payload.new as unknown as HelpRequest;
            const existing = realtimeRequestsRef.current.get(newReq.id);
            if ((existing && isCompleteHelpRequest(existing)) || realtimeInFlightRef.current.has(newReq.id)) return;
            realtimeInFlightRef.current.add(newReq.id);
            try {
              let profile: { username: string } | null = null;
              try {
                const result = await supabase
                  .from('profiles')
                  .select('username')
                  .eq('id', newReq.user_id)
                  .single();
                profile = result.data;
              } catch {
                // La alerta sigue siendo visible aunque el perfil ya no exista.
              }
              const [numbered] = await numberRequests(supabase, [newReq]);
              const latestEvent = realtimeRequestsRef.current.get(newReq.id) || existing;
              const mergedRequest = {
                ...numbered,
                ...latestEvent,
                username: profile?.username || latestEvent?.username || 'Desconocido',
              } as HelpRequest;
              realtimeRequestsRef.current.set(newReq.id, mergedRequest);

              setRequests(prev => {
                const withoutDuplicate = prev.filter((request) => request.id !== newReq.id);
                if (!requestId && filterRef.current === 'active' && mergedRequest.status !== 'pending' && mergedRequest.status !== 'attending') {
                  return withoutDuplicate;
                }
                return [mergedRequest, ...withoutDuplicate];
              });

              // Play alert sound
              try {
                const audio = new Audio('/sounds/notification.mp3');
                audio.volume = 0.5;
                audio.play().catch(() => {});
              } catch { /* audio play not critical */ }
            } finally {
              realtimeInFlightRef.current.delete(newReq.id);
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as unknown as HelpRequest;
            const previousEvent = realtimeRequestsRef.current.get(updated.id as string) || {};
            realtimeRequestsRef.current.set(updated.id as string, { ...previousEvent, ...updated } as Partial<HelpRequest>);
            setRequests(prev => {
              const next = prev.map(r => r.id === updated.id ? { ...r, ...updated } : r);
              if (!requestId && filterRef.current === 'active') {
                return next.filter((request) => request.status === 'pending' || request.status === 'attending');
              }
              return next;
            });
          }
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [supabase, requestId]);

  async function updateStatus(id: string, status: 'attending' | 'resolved' | 'dismissed') {
    setUpdating(id);
    const updateData: Record<string, unknown> = { status };
    if (status === 'resolved' || status === 'dismissed') {
      updateData.resolved_at = new Date().toISOString();
      if (notesInput[id]?.trim()) {
        updateData.admin_notes = notesInput[id].trim();
      }
    }
    try {
      const { error } = await supabase
        .from('table_help_requests')
        .update(updateData)
        .eq('id', id);
      if (error) throw error;
    } catch (error) {
      console.error('[Alerts] Error updating request:', error);
    } finally {
      setUpdating(null);
    }
  }

  const pendingCount = requests.filter(r => r.status === 'pending').length;
  const attendingCount = requests.filter(r => r.status === 'attending').length;

  const toneText: Record<Tone, string> = {
    neutral: 'text-adm-fg-muted', success: 'text-adm-success', warning: 'text-adm-warning',
    danger: 'text-adm-danger', info: 'text-adm-info', accent: 'text-adm-accent',
  };

  return (
    <div className="space-y-10">
      <PageHeader
        title="Supervisión de mesas"
        description="Mesas activas y llamadas de jugadores al admin, en tiempo real."
        actions={
          <div className="flex gap-2">
            <Badge tone={pendingCount > 0 ? 'warning' : 'neutral'} dot>{pendingCount} pendientes</Badge>
            <Badge tone={attendingCount > 0 ? 'info' : 'neutral'} dot>{attendingCount} atendiendo</Badge>
          </div>
        }
      />

      <section aria-labelledby="rooms-title">
        <SectionHeading
          id="rooms-title"
          title="Mesas activas"
          description={`${activeRooms.length} en vivo`}
          actions={
            <Button size="sm" onClick={fetchRooms} disabled={roomsLoading} icon={<RefreshCw aria-hidden className={roomsLoading ? 'animate-spin' : undefined} />}>
              Actualizar
            </Button>
          }
        />
        {roomsError ? <p role="alert">Motor no disponible</p> : roomsLoading && activeRooms.length === 0 ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
            {[0, 1, 2].map((key) => <Skeleton key={key} className="h-[104px] rounded-xl" />)}
          </div>
        ) : activeRooms.length === 0 ? (
          <Card><EmptyState icon={<Gamepad2 />} title="Sin mesas activas" description="Las salas aparecen aquí en cuanto se sienta el primer jugador." /></Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {activeRooms.map((room) => (
              <Card key={room.id} className="flex items-center gap-3 p-4">
                <StatusDot tone="success" pulse />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[12px] text-adm-fg-subtle">{room.display_reference ?? `Mesa ${room.id.split('-')[0]}`}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-[14px] font-medium text-adm-fg">
                    <Users className="size-3.5 text-adm-fg-muted" aria-hidden /> {room.players.length} {room.players.length === 1 ? 'jugador' : 'jugadores'}
                  </p>
                  <p className="mt-0.5 text-[12px] text-adm-fg-muted">{room.status === 'paused' ? 'Pausada' : room.name}</p>
                </div>
                <ButtonLink href={`/admin/spectate/${room.id}`} size="sm" icon={<Tv aria-hidden />}>
                  Supervisar
                </ButtonLink>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="requests-title">
        <SectionHeading
          id="requests-title"
          title="Llamadas al admin"
          actions={requestId ? <Link href="/admin/alerts" className="text-sm text-adm-accent">Ver todas las solicitudes</Link> :
            <div role="group" aria-label="Filtro" className="inline-flex rounded-[6px] border border-adm-line-strong p-0.5">
              {(['active', 'all'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={cn(
                    'inline-flex h-8 items-center rounded-[4px] px-3 text-[13px] font-medium transition-colors lg:h-7',
                    filter === value ? 'bg-adm-hover text-adm-fg' : 'text-adm-fg-muted hover:text-adm-fg',
                  )}
                >
                  {value === 'active' ? 'Activas' : 'Historial'}
                </button>
              ))}
            </div>
          }
        />

        {loadFailed && (
          <p role="alert" className="text-sm text-adm-danger">No se pudieron consultar las solicitudes. Vuelve a cargar la lista.</p>
        )}
        {loading ? (
          <div className="space-y-3" aria-busy="true">
            {[0, 1].map((key) => <Skeleton key={key} className="h-28 rounded-xl" />)}
          </div>
        ) : requests.length === 0 ? !loadFailed && (
          <Card>
            <EmptyState
              icon={<CheckCircle2 />}
              title={filter === 'active' ? 'Sin alertas activas' : 'No hay solicitudes'}
              description={filter === 'active' ? 'Cuando un jugador pulse "Llamar al admin" desde la mesa, aparecerá aquí con sonido.' : undefined}
            />
          </Card>
        ) : (
          <ul className="space-y-3">
            {requests.map((req) => {
              const reasonMeta = REASON_META[req.reason] || REASON_META.other;
              const statusMeta = STATUS_META[req.status] || STATUS_META.pending;
              const ReasonIcon = reasonMeta.icon;
              const isActive = req.status === 'pending' || req.status === 'attending';

              return (
                <li
                  key={req.id}
                  data-alert-card
                  className={cn(
                    'overflow-hidden rounded-xl border bg-adm-surface',
                    req.status === 'pending' ? 'border-adm-warning/40' : 'border-adm-line',
                    !isActive && 'opacity-75',
                  )}
                >
                  <div className="flex flex-col gap-4 p-4 md:flex-row md:items-start">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <ReasonIcon className={cn('size-4', toneText[reasonMeta.tone])} aria-hidden />
                        <span className="text-[14px] font-semibold text-adm-fg">{reasonMeta.label}</span>
                        <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                        <span className="inline-flex items-center gap-1 font-mono text-[12px] text-adm-fg-subtle">
                          <Clock className="size-3" aria-hidden />
                          {timeAgo(req.created_at)}
                        </span>
                      </div>
                      <p className="flex flex-wrap items-center gap-x-2 text-[13px]">
                        <span className="font-medium text-adm-fg">{req.display_reference && `${req.display_reference} · `}{req.username}</span>
                        <span className="break-all font-mono text-[12px] text-adm-fg-muted">Sala {req.room_reference ?? req.room_id}</span>
                      </p>
                      {req.message && (
                        <p className="rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-2 text-[13px] leading-relaxed text-adm-fg">
                          &ldquo;{req.message}&rdquo;
                        </p>
                      )}
                      {req.admin_notes && <p className="text-[12px] text-adm-fg-muted">Nota admin: {req.admin_notes}</p>}
                    </div>

                    {isActive && (
                      <div className="flex flex-col gap-2 md:w-60">
                        <div className="grid grid-cols-2 gap-2">
                          {req.status === 'pending' ? (
                            <Button size="sm" variant="primary" onClick={() => updateStatus(req.id, 'attending')} disabled={updating === req.id} icon={<Eye aria-hidden />}>
                              Atender
                            </Button>
                          ) : null}
                          <ButtonLink href={`/admin/spectate/${req.room_id}`} size="sm" icon={<Tv aria-hidden />} className={req.status === 'pending' ? undefined : 'col-span-2'}>
                            Observar Mesa
                          </ButtonLink>
                        </div>
                        <Input
                          aria-label="Nota para el registro"
                          placeholder="Nota (opcional)..."
                          value={notesInput[req.id] || ''}
                          onChange={(e) => setNotesInput(prev => ({ ...prev, [req.id]: e.target.value }))}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <Button size="sm" onClick={() => updateStatus(req.id, 'resolved')} disabled={updating === req.id} icon={<CheckCircle2 aria-hidden />}>
                            Resolver
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => updateStatus(req.id, 'dismissed')} disabled={updating === req.id} icon={<XCircle aria-hidden />}>
                            Descartar
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
