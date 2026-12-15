'use client'

import { useEffect, useRef, useState } from 'react'

type Recording = {
  status: 'idle' | 'requesting' | 'recording' | 'ready'
  seconds: number
  audio: Blob | null
  error: string | null
}

const idle: Recording = { status: 'idle', seconds: 0, audio: null, error: null }
const rate = 12000
const maxSeconds = 120
const maxSamples = rate * maxSeconds
const headerSize = 44
const unavailable = 'No pudimos iniciar el micrófono. Revisa el permiso o elige escribir.'

// PCM de 16 bits mono, sin etiquetas ni datos del dispositivo.
function wav(view: DataView<ArrayBuffer>, count: number) {
  const size = count * 2
  const bytes = new Uint8Array(view.buffer, 0, headerSize + size)
  const encoder = new TextEncoder()
  bytes.set(encoder.encode('RIFF'))
  view.setUint32(4, 36 + size, true)
  bytes.set(encoder.encode('WAVEfmt '), 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  bytes.set(encoder.encode('data'), 36)
  view.setUint32(40, size, true)
  return new Blob([bytes], { type: 'audio/wav' })
}

type Finish = (reason?: 'discard' | 'error' | 'interrupted') => void

export function useBetaRecorder(enabled: boolean) {
  const [state, setState] = useState<Recording>(idle)
  const active = useRef<Finish | null>(null)

  // Salir de la hoja, entrar a la mesa o desmontar nunca deja un micro abierto.
  useEffect(() => () => active.current?.(), [enabled])

  async function start() {
    if (!enabled || active.current) return
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
      setState({ ...state, error: unavailable })
      return
    }

    const listeners = new AbortController()
    const events = { signal: listeners.signal }
    let context: AudioContext | undefined
    let stream: MediaStream | undefined
    let node: AudioWorkletNode | undefined
    let timer: number | undefined
    let deadline: number | undefined
    let samples: DataView<ArrayBuffer> | undefined
    let count = 0

    const finish: Finish = reason => {
      if (active.current !== finish) return
      active.current = null
      listeners.abort()
      window.clearInterval(timer)
      window.clearTimeout(deadline)
      stream?.getTracks().forEach(track => track.stop())
      node?.port.close()
      void context?.close().catch(() => {})
      if (reason === 'discard') {
        setState(idle)
      } else if (samples && count > 0) {
        setState({
          status: 'ready', seconds: Math.ceil(count / rate), audio: wav(samples, count),
          error: reason === 'interrupted' ? 'Se interrumpió la grabación. Puedes escuchar lo que se guardó.' : null,
        })
      } else {
        const error = samples ? 'No se capturó audio. Inténtalo otra vez.' : state.error
        setState({ ...state, error: reason ? unavailable : error })
      }
    }

    const interrupt = () => finish('interrupted')
    active.current = finish
    setState({ ...idle, status: 'requesting' })
    window.addEventListener('pagehide', interrupt, events)
    document.addEventListener('visibilitychange', () => { if (document.hidden) interrupt() }, events)

    try {
      const ctx = new AudioContext()
      context = ctx
      const [microphone] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false }).then(input => {
          // El permiso puede llegar después de cancelar, salir o empezar otra nota.
          if (active.current !== finish) {
            input.getTracks().forEach(track => track.stop())
          } else {
            stream = input
            deadline = window.setTimeout(() => finish('error'), 10000)
          }
          return input
        }),
        ctx.resume(),
        ctx.audioWorklet.addModule('/beta-recorder.mjs'),
      ])
      if (active.current !== finish) return
      window.clearTimeout(deadline)
      const track = microphone.getAudioTracks()[0]
      if (track?.readyState !== 'live' || ctx.state !== 'running') return finish('error')
      track.addEventListener('ended', interrupt, events)
      track.addEventListener('mute', interrupt, events)
      ctx.addEventListener('statechange', () => { if (ctx.state !== 'running') interrupt() }, events)

      node = new AudioWorkletNode(ctx, 'beta-recorder', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
      node.addEventListener('processorerror', interrupt, events)
      const buffer = new DataView(new ArrayBuffer(headerSize + maxSamples * 2))
      samples = buffer
      node.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
        for (let i = 0; i < data.length && count < maxSamples; i++) {
          buffer.setInt16(headerSize + 2 * count++, data[i], true)
        }
        if (count === maxSamples) finish()
      }
      ctx.createMediaStreamSource(microphone).connect(node)
      setState({ ...idle, status: 'recording' })
      const started = performance.now()
      timer = window.setInterval(() => {
        const seconds = Math.min(maxSeconds, Math.floor((performance.now() - started) / 1000))
        setState({ ...idle, status: 'recording', seconds })
      }, 1000)
      deadline = window.setTimeout(() => finish(), maxSeconds * 1000)
    } catch {
      finish('error')
    }
  }

  function discard() {
    if (active.current) active.current('discard')
    else setState(idle)
  }

  return { ...state, start: () => { void start() }, stop: () => active.current?.(), discard }
}
