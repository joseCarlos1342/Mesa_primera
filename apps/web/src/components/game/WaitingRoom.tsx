'use client'

import type { Room } from '@colyseus/sdk'
import { AlertCircle, Check, Loader2 } from 'lucide-react'
import { formatChips } from '@/utils/format'
import { TransferModal } from '@/components/wallet/TransferModal'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { TableFriend } from '@/components/player/player-directory'
import { WaitingInvites } from './waiting-invites'
import { TableSurface } from './TableSurface'
import styles from './waiting-room.module.css'
import {
  BrokeSelfPanel, EMPTY_LOBBY, LOBBY_STATUS_LABEL, rechargeHint, SpectatorVotePanel,
  type LobbyStatus, type WaitingRoomLobby,
} from './BrokeLobbyPanel'

export type { LobbyStatus, WaitingRoomLobby } from './BrokeLobbyPanel'

export interface WaitingPlayer {
  readonly id: string
  readonly nickname: string
  readonly chips: number
  readonly isWaiting?: boolean
  readonly connected?: boolean
  readonly isReady?: boolean
  readonly avatarUrl?: string | null
  /** Flujo del jugador sin saldo ("" si juega normalmente). */
  readonly lobbyStatus?: LobbyStatus | string
}

interface WaitingRoomProps {
  readonly room: Room | null
  readonly communityUserId?: string
  readonly players: readonly WaitingPlayer[]
  readonly maxPlayers?: number
  readonly requiredPlayers: number
  readonly countdown: number
  readonly minEntry?: number
  readonly minPique: number
  readonly proposedPique: number
  readonly proposedPiqueBy: string
  readonly piqueVotesFor: number
  readonly piqueVotesAgainst: number
  readonly piqueVotersTotal: number
  readonly hasVotedPique: boolean
  readonly onVoted: () => void
  readonly showPiqueOptions: boolean
  readonly onTogglePiqueOptions: (open: boolean) => void
  readonly insufficientBalance: { message: string } | null
  readonly onLeave?: () => void
  /** Votaciones y espera por jugadores sin saldo. */
  readonly lobby?: WaitingRoomLobby
}

const PIQUE_OPTIONS = [500_000, 1_000_000, 2_000_000, 5_000_000] as const

const smallButton =
  'inline-flex min-h-11 items-center justify-center rounded-lg border px-4 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light disabled:cursor-not-allowed disabled:opacity-40'

/**
 * Sala de espera sobre la misma superficie de la mesa: pique y votación,
 * jugadores con su estado escrito y un único botón dorado "Estoy listo".
 * Pensada para caber en un teléfono en horizontal (844×390) sin desplazarse.
 */
export function WaitingRoom({
  room,
  communityUserId,
  players,
  maxPlayers = 7,
  requiredPlayers,
  countdown,
  minEntry = 5_000_000,
  minPique,
  proposedPique,
  proposedPiqueBy,
  piqueVotesFor,
  piqueVotesAgainst,
  piqueVotersTotal,
  hasVotedPique,
  onVoted,
  showPiqueOptions,
  onTogglePiqueOptions,
  insufficientBalance,
  onLeave,
  lobby = EMPTY_LOBBY,
}: WaitingRoomProps) {
  const me = players.find((p) => p.id === room?.sessionId)
  const myLobbyStatus = (me?.lobbyStatus || '') as LobbyStatus
  // Al reconectar puede llegar la sala antes de que el motor confirme el asiento.
  const activePlayers = players.filter((p) => !p.lobbyStatus && p.connected !== false && !p.isWaiting)
  const mySeat = me && activePlayers.includes(me) ? me : null
  const recipients = activePlayers
    .filter(p => p.id !== me?.id)
    .map(p => ({ id: p.id, username: p.nickname }))
  const readyCount = activePlayers.filter((p) => p.isReady).length
  const enoughPlayers = activePlayers.length >= requiredPlayers
  const nicknameOf = (id: string) => players.find((p) => p.id === id)?.nickname || 'Jugador'
  const counting = countdown > 0 && countdown <= 5
  const proposer = players.find((p) => p.id === proposedPiqueBy)?.nickname || 'Jugador'
  const banda = minPique >= 1_000_000 ? 500_000 : 200_000

  const statusLine = !enoughPlayers
    ? requiredPlayers - activePlayers.length === 1
      ? `Falta 1 jugador para empezar (mínimo ${requiredPlayers}).`
      : `Faltan ${requiredPlayers - activePlayers.length} jugadores para empezar (mínimo ${requiredPlayers}).`
    : counting
      ? null
      : readyCount < activePlayers.length
        ? `Listos ${readyCount} de ${activePlayers.length}`
        : null

  return (
    <div data-testid="waiting-room" className="relative flex min-h-[100dvh] w-full flex-1 items-center justify-center overflow-hidden" style={{ backgroundColor: '#120806' }}>
      <TableSurface />

      <section
        aria-labelledby="sala-espera-titulo"
        className={`${styles.panel} relative z-10 mx-3 my-16 grid w-full max-w-5xl gap-4 rounded-xl border border-border-brass bg-surface-wood/95 p-4 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(240,170,105,0.28)] landscape:my-14 landscape:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] landscape:gap-6 landscape:p-4 md:p-7 lg:my-20 lg:landscape:p-8`}
      >
        {/* Columna 1: título, pique y acción */}
        <div className={`${styles.actions} flex min-w-0 flex-col gap-4`}>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <div>
              <h2 id="sala-espera-titulo" className="font-display text-[1.75rem] font-bold leading-tight text-text-premium md:text-[2.25rem] [@media(max-height:480px)]:text-[clamp(1rem,3vw,1.375rem)]">
                Sala de espera
              </h2>
            </div>
            {room && mySeat && countdown === -1 && (
              <TransferModal balance={mySeat.chips} table={{ room, recipients, minEntry }}
                className={`${smallButton} gap-2 [@media(max-height:480px)]:px-2 [@media(max-width:760px)]:[&_svg]:hidden [@media(max-width:760px)]:text-sm [@media(max-height:350px)]:min-h-[44px] border-brand-gold-dark text-text-premium hover:border-brand-gold`} />
            )}
          </div>

          <div className="rounded-lg border border-[#8b6b2e]/60 bg-[#0a2c20]/70 px-4 py-3 [@media(max-height:480px)]:px-2 [@media(max-height:480px)]:py-1 [@media(max-height:480px)]:[&_p]:leading-tight">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 [@media(max-height:480px)]:gap-y-0">
              <p className="text-base text-[#d9d3bf]">
                Pique mínimo{' '}
                <span className="ml-1 font-mono text-2xl font-medium tabular-nums text-text-premium [@media(max-height:480px)]:text-base">{formatChips(minPique)} fichas</span>
              </p>
              <p className="text-sm text-[#bdb7a6]">
                Banda <span className="font-mono tabular-nums">{formatChips(banda)}<span className="[@media(max-width:660px)]:sr-only"> fichas</span></span> por jugador
              </p>
            </div>

            <p className="mt-1 text-sm font-semibold text-brand-gold-light [@media(max-height:480px)]:mt-0.5">Máx. 100.000<span className="[@media(max-width:660px)]:sr-only"> fichas</span> por jugador y mano.</p>

            {proposedPique > 0 ? (
              <div className="mt-3 border-t border-[#8b6b2e]/45 pt-3" role="status">
                <p className="text-base text-[#d9d3bf]">
                  {room?.sessionId === proposedPiqueBy ? 'Propusiste' : `${proposer} propone`}{' '}
                  <span className="font-mono font-semibold tabular-nums text-brand-gold-light">{formatChips(proposedPique)} fichas</span>
                </p>
                <p className="mt-1 text-sm text-[#bdb7a6]">
                  A favor <span className="font-mono tabular-nums text-[#7fe0a6]">{piqueVotesFor}</span> · En contra{' '}
                  <span className="font-mono tabular-nums text-[#f08a7e]">{piqueVotesAgainst}</span> · de{' '}
                  <span className="font-mono tabular-nums">{piqueVotersTotal}</span>
                </p>
                {room && mySeat && room.sessionId !== proposedPiqueBy && !hasVotedPique && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => { room.send('vote_pique', { approve: false }); onVoted() }}
                      className={`${smallButton} border-[#e74c3c]/60 text-[#f08a7e] hover:bg-[#2a0f0c]`}
                    >
                      Rechazar
                    </button>
                    <button
                      type="button"
                      onClick={() => { room.send('vote_pique', { approve: true }); onVoted() }}
                      className={`${smallButton} border-[#2ecc71]/60 text-[#7fe0a6] hover:bg-[#0a2c20]`}
                    >
                      Aceptar
                    </button>
                  </div>
                )}
                {hasVotedPique && room?.sessionId !== proposedPiqueBy && (
                  <p className="mt-1 text-sm font-semibold text-[#7fe0a6]">Voto registrado</p>
                )}
              </div>
            ) : room && mySeat && !showPiqueOptions ? (
              <button
                type="button"
                onClick={() => onTogglePiqueOptions(true)}
                className={`${smallButton} mt-2 [@media(max-height:480px)]:mt-1 border-[#8b6b2e]/80 text-text-premium hover:border-brand-gold hover:text-brand-gold-light`}
              >
                Proponer otro pique
              </button>
            ) : room && mySeat && showPiqueOptions ? (
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Nuevo pique">
                {PIQUE_OPTIONS.map((amount) => (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => { room.send('propose_pique', { amount }); onTogglePiqueOptions(false) }}
                    disabled={amount === minPique}
                    className={`${smallButton} border-[#8b6b2e]/80 font-mono tabular-nums text-text-premium hover:border-brand-gold`}
                  >
                    {formatChips(amount)} fichas
                  </button>
                ))}
                <button type="button" onClick={() => onTogglePiqueOptions(false)} className={`${smallButton} border-transparent text-[#d9d3bf] hover:text-text-premium`}>
                  Cancelar
                </button>
              </div>
            ) : null}
          </div>

          {room && (
            <div className="mt-auto shrink-0 space-y-2 [@media(max-height:480px)]:space-y-1">
              {!mySeat && !myLobbyStatus ? (
                <p role="status" className="flex min-h-14 items-center justify-center gap-2 text-lg text-text-premium">
                  <Loader2 aria-hidden="true" className="size-5 motion-safe:animate-spin" />
                  Confirmando tu asiento…
                </p>
              ) : myLobbyStatus ? (
                <BrokeSelfPanel room={room} status={myLobbyStatus} message={insufficientBalance?.message} lobby={lobby} onLeave={onLeave} />
              ) : (
              <>
              <SpectatorVotePanel key={`espectar:${lobby.spectatorVoteDeadline}`} room={room} lobby={lobby} nicknameOf={nicknameOf} />
              {insufficientBalance && (
                <div role="alert" className="flex items-start gap-3 rounded-lg border border-[#e74c3c]/70 bg-[#2a0f0c] px-4 py-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#e74c3c]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="text-base text-[#f6d5d0]">{insufficientBalance.message}</p>
                    <p className="mt-2 text-base text-body-warm">{rechargeHint}</p>
                  </div>
                </div>
              )}

              {insufficientBalance ? (
                <button type="button" disabled className="inline-flex min-h-14 w-full cursor-not-allowed items-center justify-center rounded-lg border border-[#8b6b2e]/50 text-lg font-semibold text-[#bdb7a6]">
                  Saldo insuficiente
                </button>
              ) : me?.isReady ? (
                <button
                  type="button"
                  onClick={() => room.send('toggleReady', { isReady: false })}
                  className="inline-flex min-h-14 [@media(max-height:480px)]:min-h-12 [@media(max-height:350px)]:min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#8b6b2e]/80 text-lg font-semibold text-text-premium transition-colors hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
                >
                  Ya no estoy listo
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => room.send('toggleReady', { isReady: true })}
                  className="inline-flex min-h-14 [@media(max-height:480px)]:min-h-12 [@media(max-height:350px)]:min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-brand-gold text-lg font-bold text-[#0a0a0a] shadow-[0_8px_22px_-8px_rgba(0,0,0,0.7)] transition-colors hover:bg-brand-gold-light active:bg-brand-gold-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light focus-visible:ring-offset-2 focus-visible:ring-offset-[#120806]"
                >
                  <Check className="h-5 w-5" aria-hidden="true" />
                  Estoy listo
                </button>
              )}

              <div className="min-h-7 [@media(max-height:480px)]:min-h-5" aria-live="polite">
                {counting ? (
                  <p data-testid="waiting-countdown" className="flex items-center justify-center gap-2 text-lg font-semibold text-brand-gold-light">
                    La partida empieza en
                    <span key={countdown} className="font-mono text-2xl tabular-nums text-text-premium">{countdown}</span>
                  </p>
                ) : statusLine ? (
                  <p className="flex items-center justify-center gap-2 text-center text-base text-[#d9d3bf] [@media(max-height:480px)]:text-sm [@media(max-height:480px)]:leading-tight">
                    {enoughPlayers && <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />}
                    <span>{statusLine}{enoughPlayers && <span className="[@media(max-height:480px)]:sr-only">. La partida empieza cuando todos estén listos.</span>}</span>
                  </p>
                ) : null}
              </div>
              </>
              )}
            </div>
          )}
        </div>

        {/* Columna 2: jugadores */}
        <div className={`${styles.roster} min-w-0`}>
          <div role="group" aria-labelledby="waiting-players" className="mb-2 flex min-h-11 flex-wrap items-center justify-between gap-2 [@media(max-height:350px)]:mb-1">
            <h3 id="waiting-players" className="text-lg [@media(max-width:700px)]:text-base font-semibold leading-tight text-text-premium">
              Jugadores <span className="font-mono text-base tabular-nums text-brand-gold-light">{players.length}<span className="text-text-muted-warm">/{maxPlayers}</span></span>
            </h3>
            {communityUserId && room?.roomId && mySeat &&
              countdown === -1 && players.length < (room.state?.maxPlayers ?? maxPlayers) &&
              <WaitingInvites userId={communityUserId} roomId={room.roomId} />}
          </div>
          <ul className="divide-y divide-[#8b6b2e]/30 border-y border-[#8b6b2e]/30 landscape:overflow-y-auto">
            {players.map((p) => {
              const isMe = room?.sessionId === p.id
              return (
                <li key={p.id} data-testid={`waiting-player-${p.id}`} data-ready={String(Boolean(p.isReady))} className="flex min-h-14 items-center gap-3 py-2 [@media(max-height:480px)]:min-h-12 [@media(max-height:480px)]:py-1">
                  <div className="relative flex size-[44px] shrink-0 items-center justify-center">
                    <PlayerAvatar avatar={p.avatarUrl} name={p.nickname} size={40} />
                    {!isMe && me && communityUserId && room?.roomId &&
                      <TableFriend key={p.id} userId={communityUserId} roomId={room.roomId} seat={p.id} name={p.nickname} />}
                  </div>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-lg font-semibold text-text-premium">
                      {p.nickname}
                      {isMe && <span className="ml-2 text-base font-normal text-brand-gold-light">(tú)</span>}
                    </span>
                    <span className="block font-mono text-sm tabular-nums text-text-muted-warm [overflow-wrap:anywhere]">{formatChips(p.chips)} fichas</span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2.5 py-0.5 text-sm font-semibold ${
                      p.lobbyStatus ? 'border-[#c5a059]/60 text-[#f0d78c]' : p.isReady ? 'border-[#2ecc71]/50 text-[#7fe0a6]' : 'border-[#8b6b2e]/60 text-[#bdb7a6]'
                    }`}
                  >
                    {p.lobbyStatus
                      ? LOBBY_STATUS_LABEL[p.lobbyStatus as Exclude<LobbyStatus, ''>] ?? 'Sin saldo'
                      : p.isReady ? 'Listo' : 'No listo'}
                  </span>
                </li>
              )
            })}
            {Array.from({ length: Math.max(0, Math.min(maxPlayers, requiredPlayers) - players.length) }, (_, i) => (
              <li key={`libre-${i}`} className="flex min-h-14 items-center gap-3 py-2 text-base text-[#8a8478] [@media(max-height:480px)]:min-h-12 [@media(max-height:480px)]:py-1">
                <span aria-hidden="true" className="h-10 w-10 shrink-0 rounded-full border border-dashed border-[#8b6b2e]/60" />
                Puesto libre
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  )
}
