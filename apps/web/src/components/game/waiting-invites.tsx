'use client'

import { useEffect, useState } from 'react'
import { UserRoundPlus } from 'lucide-react'
import { useCommunity } from '@/hooks/use-community'
import { AvailablePlayers } from '@/components/player/community'
import { PlayerSheet } from '@/components/player/PlayerSheet'

export function WaitingInvites({ userId, roomId }: { userId: string; roomId: string }) {
  const [open, setOpen] = useState(false)
  const { presence, send, notice, offline, retry } = useCommunity(userId, true)
  useEffect(() => {
    if (!presence) return
    const name = 'inviteAfterJoin_' + roomId
    const raw = sessionStorage.getItem(name)
    if (!raw) return
    sessionStorage.removeItem(name)
    try {
      const pending = JSON.parse(raw)
      if (pending?.owner === userId && pending.expires > Date.now() && typeof pending.key === 'string') {
        send('invite', { roomId, key: pending.key })
      }
    } catch { /* Un dato local incompleto nunca puede crear una invitación. */ }
  }, [presence, roomId, send, userId])
  return <>
    <button type="button" aria-haspopup={offline ? undefined : 'dialog'}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-brand-gold-dark px-3 text-base font-semibold text-text-premium hover:border-brand-gold hover:text-brand-gold-light focus-visible:outline-2"
      onClick={offline ? retry : () => setOpen(true)}>
      <UserRoundPlus aria-hidden="true" className="size-5 text-brand-gold-light" />
      {offline ? 'Reconectar' : 'Invitar'}
    </button>
    {notice && !open && <p role="status" className="fixed inset-x-0 top-2 z-[250] mx-auto w-fit rounded-lg bg-surface-wood p-3">{notice}</p>}
    <PlayerSheet open={open} onClose={() => setOpen(false)} title="Invitar a mi mesa">
      {notice && <p role="status">{notice}</p>}
      {presence ? <AvailablePlayers players={presence.available}
        select={player => send('invite', { key: player.key, roomId })} /> : <p>Conectando…</p>}
    </PlayerSheet>
  </>
}
