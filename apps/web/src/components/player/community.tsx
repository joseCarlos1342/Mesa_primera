'use client'

import { createContext, useContext, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { MessagesSquare, UsersRound } from 'lucide-react'
import { getBlockingBrowserRequirements } from '@/lib/browser-requirements'
import { useCommunity, type Community, type Member } from '@/hooks/use-community'
import { formatChips } from '@/utils/format'
import { PlayerAvatar } from './PlayerAvatar'
import { playerButton } from './PlayerUI'
import { CommunityChat } from './community-chat'

type Context = Community & {
  target: Member | null
  choose: (player: Member | null) => void
  remember: (roomId: string) => void
}
const CommunityContext = createContext<Context | null>(null)
export const usePlayerCommunity = () => useContext(CommunityContext)
const compact = 'min-h-11 rounded-lg border border-brand-gold/60 px-3 text-base font-semibold text-brand-gold-light hover:border-brand-gold focus-visible:outline-2 disabled:opacity-60'

export function CommunityProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const router = useRouter()
  const [target, choose] = useState<Member | null>(null)
  const community = useCommunity(userId, false, ({ roomId, entry }) => {
    sessionStorage.removeItem('returnOnly_' + roomId)
    sessionStorage.setItem('minEntry_' + roomId, String(entry))
    router.push('/play/' + encodeURIComponent(roomId))
  })
  function remember(roomId: string) {
    if (!target) return
    sessionStorage.setItem('inviteAfterJoin_' + roomId, JSON.stringify({
      key: target.key, expires: Date.now() + 60_000, owner: userId,
    }))
    choose(null)
  }
  const { invite, send, setNotice, notice, open } = community
  function answer(accept: boolean) {
    if (!invite) return
    if (accept) {
      const issue = getBlockingBrowserRequirements()[0]
      if (issue) return setNotice(issue.hint)
      if (window.matchMedia?.('(orientation: portrait)').matches) {
        return setNotice('Gira el teléfono en horizontal y pulsa Aceptar.')
      }
    }
    send('answer', { id: invite.id, accept })
  }
  const invitation = invite && (
    <section role="status" className="rounded-xl border border-brand-gold bg-surface-wood p-4 text-base shadow-xl">
      <p className="font-semibold text-text-premium">{invite.from} te invita a {invite.table}</p>
      <p className="py-2 text-text-premium">Entrada {formatChips(invite.entry)} fichas · Pique {formatChips(invite.pique)} fichas</p>
      <div className="flex gap-3">
        <button type="button" className={compact} onClick={() => answer(false)}>Rechazar</button>
        <button type="button" className={playerButton.primary + ' flex-1'} onClick={() => answer(true)}>Aceptar</button>
      </div>
    </section>
  )
  return <CommunityContext.Provider value={{ ...community, target, choose, remember }}>
    {children}
    {open ? <CommunityChat community={community} invitation={invitation} /> : (notice || invitation) &&
      <div className="fixed inset-x-3 top-5 z-[270] mx-auto max-w-md">
        {invitation}
        {notice && <p role="status" className="rounded-lg border border-brand-gold/60 bg-surface-wood p-3 text-text-premium">{notice}</p>}
      </div>}
  </CommunityContext.Provider>
}

export function CommunityHeader() {
  const data = usePlayerCommunity()
  if (!data || data.presence?.blocked) return null
  return <div className="mx-auto flex max-w-[72rem] flex-wrap items-center justify-between gap-x-2 border-t border-brand-gold/20 px-4 text-base sm:px-6 lg:px-14">
    <span className="flex items-center gap-2 tabular-nums text-text-premium">
      <UsersRound size={19} aria-hidden="true" />
      {data.presence ? data.presence.online + ' en línea' : data.offline ? 'Sin conexión' : 'Conectando…'}
    </span>
    {data.offline ? <button type="button" className="min-h-11 text-brand-gold-light" onClick={data.retry}>Reintentar</button>
      : <button type="button" onClick={data.show} disabled={!data.presence}
          className="flex min-h-11 items-center gap-1.5 font-semibold text-brand-gold-light focus-visible:outline-2">
          <MessagesSquare aria-hidden="true" size={20} /> Chat global
          {data.unread > 0 && <span aria-label={data.unread + ' sin leer'} className="rounded-full bg-brand-gold px-2 font-mono text-black">{data.unread}</span>}
        </button>}
  </div>
}

export function AvailablePlayers({ players, select }: { players: Member[]; select: (player: Member) => void }) {
  return players.length === 0
    ? <p className="py-3 text-base text-text-muted-warm">Todavía no hay otros jugadores buscando mesa.</p>
    : <ul className="max-h-64 divide-y divide-brand-gold/20 overflow-y-auto">
      {players.map(player => <li key={player.key} className="flex items-center gap-3 py-2">
        <PlayerAvatar name={player.name} avatar={player.avatar} size={36} />
        <span className="min-w-0 flex-1 truncate text-lg">{player.name}</span>
        <button type="button" className={compact} aria-label={'Invitar a ' + player.name} onClick={() => select(player)}>Invitar</button>
      </li>)}
    </ul>
}

export function CommunityPanel() {
  const data = usePlayerCommunity()
  if (!data?.presence || data.presence.blocked) return null
  return <CommunityContent data={data} />
}

function CommunityContent({ data }: { data: Context }) {
  const router = useRouter()
  const state = data.presence!
  const { target, choose } = data
  return <section aria-label="Comunidad" className="my-5 border-b border-brand-gold/30 pb-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-display text-2xl font-bold">¿Quién juega?</h2>
      <button type="button" className={compact + ' aria-pressed:bg-surface-leather'} aria-pressed={state.searching}
        onClick={() => data.send('search', !state.searching)}>{state.searching ? 'Dejar de buscar' : 'Busco mesa'}</button>
    </div>
    <div className="mt-2 flex flex-wrap gap-x-4 border-b border-brand-gold/20 pb-2 text-base tabular-nums text-text-body-warm">
      <span>{state.seated} en mesas</span>
      <span>{state.available.length} buscando mesa</span>
    </div>
    {target ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <p>Elige una mesa para invitar a {target.name}.</p>
      <button type="button" className={compact} onClick={() => choose(null)}>Cancelar invitación</button>
    </div> : <AvailablePlayers players={state.available.filter(p => p.key !== state.searchKey)}
      select={player => { choose(player); router.push('/lobby') }} />}
  </section>
}
