'use client'

import { useEffect, useState } from 'react'
import type { Room } from '@colyseus/sdk'
import { AlertCircle, Clock, Eye, LogOut, Wallet } from 'lucide-react'

export type LobbyStatus = '' | 'broke_choosing' | 'spectator_vote' | 'broke_rejected' | 'spectator' | 'recharge_pending'

/** Estado de la sala de espera publicado por el servidor para el flujo sin saldo. */
export interface WaitingRoomLobby {
  readonly spectatorVoteTargetId: string
  readonly spectatorVotesFor: number
  readonly spectatorVotersTotal: number
  readonly rechargeWaitVoting: boolean
  readonly rechargeWaitTargetIds: readonly string[]
  readonly rechargeWaitVotesWait: number
  readonly rechargeWaitVotesNoWait: number
  readonly rechargeWaitVotersTotal: number
  readonly rechargeWaitMinutes: number
  readonly rechargeWaitUntil: number
  readonly rechargeWaitVoteDeadline?: number
  readonly spectatorVoteDeadline?: number
}

export const EMPTY_LOBBY: WaitingRoomLobby = {
  spectatorVoteTargetId: '', spectatorVotesFor: 0, spectatorVotersTotal: 0,
  rechargeWaitVoting: false, rechargeWaitTargetIds: [], rechargeWaitVotesWait: 0, rechargeWaitVotesNoWait: 0,
  rechargeWaitVotersTotal: 0, rechargeWaitMinutes: 0, rechargeWaitUntil: 0,
}

export const LOBBY_STATUS_LABEL: Record<Exclude<LobbyStatus, ''>, string> = {
  broke_choosing: 'Sin saldo',
  spectator_vote: 'Pide espectar',
  broke_rejected: 'Sin saldo',
  spectator: 'Espectador',
  recharge_pending: 'Recarga en revisión',
}

const action =
  'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg px-4 text-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light'
const secondary = `${action} border border-[#8b6b2e]/80 text-text-premium hover:border-brand-gold hover:text-brand-gold-light`
const voteButton =
  'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light'

function minutesLeft(until: number): number {
  return Math.max(0, Math.ceil((until - Date.now()) / 60_000))
}

/** Reloj de minutos restantes; se actualiza cada 15 s. */
function useMinutesLeft(until: number): number {
  const [left, setLeft] = useState(() => minutesLeft(until))
  useEffect(() => {
    setLeft(minutesLeft(until))
    if (!until) return
    const id = setInterval(() => setLeft(minutesLeft(until)), 15_000)
    return () => clearInterval(id)
  }, [until])
  return left
}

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
  readonly onRecharge: () => void
  readonly onLeave?: () => void
}

/** Opciones del propio jugador que quedó sin saldo para el pique mínimo. */
export function BrokeSelfPanel({ room, status, message, lobby, onRecharge, onLeave }: SelfPanelProps) {
  const left = useMinutesLeft(lobby.rechargeWaitUntil)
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

  if (status === 'recharge_pending' || status === 'spectator') {
    return (
      <div className="space-y-2">
        <div role="status" className="rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20]/70 px-4 py-3">
          <p className="flex items-center gap-2 text-lg font-semibold text-text-premium">
            {status === 'recharge_pending'
              ? <><Clock className="h-5 w-5 text-[#c5a059]" aria-hidden="true" />Recarga en revisión</>
              : <><Eye className="h-5 w-5 text-[#c5a059]" aria-hidden="true" />Estás como espectador</>}
          </p>
          <p className="mt-1 text-base text-[#d9d3bf]">
            {status === 'recharge_pending'
              ? 'Puedes mirar la mesa. Volverás a jugar si, después de acreditar la recarga y cobrar la banda pendiente, te alcanza para el pique.'
              : 'Puedes mirar la mesa. Para volver a jugar, recarga tu saldo.'}
          </p>
          {status === 'recharge_pending' && lobby.rechargeWaitVoting && (
            <p className="mt-1 text-base text-[#d9d3bf]">Los jugadores están decidiendo si te esperan.</p>
          )}
          {status === 'recharge_pending' && lobby.rechargeWaitUntil > 0 && (
            <p className="mt-1 text-base text-[#d9d3bf]">
              Te esperan <span className="font-mono tabular-nums text-text-premium">{lobby.rechargeWaitMinutes} minutos</span>
              {' '}(quedan <span className="font-mono tabular-nums">{left}</span>).
            </p>
          )}
        </div>
        {status === 'spectator' && (
          <button type="button" onClick={onRecharge} className={`${action} bg-brand-gold font-bold text-[#0a0a0a] hover:bg-brand-gold-light`}>
            <Wallet className="h-5 w-5" aria-hidden="true" />
            Recargar para seguir jugando
          </button>
        )}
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
            <p className="mt-1 text-base text-[#f6d5d0]">Los jugadores no aceptaron que te quedes como espectador. Puedes recargar o salir.</p>
          )}
          <p className="mt-1 text-sm text-[#d9d3bf]">Si no eliges en un minuto, saldrás de la mesa.</p>
        </div>
      </div>
      <button type="button" onClick={onRecharge} className={`${action} bg-brand-gold font-bold text-[#0a0a0a] hover:bg-brand-gold-light`}>
        <Wallet className="h-5 w-5" aria-hidden="true" />
        Recargar para seguir jugando
      </button>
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

/** Votación de espera por una recarga en revisión, o aviso de la espera acordada. */
export function RechargeWaitPanel({ room, lobby, nicknameOf }: VotePanelProps) {
  const voteKey = lobby.rechargeWaitVoting ? `${lobby.rechargeWaitTargetIds.join(',')}` : ''
  const [voted, markVoted] = useVoted(voteKey)
  const left = useMinutesLeft(lobby.rechargeWaitUntil)
  if (lobby.rechargeWaitTargetIds.length === 0) return null
  const names = lobby.rechargeWaitTargetIds.map(nicknameOf).join(', ')

  if (!lobby.rechargeWaitVoting) {
    if (!lobby.rechargeWaitUntil) return null
    return (
      <p role="status" className="rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20]/70 px-4 py-3 text-base text-[#d9d3bf]">
        Esperando la recarga de {names}: quedan <span className="font-mono tabular-nums text-text-premium">{left}</span> min.
      </p>
    )
  }

  const title = `¿Esperamos la recarga de ${names}?`
  const send = (payload: { choice: 'wait'; minutes: 5 | 10 | 15 } | { choice: 'no_wait' }) => {
    room.send('recharge-wait-vote', payload)
    markVoted()
  }
  return (
    <section aria-label={title} className="rounded-lg border border-[#8b6b2e]/70 bg-[#0a2c20]/70 px-4 py-3">
      <p className="text-lg font-semibold text-text-premium">{title}</p>
      <p className="text-sm text-[#bdb7a6]">
        Gana la opción con más votos; si empatan, no se espera. El tiempo lo fija el primero que vota esperar.
      </p>
      <p className="mt-1 text-sm text-[#bdb7a6]">
        Esperar <span className="font-mono tabular-nums">{lobby.rechargeWaitVotesWait}</span> · No esperar{' '}
        <span className="font-mono tabular-nums">{lobby.rechargeWaitVotesNoWait}</span> · de{' '}
        <span className="font-mono tabular-nums">{lobby.rechargeWaitVotersTotal}</span>
      </p>
      {voted ? (
        <p className="mt-2 text-base font-semibold text-[#7fe0a6]">Voto registrado</p>
      ) : (
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([5, 10, 15] as const).map((minutes) => (
            <button key={minutes} type="button" onClick={() => send({ choice: 'wait', minutes })} className={`${voteButton} border-[#8b6b2e]/80 font-mono tabular-nums text-text-premium hover:border-brand-gold`}>
              Esperar {minutes} min
            </button>
          ))}
          <button type="button" onClick={() => send({ choice: 'no_wait' })} className={`${voteButton} border-[#e74c3c]/60 text-[#f08a7e] hover:bg-[#2a0f0c]`}>
            No esperar
          </button>
        </div>
      )}
    </section>
  )
}
