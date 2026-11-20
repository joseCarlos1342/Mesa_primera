'use client';

import { useEffect, useState, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { client } from '@/lib/colyseus';
import { Room } from '@colyseus/sdk';
import { ArrowLeft, Eye, UserX, VolumeX, Loader2, Users, AlertTriangle, Shield, X } from 'lucide-react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ManoIcon } from '@/components/game/ManoIcon';
import { generateSupervisionToken } from '@/app/actions/admin-supervision';
import { createSanction, type SanctionInput } from '@/app/actions/admin-sanctions';

const VoiceChat = dynamic(
  () => import('@/components/VoiceChat').then(mod => mod.VoiceChat),
  { ssr: false }
);

export default function SpectatePage() {
  const params = useParams();
  const _router = useRouter();
  const roomId = params.roomId as string;

  const [room, setRoom] = useState<Room | null>(null);
  const [mutedPlayerIds, setMutedPlayerIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [gameState, setGameState] = useState({
    players: [] as any[],
    phase: 'LOBBY',
    pot: 0,
    piquePot: 0,
    dealerId: '',
    lastAction: '',
    countdown: -1,
  });

  // Sanction modal state
  const [sanctionModal, setSanctionModal] = useState<{
    open: boolean;
    playerId: string;
    playerName: string;
    playerUserId: string;
  }>({ open: false, playerId: '', playerName: '', playerUserId: '' });
  const [sanctionType, setSanctionType] = useState<'full_suspension' | 'game_suspension' | 'permanent_ban'>('game_suspension');
  const [sanctionReason, setSanctionReason] = useState('');
  const [sanctionDuration, setSanctionDuration] = useState('7');
  const [sanctionDurationUnit, setSanctionDurationUnit] = useState<'days' | 'months'>('days');
  const [sanctionSubmitting, setSanctionSubmitting] = useState(false);
  const [sanctionResult, setSanctionResult] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const hasJoined = useRef(false);

  useEffect(() => {
    if (!roomId || hasJoined.current) return;
    hasJoined.current = true;

    let activeRoom: Room | undefined;

    async function joinAsSpectator() {
      try {
        // Generate a one-time supervision token from the server
        const { token } = await generateSupervisionToken(roomId);
        const joinedRoom = await client.joinById(roomId, {
          spectator: true,
          supervisionToken: token,
        });
        activeRoom = joinedRoom;
        setRoom(joinedRoom);

        joinedRoom.onStateChange((state: any) => {
          const playersArray: any[] = [];
          state.players.forEach((player: any) => {
            playersArray.push(player);
          });

          setGameState({
            phase: state.phase,
            pot: state.pot,
            piquePot: state.piquePot || 0,
            dealerId: state.dealerId,
            lastAction: state.lastAction || '',
            countdown: state.countdown,
            players: playersArray,
          });
        });

        joinedRoom.onError((code, message) => {
          setError(message || 'Error de conexión');
        });

        joinedRoom.onMessage('admin:moderation-state', (data: { mutedPlayerIds?: string[] }) => {
          setMutedPlayerIds(new Set(data.mutedPlayerIds || []));
        });
        joinedRoom.onMessage('admin:unmuted', (data: { playerId: string }) => {
          setMutedPlayerIds((current) => {
            const next = new Set(current);
            next.delete(data.playerId);
            return next;
          });
        });

        joinedRoom.onLeave(() => {
          setError('Desconectado de la sala');
        });
      } catch (err: any) {
        setError(err.message || 'No se pudo conectar a la sala');
      } finally {
        setLoading(false);
      }
    }

    joinAsSpectator();

    return () => {
      if (activeRoom) activeRoom.leave(true);
    };
  }, [roomId]);

  function handleKick(playerId: string) {
    if (!room) return;
    if (confirm('¿Retirar a este jugador de la mesa?')) {
      room.send('admin:kick', { playerId });
    }
  }

  function handleMute(playerId: string) {
    if (!room) return;
    room.send(mutedPlayerIds.has(playerId) ? 'admin:unmute' : 'admin:mute', { playerId, reason: 'Moderación de voz' });
  }

  function handleBan(playerId: string) {
    if (!room) return;
    // Find the player to populate the modal
    const player = gameState.players.find(p => p.id === playerId);
    setSanctionModal({
      open: true,
      playerId,
      playerName: player?.nickname || 'Jugador',
      playerUserId: player?.supabaseUserId || '',
    });
    setSanctionResult(null);
    setSanctionReason('');
    setSanctionType('game_suspension');
    setSanctionDuration('7');
    setSanctionDurationUnit('days');
  }

  async function handleSanctionSubmit() {
    setSanctionSubmitting(true);
    setSanctionResult(null);

    try {
      // Calculate expiration
      let expiresAt: string | undefined;
      if (sanctionType !== 'permanent_ban') {
        const durationNum = parseInt(sanctionDuration, 10) || 7;
        const ms = sanctionDurationUnit === 'months'
          ? durationNum * 30 * 24 * 60 * 60 * 1000
          : durationNum * 24 * 60 * 60 * 1000;
        expiresAt = new Date(Date.now() + ms).toISOString();
      }

      const input: SanctionInput = {
        userId: sanctionModal.playerUserId,
        sanctionType,
        reason: sanctionReason || 'Sin motivo especificado',
        expiresAt,
        sourceRoomId: roomId,
      };

      await createSanction(input);

      // Also kick from the room immediately
      if (room) {
        room.send('admin:kick', { playerId: sanctionModal.playerId });
      }

      setSanctionResult({ type: 'success', msg: 'Sanción aplicada exitosamente' });
      setTimeout(() => setSanctionModal(prev => ({ ...prev, open: false })), 1500);
    } catch (e: any) {
      setSanctionResult({ type: 'error', msg: e.message || 'Error al aplicar sanción' });
    } finally {
      setSanctionSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="size-6 animate-spin text-adm-fg-muted" />
      </div>
    );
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

  const { players, phase, pot, piquePot, dealerId, lastAction } = gameState;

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
            Mesa: <span className="break-all font-mono text-xs tabular-nums text-adm-fg">{roomId}</span>
          </p>
        </div>

        {/* Game Status */}
        <div className="flex flex-wrap gap-3">
          <div className="min-w-0 rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
            <p className="text-xs font-medium text-adm-fg-muted">Fase</p>
            <p className="mt-1 font-mono text-[15px] tabular-nums text-adm-fg">{phase}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
            <p className="text-xs font-medium text-adm-fg-muted">Pozo</p>
            <p className="mt-1 font-mono text-[15px] tabular-nums text-adm-fg">${pot + piquePot}</p>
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

      {/* Last Action */}
      {lastAction && (
        <div className="rounded-xl border border-adm-line bg-adm-surface px-4 py-3">
          <p className="mb-1 text-xs font-medium text-adm-fg-muted">Última Acción</p>
          <p className="font-medium text-adm-fg">{lastAction}</p>
        </div>
      )}

      {/* Players Grid */}
      <div>
        <div className="flex items-center gap-2 mb-4">
          <Users className="size-4 text-adm-fg-muted" />
          <h2 className="text-base font-semibold text-adm-fg">Jugadores en Mesa</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {players.map((p) => {
            const isDealer = p.id === dealerId;
            return (
              <div
                key={p.id}
                className={`rounded-xl border p-4 transition-colors ${
                  p.connected
                    ? p.isFolded
                      ? 'border-adm-line bg-adm-surface-2 opacity-50'
                      : 'border-adm-line bg-adm-surface'
                    : 'border-adm-danger/30 bg-adm-danger/10 opacity-40'
                }`}
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${p.connected ? 'bg-adm-success' : 'bg-adm-danger'}`} />
                      <span className="font-medium text-adm-fg">{p.nickname}</span>
                      {isDealer && (
                        <ManoIcon size="xs" />
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-xs text-adm-fg-muted">
                      <span>Fichas: <span className="font-mono tabular-nums text-adm-fg">${p.chips}</span></span>
                      <span>Cartas: <span className="font-mono tabular-nums text-adm-fg">{p.cardCount}</span></span>
                      {p.isFolded && <span className="text-sm font-medium text-adm-danger">BOTADO</span>}
                    </div>
                  </div>
                </div>

                {/* Moderation Buttons */}
                <div className="flex gap-2 mt-3 pt-3 border-t border-adm-line">
                  <button
                    onClick={() => handleMute(p.id)}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover"
                     title={mutedPlayerIds.has(p.id) ? 'Reactivar voz' : 'Silenciar voz'}
                  >
                    <VolumeX className="w-3.5 h-3.5" />
                     {mutedPlayerIds.has(p.id) ? 'Unmute' : 'Mute'}
                  </button>
                  <button
                    onClick={() => handleKick(p.id)}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover hover:text-adm-danger"
                    title="Retirar de la mesa"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    Kick
                  </button>
                  <button
                    onClick={() => handleBan(p.id)}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-adm-line-strong bg-adm-surface px-2 text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover hover:text-adm-danger"
                    title="Aplicar sanción"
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

      {/* Sanction Modal */}
      {sanctionModal.open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-6">
          <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl border border-adm-line-strong bg-adm-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-xl sm:max-w-md sm:rounded-xl sm:pb-5">
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-3">
                <Shield className="size-5 text-adm-danger" />
                <h3 className="text-base font-semibold text-adm-fg">Aplicar Sanción</h3>
              </div>
              <button
                onClick={() => setSanctionModal(prev => ({ ...prev, open: false }))}
                className="rounded-[6px] p-2 text-adm-fg-muted transition-colors hover:bg-adm-hover hover:text-adm-fg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-adm-fg-muted text-sm mb-6">
              Jugador: <span className="font-medium text-adm-fg">{sanctionModal.playerName}</span>
            </p>

            {/* Sanction Type */}
            <div className="space-y-3 mb-5">
              <label className="text-xs font-medium text-adm-fg-muted">Tipo de Sanción</label>
              <div className="space-y-2">
                {[
                  { value: 'game_suspension' as const, label: 'Suspensión de Juego', desc: 'No puede unirse a mesas' },
                  { value: 'full_suspension' as const, label: 'Suspensión Total', desc: 'No puede iniciar sesión' },
                  { value: 'permanent_ban' as const, label: 'Veto Permanente', desc: 'Acceso bloqueado indefinidamente' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => setSanctionType(opt.value)}
                    className={`w-full rounded-[6px] border px-3 py-2.5 text-left transition-colors ${
                      sanctionType === opt.value
                        ? 'border-adm-accent bg-adm-accent/10 text-adm-fg'
                        : 'border-adm-line-strong bg-adm-surface text-adm-fg-muted hover:bg-adm-hover'
                    }`}
                  >
                    <p className="text-[13px] font-medium">{opt.label}</p>
                    <p className="text-xs text-adm-fg-muted">{opt.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Duration (for non-permanent) */}
            {sanctionType !== 'permanent_ban' && (
              <div className="flex gap-3 mb-5">
                <div className="flex-1">
                  <label className="text-xs font-medium text-adm-fg-muted mb-2 block">Duración</label>
                  <input
                    type="number"
                    min="1"
                    max="365"
                    value={sanctionDuration}
                    onChange={(e) => setSanctionDuration(e.target.value)}
                    className="w-full rounded-[6px] border border-adm-line-strong bg-adm-surface px-3 text-sm text-adm-fg focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 h-10"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs font-medium text-adm-fg-muted mb-2 block">Unidad</label>
                  <select
                    value={sanctionDurationUnit}
                    onChange={(e) => setSanctionDurationUnit(e.target.value as 'days' | 'months')}
                    className="w-full rounded-[6px] border border-adm-line-strong bg-adm-surface px-3 text-sm text-adm-fg focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 h-10"
                  >
                    <option value="days">Días</option>
                    <option value="months">Meses</option>
                  </select>
                </div>
              </div>
            )}

            {/* Reason */}
            <div className="mb-6">
              <label className="text-xs font-medium text-adm-fg-muted mb-2 block">Motivo</label>
              <textarea
                value={sanctionReason}
                onChange={(e) => setSanctionReason(e.target.value)}
                placeholder="Describe el motivo de la sanción..."
                rows={3}
                className="w-full rounded-[6px] border border-adm-line-strong bg-adm-surface px-3 text-sm text-adm-fg focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 resize-none py-2 placeholder:text-adm-fg-subtle"
              />
            </div>

            {/* Result message */}
            {sanctionResult && (
              <div className={`mb-4 rounded-[6px] px-3 py-2.5 text-sm font-medium ${
                sanctionResult.type === 'success'
                  ? 'border border-adm-success/30 bg-adm-success/10 text-adm-success'
                  : 'border border-adm-danger/30 bg-adm-danger/10 text-adm-danger'
              }`}>
                {sanctionResult.msg}
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap gap-3">
              <button
                onClick={() => setSanctionModal(prev => ({ ...prev, open: false }))}
                className="h-10 flex-1 rounded-[6px] border border-adm-line-strong bg-adm-surface text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover"
              >
                Cancelar
              </button>
              <button
                onClick={handleSanctionSubmit}
                disabled={sanctionSubmitting || !sanctionReason.trim()}
                className="h-10 flex-1 rounded-[6px] bg-adm-danger text-[13px] font-medium text-white transition-colors hover:bg-adm-danger/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sanctionSubmitting ? 'Aplicando...' : 'Aplicar Sanción'}
              </button>
            </div>
          </div>
        </div>
      )}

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
