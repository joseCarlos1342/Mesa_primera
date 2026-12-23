'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { client } from '@/lib/colyseus';
import { Room } from '@colyseus/sdk';
import { ArrowLeft, Eye, UserX, VolumeX, Loader2, Users, AlertTriangle, Shield, X } from 'lucide-react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { generateSupervisionToken } from '@/app/actions/admin-supervision';

const VoiceChat = dynamic(
  () => import('@/components/VoiceChat').then(mod => mod.VoiceChat),
  { ssr: false }
);

const OVERVIEW_TIMEOUT = 'No se recibió el resumen de la mesa. Vuelve a abrirla.';

export default function SpectatePage() {
  const params = useParams();
  const roomId = params.roomId as string;

  const [reference, setReference] = useState<string>();
  const [room, setRoom] = useState<Room | null>(null);
  const [mutedPlayerIds, setMutedPlayerIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [gameState, setGameState] = useState({
    players: [] as { id: string; nickname: string; connected: boolean }[],
    phase: 'LOBBY',
  });
  const [moderationBlocked, setModerationBlocked] = useState(false);
  const [moderationError, setModerationError] = useState('');

  useEffect(() => {
    if (!roomId) {
      setError('Falta el identificador de la sala');
      return;
    }
    let disposed = false;
    let overviewTimeout: ReturnType<typeof setTimeout> | undefined;
    setRoom(null);
    setModerationBlocked(false);
    setModerationError('');
    setMutedPlayerIds(new Set());
    setLoading(true);
    setError('');
    let activeRoom: Room | undefined;

    // El transporte puede entregar eventos ya encolados tras cambiar de sala.
    const whileActive = <Args extends unknown[],>(handle: (...args: Args) => void) =>
      (...args: Args) => {
        if (!disposed) handle(...args);
      };

    async function joinAsSpectator() {
      try {
        // Generate a one-time supervision token from the server
        const { token, display_reference } = await generateSupervisionToken(roomId);
        if (disposed) return;
        setReference(display_reference);
        const joinedRoom = await client.joinById(roomId, {
          spectator: true,
          supervisionToken: token,
        });
        if (disposed) {
          void joinedRoom.leave(true);
          return;
        }
        activeRoom = joinedRoom;
        setRoom(joinedRoom);

        joinedRoom.onMessage('admin:overview', whileActive((summary: typeof gameState) => {
          clearTimeout(overviewTimeout);
          setError(current => current === OVERVIEW_TIMEOUT ? '' : current);
          setGameState(summary);
          setLoading(false);
        }));
        joinedRoom.onMessage('admin:mute-failed', whileActive(() => setModerationError('No se pudo silenciar al jugador.')));
        joinedRoom.onMessage('admin:unmute-failed', whileActive(() => setModerationError('No se pudo confirmar la reactivación de la voz.')));
        joinedRoom.onError(whileActive((code, message) => {
          clearTimeout(overviewTimeout);
          setLoading(false);
          setError(message || 'Error de conexión');
        }));

        joinedRoom.onMessage('admin:moderation-state', whileActive((data: { mutedPlayerIds?: string[] }) => {
          setMutedPlayerIds(new Set(data.mutedPlayerIds || []));
        }));
        joinedRoom.onMessage('admin:moderation-blocked', whileActive((data: { reason?: string }) => {
          if (data?.reason === 'active_hand_requires_manual_review') setModerationBlocked(true);
          if (data?.reason === 'voice_not_confirmed') setModerationError('Jugador retirado. No se confirmó la desconexión de voz.')
          if (data?.reason === 'close_not_confirmed') setModerationError('No se confirmó el cierre de la sala. Actualiza el listado de mesas.');
        }));
        joinedRoom.onMessage('admin:unmuted', whileActive((data: { playerId: string }) => {
          setMutedPlayerIds((current) => {
            const next = new Set(current);
            next.delete(data.playerId);
            return next;
          });
        }));

        joinedRoom.onLeave(whileActive(() => {
          clearTimeout(overviewTimeout);
          setLoading(false);
          setError('Desconectado de la sala');
        }));
        overviewTimeout = setTimeout(whileActive(() => {
          setLoading(false);
          setError(OVERVIEW_TIMEOUT);
        }), 10_000);
        joinedRoom.send('admin:request-overview');
      } catch (err: unknown) {
        clearTimeout(overviewTimeout);
        if (disposed) return;
        setError(err instanceof Error && err.message || 'No se pudo conectar a la sala');
        setLoading(false);
      }
    }

    joinAsSpectator();

    return () => {
      disposed = true;
      clearTimeout(overviewTimeout);
      if (activeRoom) void activeRoom.leave(true);
    };
  }, [roomId]);

  function handleKick(room: Room, playerId: string) {
    const activeHand = gameState.phase !== 'LOBBY';
    const question = activeHand
      ? '¿Retirar a este jugador? La mano en curso se cancelará y se devolverán los aportes.'
      : '¿Retirar a este jugador de la mesa?';
    if (confirm(question)) {
      room.send('admin:kick', { playerId });
    }
  }

  function handleMute(room: Room, playerId: string) {
    setModerationError('');
    room.send(mutedPlayerIds.has(playerId) ? 'admin:unmute' : 'admin:mute', { playerId, reason: 'Moderación de voz' });
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <AlertTriangle className="size-6 text-adm-danger" />
        <p className="text-sm font-medium text-adm-danger">{error}</p>
        <Link href="/admin/alerts" className="text-[13px] font-medium text-adm-accent hover:underline">
          Volver a Alertas
        </Link>
      </div>
    );
  }

  if (loading || !room) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="size-6 animate-spin text-adm-fg-muted" />
      </div>
    );
  }

  const { players, phase } = gameState;

  return (
    <div className="space-y-6 pb-24">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-adm-line">
        <div>
          <Link href="/admin/alerts" className="mb-3 inline-flex items-center gap-1 text-[13px] font-medium text-adm-accent hover:underline">
            <ArrowLeft className="w-3 h-3" />
            Alertas de Mesa
          </Link>
          <div className="flex items-center gap-3">
            <Eye className="size-5 text-adm-fg-muted" />
            <h1 className="text-2xl font-semibold tracking-tight text-adm-fg">
              MODO ESPECTADOR
            </h1>
          </div>
          <p className="mt-1 text-sm text-adm-fg-muted">
            Mesa: <span className="break-all font-mono text-xs tabular-nums text-adm-fg">{reference ?? roomId}</span>
          </p>
        </div>

        {/* Game Status */}
        <div className="flex flex-wrap gap-3">
          <div className="min-w-0 rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
            <p className="text-xs font-medium text-adm-fg-muted">Fase</p>
            <p className="mt-1 font-mono text-[15px] tabular-nums text-adm-fg">{phase}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
            <p className="text-xs font-medium text-adm-fg-muted">Jugadores</p>
            <p className="mt-1 font-mono text-[15px] tabular-nums text-adm-fg">{players.filter(p => p.connected).length}</p>
          </div>
        </div>
      </div>

      {/* Admin Blindness Notice */}
      <div className="flex items-start gap-3 rounded-xl border border-adm-line bg-adm-surface-2 px-4 py-3">
        <AlertTriangle className="size-5 shrink-0 text-adm-fg-muted" />
        <p className="text-sm text-adm-fg-muted">
          <strong className="font-medium text-adm-fg">Admin Blindness activo:</strong> No puedes ver las cartas de ningún jugador durante la partida activa.
        </p>
      </div>

      {moderationError && <p role="alert" className="text-adm-danger">{moderationError}</p>}

      {moderationBlocked && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-adm-warning/30 bg-adm-warning/10 px-4 py-3">
          <AlertTriangle className="size-5 shrink-0 text-adm-warning" />
          <p className="flex-1 text-sm text-adm-fg">
            <strong className="font-medium">El jugador no fue retirado.</strong> No se confirmó la cancelación de la mano y la mesa quedó bloqueada para revisión manual.
          </p>
          <button
            type="button"
            onClick={() => setModerationBlocked(false)}
            aria-label="Cerrar aviso"
            className="rounded-[6px] p-1 text-adm-fg-muted transition-colors hover:bg-adm-hover hover:text-adm-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      <p id="sanction-disabled-note" className="text-sm text-adm-fg-muted">
        Las sanciones desde esta sala están deshabilitadas. Aplícalas desde <Link href="/admin/users" className="font-medium text-adm-accent hover:underline">Usuarios</Link>.
      </p>

      {/* Players Grid */}
      <div>
        <div className="flex items-center gap-2 mb-4">
          <Users className="size-4 text-adm-fg-muted" />
          <h2 className="text-base font-semibold text-adm-fg">Jugadores en Mesa</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {players.map((p) => {
            return (
              <div
                key={p.id}
                className={`rounded-xl border p-4 transition-colors ${
                  p.connected
                    ? 'border-adm-line bg-adm-surface'
                    : 'border-adm-danger/30 bg-adm-danger/10 opacity-40'
                }`}
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${p.connected ? 'bg-adm-success' : 'bg-adm-danger'}`} />
                      <span className="font-medium text-adm-fg">{p.nickname}</span>
                    </div>
                  </div>
                </div>

                {/* Moderation Buttons */}
                <div className="flex gap-2 mt-3 pt-3 border-t border-adm-line">
                  <button
                    onClick={() => handleMute(room, p.id)}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover"
                     title={mutedPlayerIds.has(p.id) ? 'Reactivar voz' : 'Silenciar voz'}
                  >
                    <VolumeX className="w-3.5 h-3.5" />
                     {mutedPlayerIds.has(p.id) ? 'Unmute' : 'Mute'}
                  </button>
                  <button
                    onClick={() => handleKick(room, p.id)}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover hover:text-adm-danger"
                    title="Retirar de la mesa"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    Kick
                  </button>
                  <button
                    type="button"
                    disabled
                    aria-describedby="sanction-disabled-note"
                    className="inline-flex min-h-10 flex-1 cursor-not-allowed items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg opacity-50"
                    title="Sanción no disponible desde la sala"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    Sancionar
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Admin Voice Chat - 2-way audio with the table */}
      <div className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-4 z-40 lg:bottom-6 lg:right-6">
        <VoiceChat
          roomName={roomId}
          username="Soporte"
          showSpeakers={true}
        />
      </div>
    </div>
  );
}
