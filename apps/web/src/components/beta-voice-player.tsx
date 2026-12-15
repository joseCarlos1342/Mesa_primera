'use client'

import { useEffect, useRef, useState } from 'react'
import { Headphones } from 'lucide-react'

export function VoicePreview({ audio, label }: { audio: Blob, label: string }) {
  const player = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(audio)
    const element = player.current!
    element.src = url
    return () => {
      element.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [audio])
  return <audio ref={player} className="block w-full min-w-0" controls aria-label={label} preload="metadata" />
}

export function BetaVoicePlayer({ ticketId }: { ticketId: string }) {
  const [audio, setAudio] = useState<Blob>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function load() {
    setBusy(true)
    setError('')
    try {
      const { getBetaVoice } = await import('@/app/actions/beta-voice')
      const result = await getBetaVoice(ticketId)
      if ('data' in result) setAudio(result.data)
      else setError(result.error)
    } catch {
      setError('No se pudo cargar la nota. Vuelve a intentarlo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 space-y-2">
      {audio ? <VoicePreview audio={audio} label="Nota de voz del reporte" /> : (
        <button type="button" className="inline-flex min-h-12 items-center gap-2 rounded-lg border border-current/40 px-3 font-semibold" onClick={load} disabled={busy}>
          <Headphones aria-hidden="true" className="size-5" />
          {busy ? 'Cargando nota…' : 'Escuchar nota de voz'}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
