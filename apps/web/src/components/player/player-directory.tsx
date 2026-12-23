'use client'

import { useEffect, useRef, useState } from 'react'
import { UserRoundPlus } from 'lucide-react'
import { useCommunity, type DirectoryPage, type PublicPlayer } from '@/hooks/use-community'
import { usePlayerCommunity } from './community'
import { PlayerAvatar } from './PlayerAvatar'
import { PlayerSheet } from './PlayerSheet'

type Relation = { profile?: { id?: string } | null }
type Relations = {
  friends: Relation[]
  pendingIncoming: (Relation & { friendshipId: string })[]
  pendingOutgoing: Relation[]
}
const control = 'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-lg border border-border-brass px-3 text-base font-semibold text-brand-gold-light hover:border-brand-gold focus-visible:outline-2 disabled:opacity-60'

function PlayerRow({ player, relations, refresh }: { player: PublicPlayer; relations: Relations; refresh?: () => void }) {
  const matches = (item: Relation) => item.profile?.id === player.id
  const incoming = relations.pendingIncoming.find(matches)
  const [confirmed, setConfirmed] = useState<'Amigos' | 'Enviada' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const lock = useRef(false)
  const state = relations.friends.some(matches) ? 'Amigos' : confirmed ??
    (relations.pendingOutgoing.some(matches) ? 'Enviada' : null)
  const label = incoming ? 'Aceptar' : 'Añadir'

  async function request() {
    if (lock.current || state) return
    lock.current = true
    setBusy(true)
    setError(false)
    try {
      const actions = await import('@/app/actions/social-actions')
      const result = incoming ? await actions.acceptFriendRequest(incoming.friendshipId) : await actions.sendFriendRequest(player.id)
      if (!result.success) throw new Error()
      setConfirmed(incoming ? 'Amigos' : 'Enviada')
      refresh?.()
    } catch { setError(true) }
    finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <div className="py-3">
    <div className="flex items-center gap-2 sm:gap-4">
      <PlayerAvatar avatar={player.avatar} name={player.name} size={40} />
      <div className="min-w-0 flex-1">
        <strong className="block text-lg leading-tight [overflow-wrap:anywhere]">{player.name}</strong>
        <span className="flex items-center gap-1.5 text-sm text-text-muted-warm">
          <span aria-hidden="true" className={'size-2 shrink-0 rounded-full ' + (player.online ? 'bg-success' : 'border border-text-muted-warm')} />
          {player.online ? 'En línea' : 'Sin conexión'}
        </span>
      </div>
      {state ? <span role="status" className="text-base text-text-body-warm">{state}</span> :
        <button type="button" className={control} disabled={busy} onClick={request} aria-label={label + ' a ' + player.name}>
          {busy ? 'Espera…' : label}
        </button>}
    </div>
    {error && <p role="alert" className="mt-2 text-base text-text-premium">No se pudo completar la solicitud. Inténtalo de nuevo.</p>}
  </div>
}

export function PlayerDirectory({ relations, refresh }: { relations: Relations; refresh: () => void }) {
  const community = usePlayerCommunity()
  const read = community?.directory
  const connected = Boolean(community?.presence && !community.presence.blocked)
  const [text, setText] = useState('')
  const [filter, setFilter] = useState({ page: 0, query: '' })
  const [result, setResult] = useState<DirectoryPage | null | undefined>()
  useEffect(() => {
    if (!read || !connected) return
    let closed = false
    async function load() {
      const page = await read!(filter)
      if (!closed) setResult(page)
    }
    setResult(undefined)
    void load()
    const timer = setInterval(() => { if (!document.hidden) void load() }, 15_000)
    return () => { closed = true; clearInterval(timer) }
  }, [filter, read, connected])

  return <section aria-label="Directorio de jugadores">
    <form className="flex gap-2" role="search" onSubmit={event => {
      event.preventDefault()
      setFilter({ query: text.trim(), page: 0 })
    }}>
      <input aria-label="Buscar por apodo" type="search" name="apodo" autoComplete="off" maxLength={48}
        placeholder="Buscar por apodo…" value={text} onChange={event => {
          setText(event.target.value)
          if (!event.target.value) setFilter({ query: '', page: 0 })
        }} className="min-w-0 flex-1 rounded-lg border border-border-brass bg-surface-wood px-3 text-lg text-text-premium focus-visible:outline-2" />
      <button type="submit" className={control}>Buscar</button>
    </form>
    {!connected || result === null ? <div className="py-4">
      <p role="status">No se pudo cargar el directorio.</p>
      <button type="button" className={control} onClick={() => connected ? setFilter({ ...filter }) : community?.retry()}>Reintentar</button>
    </div> : !result ? <p role="status" className="py-5">Buscando jugadores…</p> : <>
      {!result.players.length && <p role="status" className="py-5">No encontramos otros jugadores con ese apodo.</p>}
      <ul className="mt-2 divide-y divide-brand-gold/20">
        {result.players.map(player => <li key={player.id}><PlayerRow player={player} relations={relations} refresh={refresh} /></li>)}
      </ul>
      {(filter.page > 0 || result.more) && <div className="flex items-center justify-between gap-2 py-3">
        <button type="button" className={control} disabled={!filter.page} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Anterior</button>
        <span className="font-mono" aria-label={'Página ' + (filter.page + 1)}>{filter.page + 1}</span>
        <button type="button" className={control} disabled={!result.more} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Siguiente</button>
      </div>}
    </>}
  </section>
}

type Seat = { userId: string; roomId: string; seat: string }
function SeatProfile({ userId, roomId, seat }: Seat) {
  const { directory, presence, offline } = useCommunity(userId, true)
  const connected = Boolean(presence)
  const [data, setData] = useState<{ player: PublicPlayer; relations: Relations } | null | undefined>()
  useEffect(() => {
    if (!connected) return
    let closed = false
    async function lookup() {
      const [result, relations] = await Promise.all([
        directory({ roomId, seat }), import('@/app/actions/social-actions').then(actions => actions.getFriendships()),
      ])
      const player = result?.players[0]
      if (!closed) setData(player ? { player, relations } : null)
    }
    void lookup().catch(() => { if (!closed) setData(null) })
    return () => { closed = true }
  }, [connected, directory, roomId, seat])
  if (offline || data === null) return <p role="status">No se pudo verificar el asiento. Vuelve a abrir el perfil.</p>
  if (!data || !connected) return <p role="status">Consultando jugador…</p>
  return <PlayerRow player={data.player} relations={data.relations} />
}

export function TableFriend({ name, ...seat }: Seat & { name: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" aria-label={'Ver perfil de ' + name} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="pointer-events-auto absolute left-1/2 top-1/2 z-20 size-[44px] -translate-x-1/2 -translate-y-1/2 rounded-full focus-visible:outline-2 focus-visible:outline-brand-gold">
      <UserRoundPlus aria-hidden="true" className="absolute bottom-0 left-0 size-[18px] rounded-full bg-surface-wood p-0.5 text-brand-gold-light" />
    </button>
    {open && <PlayerSheet open title="Amistad" onClose={() => setOpen(false)}>
      <SeatProfile key={JSON.stringify([seat.userId, seat.roomId, seat.seat])} {...seat} />
    </PlayerSheet>}
  </>
}
