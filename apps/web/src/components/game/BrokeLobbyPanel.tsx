'use client'

import { useState } from 'react'
import type { Room } from '@colyseus/sdk'
import { AlertCircle, Eye, LogOut } from 'lucide-react'

export type LobbyStatus = '' | 'broke_choosing' | 'spectator_vote' | 'broke_rejected' | 'spectator' | 'recharge_pending'

/** Estado de la sala de espera publicado por el servidor para el flujo sin saldo. */
export interface WaitingRoomLobby {
  readonly spectatorVoteTargetId: string
  readonly spectatorVotesFor: number
  readonly spectatorVotersTotal: number
  readonly spectatorVoteDeadline?: number
}

export const EMPTY_LOBBY: WaitingRoomLobby = {
  spectatorVoteTargetId: '', spectatorVotesFor: 0, spectatorVotersTotal: 0,
}

export const LOBBY_STATUS_LABEL: Record<Exclude<LobbyStatus, ''>, string> = {
  broke_choosing: 'Sin saldo',
  spectator_vote: 'Pide espectar',
  broke_rejected: 'Sin saldo',
  spectator: 'Espectador',
  recharge_pending: 'Sin saldo',
}

const action =
  'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg px-4 text-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light'
const secondary = `${action} border border-[#8b6b2e]/80 text-text-premium hover:border-brand-gold hover:text-brand-gold-light`
const voteButton =
  'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light'

export const rechargeHint = 'Para recargar, sal de la mesa y abre Billetera. Puedes hacerlo una sola vez durante la beta, sin pagar.'

/** Recuerda el voto propio mientras dure una misma votación. */
function useVoted(voteKey: string): [boolean, () => void] {
  const [votedKey, setVotedKey] = useState('')
  return [votedKey === voteKey && voteKey !== '', () => setVotedKey(voteKey)]
}

interface SelfPanelProps {
  readonly room: Room
  readonly status: Exclude<LobbyStatus, ''>
  readonly message?: string
  readonly lobby: WaitingRoomLobby
  readonly onLeave?: () => void
}

/** Opciones del propio jugador que quedó sin saldo para el pique mínimo. */
export function BrokeSelfPanel({ room, status, message, lobby, onLeave }: SelfPanelProps) {
  const leave = (
    <button type="button" onClick={onLeave ?? (() => room.send('broke-choice', { choice: 'leave' }))} className={`${action} border border-[#e74c3c]/60 text-[#f08a7e] hover:bg-[#2a0f0c]`}>
      <LogOut className="h-5 w-5" aria-hidden="true" />
      Salir de la mesa
    </button>
  )

  if (status === 'spectator_vote') {
    return (
      <div role="status" className="rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20]/70 px-4 py-3">
        <p className="text-lg font-semibold text-text-premium">Esperando que los jugadores acepten que te quedes como espectador.</p>
        <p className="mt-1 text-base text-[#d9d3bf]">
          Aceptan <span className="font-mono tabular-nums">{lobby.spectatorVotesFor}</span> de{' '}
          <span className="font-mono tabular-nums">{lobby.spectatorVotersTotal}</span>. Se necesita que acepten todos.
        </p>
      </div>
    )
  }

  if (status === 'spectator') {
    return (
      <div className="space-y-2">
        <div role="status" className="rounded-lg border border-brand-gold/70 bg-surface-leather px-4 py-3">
          <p className="flex items-center gap-2 text-lg font-semibold text-text-premium">
            <Eye className="h-5 w-5 text-brand-gold" aria-hidden="true" />
            Estás como espectador
          </p>
          <p className="mt-1 text-base text-body-warm">{rechargeHint}</p>
        </div>
        {leave}
      </div>
    )
  }

  return (
    <section aria-labelledby="sin-saldo-titulo" className="space-y-2">
      <div className="flex items-start gap-3 rounded-lg border border-[#e74c3c]/70 bg-[#2a0f0c] px-4 py-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#e74c3c]" aria-hidden="true" />
        <div className="min-w-0">
          <h3 id="sin-saldo-titulo" className="text-lg font-semibold text-[#f6d5d0]">Te quedaste sin saldo</h3>
          {message && <p className="text-base text-[#f6d5d0]">{message}</p>}
          {status === 'broke_rejected' && (
            <p className="mt-1 text-base text-[#f6d5d0]">Los jugadores no aceptaron que te quedes como espectador.</p>
          )}
          <p className="mt-1 text-sm text-[#d9d3bf]">Si no eliges en un minuto, saldrás de la mesa.</p>
        </div>
      </div>
      <p className="text-base text-body-warm">{rechargeHint}</p>
      {status === 'broke_choosing' && (
        <button type="button" onClick={() => room.send('broke-choice', { choice: 'spectate' })} className={secondary}>
          <Eye className="h-5 w-5" aria-hidden="true" />
          Quedarme como espectador
        </button>
      )}
      {leave}
    </section>
  )
}

interface VotePanelProps {
  readonly room: Room
  readonly lobby: WaitingRoomLobby
  readonly nicknameOf: (id: string) => string
}

/** Votación de los jugadores activos para que alguien sin saldo se quede mirando. */
export function SpectatorVotePanel({ room, lobby, nicknameOf }: VotePanelProps) {
  const [voted, markVoted] = useVoted(lobby.spectatorVoteTargetId)
  if (!lobby.spectatorVoteTargetId) return null
  const title = `${nicknameOf(lobby.spectatorVoteTargetId)} pide quedarse como espectador`
  const vote = (approve: boolean) => { room.send('spectator-vote', { approve }); markVoted() }
  return (
    <section aria-label={title} className="rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20]/70 px-4 py-3">
      <p className="text-lg font-semibold text-text-premium">{title}</p>
      <p className="text-sm text-[#bdb7a6]">Se queda solo si aceptan todos. No votar cuenta como rechazo.</p>
      {voted ? (
        <p className="mt-2 text-base font-semibold text-[#7fe0a6]">Voto registrado</p>
      ) : (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => vote(false)} className={`${voteButton} border-[#e74c3c]/60 text-[#f08a7e] hover:bg-[#2a0f0c]`}>Rechazar</button>
          <button type="button" onClick={() => vote(true)} className={`${voteButton} border-[#2ecc71]/60 text-[#7fe0a6] hover:bg-[#0a2c20]`}>Aceptar</button>
        </div>
      )}
    </section>
  )
}
