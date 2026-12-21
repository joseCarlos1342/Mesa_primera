'use client'

import { useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { Headphones, Send } from 'lucide-react'
import type { Community, Message } from '@/hooks/use-community'
import { PlayerAvatar } from './PlayerAvatar'
import { PlayerSheet } from './PlayerSheet'

const Voice = dynamic(() => import('./community-voice'), { ssr: false })
const action = 'min-h-11 text-sm font-semibold text-brand-gold-light hover:underline'
const hour = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit' })

// El contenido del portal puede montarse después de recibir el historial.
function scrollToLast(end: HTMLDivElement | null) {
  end?.scrollIntoView?.({ block: 'nearest' })
}

export function CommunityChat({ community, invitation }: { community: Community; invitation: ReactNode }) {
  const { messages, presence, close, send, voice, joinVoice, leaveVoice, notice } = community
  const [text, setText] = useState('')
  const { muted, toggle } = community
  const visible = messages.filter(message => !muted.has(message.key))
  const last = visible.at(-1)?.id
  function report(item: Message) {
    close()
    window.dispatchEvent(new CustomEvent('open-support-chat', {
      detail: { report: 'Reporte del chat global · ' + item.name + ' · ' + new Date(item.time).toISOString()
        + '\nMensaje ' + item.id + '\n' + item.text + '\nMotivo: ' },
    }))
  }
  return <PlayerSheet open onClose={close} title="Chat global" variant="full"
    description="Últimos 50 mensajes de los últimos 15 minutos."
    footer={<>
      {(invitation || notice) && <div className="max-h-[35dvh] overflow-y-auto pb-2">
        {invitation}
        {notice && <p role="status" className="text-base">{notice}</p>}
      </div>}
      <form className="flex items-center gap-2" onSubmit={event => {
        event.preventDefault()
        if (!text.trim()) return
        send('say', text.trim())
        setText('')
      }}>
        <input name="mensaje" autoComplete="off" enterKeyHint="send" aria-label="Mensaje global" placeholder="Escribe un mensaje…" value={text} maxLength={300}
          onChange={event => setText(event.target.value)}
          className="min-h-12 min-w-0 flex-1 rounded-lg border border-brand-gold/50 bg-surface-wood px-3 text-lg text-text-premium" />
        <button type="submit" disabled={!text.trim()} aria-label="Enviar mensaje"
          className="flex h-12 w-12 items-center justify-center rounded-lg bg-brand-gold text-black disabled:opacity-50">
          <Send aria-hidden="true" size={20} />
        </button>
      </form>
    </>}>
    <div className="sticky top-0 z-10 max-h-[45dvh] overflow-y-auto border-b border-brand-gold/30 bg-surface-wood py-2">
      {voice ? <Voice grant={voice} leave={leaveVoice} muted={muted} toggle={toggle} /> :
        <button type="button" className="flex min-h-11 items-center gap-2 text-base font-semibold text-brand-gold-light" onClick={joinVoice}>
          <Headphones aria-hidden="true" /> Entrar a escuchar
        </button>}
      {[...muted].map(([key, name]) =>
        <button key={key} type="button" className={action + ' mr-3'} onClick={() => toggle(key, name)}>Activar a {name}</button>)}
    </div>
    <div role="log" aria-label="Mensajes de la comunidad" aria-live="polite" className="divide-y divide-brand-gold/20">
      {!visible.length && <p className="py-6 text-text-muted-warm">Invita a otros jugadores a armar una mesa.</p>}
      {visible.map(message => <article key={message.id} className="flex gap-3 pt-4">
        <PlayerAvatar avatar={message.avatar} name={message.name} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <strong className="truncate text-base text-brand-gold-light">{message.name}</strong>
            <time className="shrink-0 text-sm text-text-muted-warm">{hour.format(message.time)}</time>
          </div>
          <p className="text-lg [overflow-wrap:anywhere]">{message.text}</p>
          {message.key !== presence?.me && <div className="flex gap-5">
            <button className={action} type="button" onClick={() => toggle(message.key, message.name)}>Silenciar</button>
            <button className={action} type="button" onClick={() => report(message)}>Reportar</button>
          </div>}
        </div>
      </article>)}
    </div>
    <div key={last} ref={scrollToLast} />
  </PlayerSheet>
}
