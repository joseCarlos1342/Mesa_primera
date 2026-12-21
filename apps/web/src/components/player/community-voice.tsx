'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioTrack, LiveKitRoom, StartAudio, useLocalParticipant, useParticipants, useTracks } from '@livekit/components-react'
import { createLocalAudioTrack, Track, type LocalAudioTrack } from 'livekit-client'
import type { VoiceGrant } from '@/hooks/use-community'

interface Controls {
  muted: Map<string, string>
  toggle: (key: string, name: string) => void
}

export default function CommunityVoice({ grant, leave, ...controls }: Controls & { grant: VoiceGrant; leave: () => void }) {
  return <LiveKitRoom serverUrl={grant.url} token={grant.token} audio={false} video={false}
    onDisconnected={leave} onError={leave}>
    <div className="flex items-center justify-between gap-3">
      <strong>Voz global</strong>
      <button type="button" className="min-h-11 text-brand-gold-light" onClick={leave}>Salir de voz</button>
    </div>
    <StartAudio label="Activar audio" className="min-h-11 text-brand-gold-light" />
    <TalkControls {...controls} />
  </LiveKitRoom>
}

export function TalkControls({ muted, toggle }: Controls) {
  const { localParticipant } = useLocalParticipant()
  const participants = useParticipants()
  const tracks = useTracks([Track.Source.Microphone])
  const [status, setStatus] = useState('')
  const press = useRef<{ track?: LocalAudioTrack } | null>(null)
  const release = useCallback(() => {
    const pending = press.current
    press.current = null
    if (pending?.track) {
      pending.track.stop()
      void localParticipant.unpublishTrack(pending.track).catch(() => {})
    }
    setStatus('')
  }, [localParticipant])

  useEffect(() => {
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', release)
    return () => {
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', release)
      release()
    }
  }, [release])

  async function hold() {
    if (press.current) return
    const pending: { track?: LocalAudioTrack } = {}
    press.current = pending
    setStatus('Abriendo micrófono…')
    try {
      const track = await createLocalAudioTrack()
      // El permiso puede resolverse después de soltar el botón o cerrar el panel.
      if (press.current !== pending) { track.stop(); return }
      pending.track = track
      await localParticipant.publishTrack(track, { source: Track.Source.Microphone })
      if (press.current !== pending) {
        await localParticipant.unpublishTrack(track)
        return
      }
      setStatus('Estás hablando')
    } catch {
      if (press.current === pending) {
        release()
        setStatus('Revisa el permiso del micrófono. Puedes seguir escuchando.')
      }
    }
  }

  return <>
    {tracks.map(track => !track.participant.isLocal && !muted.has(track.participant.metadata || track.participant.identity)
      ? <AudioTrack key={track.publication.trackSid} trackRef={track} /> : null)}
    <details>
      <summary className="cursor-pointer py-2 text-sm">
        {participants.length} en voz · {participants.filter(p => p.isSpeaking).map(p => p.name).join(', ') || 'Nadie está hablando'}
      </summary>
      <div className="max-h-32 overflow-y-auto">
        {participants.filter(p => !p.isLocal).map(p => {
          const key = p.metadata || p.identity
          return <button type="button" key={p.identity} className="block min-h-11 text-brand-gold-light"
            onClick={() => toggle(key, p.name || 'Jugador')}>
            {muted.has(key) ? 'Activar' : 'Silenciar'} a {p.name}
          </button>
        })}
      </div>
    </details>
    <button type="button" className="min-h-12 w-full touch-none select-none rounded-lg bg-brand-gold px-3 font-semibold text-black"
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        void hold()
      }}
      onContextMenu={event => event.preventDefault()}
      onPointerUp={release} onLostPointerCapture={release} onPointerCancel={release}
      onBlur={release} onKeyDown={event => {
        if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); if (!event.repeat) void hold() }
      }} onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') release() }}>
      Mantén pulsado para hablar
    </button>
    {status && <p role="status" className="text-sm">{status}</p>}
  </>
}
