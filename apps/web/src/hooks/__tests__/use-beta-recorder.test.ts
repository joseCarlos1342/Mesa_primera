import { act, renderHook } from '@testing-library/react'
import { useBetaRecorder } from '../use-beta-recorder'

function microphone() {
  const track = Object.assign(new EventTarget(), { stop: jest.fn(), readyState: 'live' })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const getUserMedia = jest.fn().mockResolvedValue(stream)
  const source = { connect: jest.fn(), disconnect: jest.fn() }
  const context = Object.assign(new EventTarget(), {
    createMediaStreamSource: jest.fn(() => source),
    audioWorklet: { addModule: jest.fn().mockResolvedValue(undefined) },
    resume: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    state: 'running',
  })
  const port = { onmessage: null as ((event: { data: Int16Array }) => void) | null, close: jest.fn() }
  const node = Object.assign(new EventTarget(), { port, disconnect: jest.fn() })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  Object.defineProperty(window, 'AudioContext', { configurable: true, value: jest.fn(() => context) })
  Object.defineProperty(window, 'AudioWorkletNode', { configurable: true, value: jest.fn(() => node) })
  const samples = (data = new Int16Array(12000)) => port.onmessage?.({ data })
  return { track, stream, getUserMedia, context, node, samples }
}

async function bytes(blob: Blob) {
  const reader = new FileReader()
  return new Promise<DataView>(resolve => {
    reader.onload = () => resolve(new DataView(reader.result as ArrayBuffer))
    reader.readAsArrayBuffer(blob)
  })
}

const initial = ([
  [window, 'AudioContext'], [window, 'AudioWorkletNode'], [navigator, 'mediaDevices'],
] as const).map(([object, key]) => ({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) }))

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
  for (const { object, key, descriptor } of initial) {
    if (descriptor) Object.defineProperty(object, key, descriptor)
    else Reflect.deleteProperty(object, key)
  }
})

describe('useBetaRecorder', () => {
  it('solo solicita el micro al empezar fuera de mesa y genera WAV mono PCM16 sin metadatos', async () => {
    const mic = microphone()
    const { result, rerender } = renderHook(enabled => useBetaRecorder(enabled), { initialProps: false })
    act(() => result.current.start())
    rerender(true)
    expect(mic.getUserMedia).not.toHaveBeenCalled()
    act(() => result.current.start())
    expect(result.current.status).toBe('requesting')
    await act(async () => result.current.start())
    expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
    expect(mic.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: expect.anything(), video: false }))
    expect(mic.context.audioWorklet.addModule).toHaveBeenCalledWith('/beta-recorder.mjs')
    expect(result.current.status).toBe('recording')
    act(() => {
      mic.samples(new Int16Array([-32768, 32767]))
      mic.samples(new Int16Array(11998))
      result.current.stop()
    })
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
    expect(mic.context.close).toHaveBeenCalledTimes(1)
    expect(result.current).toMatchObject({ status: 'ready', seconds: 1, error: null })
    const audio = result.current.audio!
    expect(audio.type).toBe('audio/wav')
    const view = await bytes(audio)
    expect(view.byteLength).toBe(24044)
    const name = (offset: number, size: number) => new TextDecoder().decode(new Uint8Array(view.buffer, offset, size))
    expect(name(0, 4)).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(view.byteLength - 8)
    expect(name(8, 8)).toBe('WAVEfmt ')
    expect(view.getUint32(16, true)).toBe(16)
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(12000)
    expect(view.getUint32(28, true)).toBe(24000)
    expect(view.getUint16(32, true)).toBe(2)
    expect(view.getUint16(34, true)).toBe(16)
    expect(name(36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(24000)
    expect(view.getInt16(44, true)).toBe(-32768)
    expect(view.getInt16(46, true)).toBe(32767)
    act(() => result.current.discard())
    expect(result.current).toMatchObject({ status: 'idle', audio: null, seconds: 0 })
  })

  it('limita por muestras a 120 segundos exactos aunque el temporizador se retrase', async () => {
    const mic = microphone()
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    act(() => mic.samples(new Int16Array(12000 * 121)))
    expect(result.current.status).toBe('ready')
    expect(result.current.audio?.size).toBe(2880044)
    expect(result.current.seconds).toBe(120)
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
  })

  it('muestra el tiempo y cierra el micro al cabo de dos minutos aunque falten muestras', async () => {
    jest.useFakeTimers()
    const mic = microphone()
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    act(() => {
      mic.samples()
      jest.advanceTimersByTime(5000)
    })
    expect(result.current.seconds).toBe(5)
    act(() => jest.advanceTimersByTime(115000))
    expect(result.current.status).toBe('ready')
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
  })

  it.each(['ended', 'mute', 'processorerror', 'suspended', 'hidden', 'pagehide', 'close'])(
    'libera el micrófono y conserva el fragmento al interrumpirse por %s', async reason => {
      const mic = microphone()
      const { result, rerender } = renderHook(enabled => useBetaRecorder(enabled), { initialProps: true })
      await act(async () => result.current.start())
      act(() => {
        mic.samples()
        if (reason === 'close') rerender(false)
        else if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'))
        else if (reason === 'hidden') {
          jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
          document.dispatchEvent(new Event('visibilitychange'))
        } else if (reason === 'suspended') {
          mic.context.state = 'suspended'
          mic.context.dispatchEvent(new Event('statechange'))
        } else if (reason === 'processorerror') mic.node.dispatchEvent(new Event(reason))
        else mic.track.dispatchEvent(new Event(reason))
      })
      expect(mic.track.stop).toHaveBeenCalledTimes(1)
      expect(mic.context.close).toHaveBeenCalledTimes(1)
      expect(result.current.audio?.size).toBe(24044)
      if (reason !== 'close') expect(result.current.error).toMatch(/interrump/i)
    }
  )

  it.each(['stop', 'discard', 'unmount'])('cierra permisos tardíos tras %s', async cancel => {
    const mic = microphone()
    const deferred = Promise.withResolvers<typeof mic.stream>()
    mic.getUserMedia.mockReturnValueOnce(deferred.promise)
    const { result, unmount } = renderHook(() => useBetaRecorder(true))
    act(() => result.current.start())
    act(() => {
      if (cancel === 'unmount') unmount()
      else if (cancel === 'discard') result.current.discard()
      else result.current.stop()
    })
    await act(async () => deferred.resolve(mic.stream))
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
    expect(mic.context.createMediaStreamSource).not.toHaveBeenCalled()
    if (cancel !== 'unmount') expect(result.current.status).toBe('idle')
  })

  it('permite cancelar o repetir, y si se deniega un permiso conserva el audio anterior', async () => {
    const mic = microphone()
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    act(() => {
      mic.samples()
      result.current.stop()
    })
    const previous = result.current.audio
    mic.getUserMedia.mockRejectedValueOnce(new DOMException('sensible', 'NotAllowedError'))
    await act(async () => result.current.start())
    expect(result.current.error).toMatch(/micrófono/i)
    expect(result.current.error).not.toContain('sensible')
    expect(result.current.audio).toBe(previous)
    await act(async () => result.current.start())
    act(() => {
      mic.samples()
      result.current.discard()
    })
    expect(result.current).toMatchObject({ status: 'idle', audio: null, error: null })
    expect(mic.track.stop).toHaveBeenCalledTimes(2)
  })

  it('da una alternativa de texto sin pedir permisos en un navegador sin grabación', async () => {
    const mic = microphone()
    Reflect.deleteProperty(window, 'AudioWorkletNode')
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    expect(mic.getUserMedia).not.toHaveBeenCalled()
    expect(result.current.error).toMatch(/escribir/i)
  })

  it('si falla el módulo, cierra el audio y no filtra errores internos', async () => {
    const mic = microphone()
    mic.context.audioWorklet.addModule.mockRejectedValueOnce(new Error('secreto'))
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    expect(result.current.status).toBe('idle')
    expect(result.current.error).toMatch(/escribir/i)
    expect(result.current.error).not.toContain('secreto')
    expect(mic.context.close).toHaveBeenCalledTimes(1)
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
  })

  it('evita notas vacías si se detiene antes de recibir muestras', async () => {
    microphone()
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    act(() => result.current.stop())
    expect(result.current.audio).toBeNull()
    expect(result.current.error).toMatch(/audio/i)
  })

  it('no mantiene el micro abierto si el procesador tarda y su fallo tardío no afecta al reintento', async () => {
    jest.useFakeTimers()
    const mic = microphone()
    const deferred = Promise.withResolvers<void>()
    mic.context.audioWorklet.addModule.mockReturnValueOnce(deferred.promise)
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    act(() => jest.advanceTimersByTime(10000))
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
    expect(result.current.error).toMatch(/micrófono/i)
    await act(async () => result.current.start())
    await act(async () => deferred.reject(new Error('fallo tardío')))
    expect(result.current.status).toBe('recording')
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
  })

  it('cancela el inicio si se pierde el micrófono al obtener el permiso', async () => {
    const mic = microphone()
    mic.track.readyState = 'ended'
    const { result } = renderHook(() => useBetaRecorder(true))
    await act(async () => result.current.start())
    expect(mic.track.stop).toHaveBeenCalledTimes(1)
    expect(result.current.error).toMatch(/micrófono/i)
    expect(result.current.audio).toBeNull()
  })
})

describe('procesador del micrófono', () => {
  it.each([8000, 12000, 44100, 48000])('convierte un segundo a 12.000 muestras desde %d Hz', sampleRate => {
    const output: number[] = []
    type Processor = { process: (inputs: Float32Array[][]) => boolean }
    let processor: Processor
    const audio = {
      sampleRate,
      AudioWorkletProcessor: class {
        port = { postMessage: (samples: Int16Array) => output.push(...samples) }
      },
      registerProcessor: (_name: string, Constructor: new () => Processor) => { processor = new Constructor() },
    }
    const originals = Object.getOwnPropertyDescriptors(globalThis)
    try {
      Object.assign(globalThis, audio)
      jest.isolateModules(() => jest.requireActual('../../../public/beta-recorder.mjs'))
      const frames = new Float32Array(sampleRate)
      frames.fill(-2, 0, sampleRate / 2)
      frames.fill(2, sampleRate / 2)
      expect(processor!.process([[]])).toBe(true)
      for (let index = 0; index < frames.length; index += 128) {
        processor!.process([[frames.subarray(index, index + 128)]])
      }
      expect(output).toHaveLength(12000)
      expect(output[0]).toBe(-32768)
      expect(output.at(-1)).toBe(32767)
    } finally {
      for (const key of Object.keys(audio)) {
        const descriptor = Object.getOwnPropertyDescriptor(originals, key)?.value
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
    }
  })
})
