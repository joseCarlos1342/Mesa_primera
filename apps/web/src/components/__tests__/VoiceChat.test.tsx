import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VoiceChat, PlayerAudioModal } from '../VoiceChat'

const setMicrophoneEnabled = jest.fn()
const mockRenderedToken = jest.fn()
const mockVoiceEvents = jest.fn()
let microphoneEnabled = false
let connectionState = 'connected'
let microphonePermission: 'granted' | 'denied' | 'unavailable' = 'granted'
let participants: any[] = []
let localParticipant: any = { identity: 'local-user', setMicrophoneEnabled }

jest.mock('@livekit/components-react', () => ({
  LiveKitRoom: ({ children, token, serverUrl, className, audio, onError, onDisconnected }: any) => {
    mockRenderedToken(token)
    mockVoiceEvents({ onError, onDisconnected })
    return (
      <section data-testid="livekit-room" data-token={token} data-server-url={serverUrl} data-audio={audio} className={className}>
        {children}
      </section>
    )
  },
  RoomAudioRenderer: () => <div data-testid="room-audio-renderer" />,
  StartAudio: ({ children, label }: any) => (
    <button type="button" aria-label={label}>{children}</button>
  ),
  useLocalParticipant: () => ({
    localParticipant,
    isMicrophoneEnabled: microphoneEnabled,
  }),
  useParticipants: () => participants,
  useIsSpeaking: (participant: any) => Boolean(participant.isSpeaking),
  useConnectionState: () => connectionState,
}))

jest.mock('livekit-client', () => ({
  ConnectionState: { Connected: 'connected' },
  Track: { Source: { Microphone: 'microphone' } },
}))

jest.mock('@/hooks/useGamePermissions', () => ({
  useGamePermissions: () => ({ microphone: microphonePermission }),
}))

beforeEach(() => sessionStorage.clear())

describe('VoiceChat', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    microphoneEnabled = false
    connectionState = 'connected'
    microphonePermission = 'granted'
    participants = []
    localParticipant = { identity: 'local-user', setMicrophoneEnabled }
    global.fetch = jest.fn(async () =>
      ({ ok: true, status: 200, json: async () => ({ token: 'voice-token', url: 'wss://voice.test' }) })
    ) as jest.Mock
  })

  it('muestra estado de conexion mientras solicita token de LiveKit', () => {
    global.fetch = jest.fn(() => new Promise(() => {})) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Conectando la voz…')
    expect(global.fetch).toHaveBeenCalledWith('/api/livekit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: 'mesa-1' }),
      signal: expect.any(AbortSignal),
    })
  })

  it('abre una PlayerSheet informativa cuando la voz aún no conecta y llega el evento global', async () => {
    global.fetch = jest.fn(() => new Promise(() => {})) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    // Mientras no hay token seguimos en el estado de conexión.
    expect(screen.getByRole('status')).toHaveTextContent('Conectando la voz…')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await act(async () => {
      window.dispatchEvent(new Event('open-player-audio-modal'))
    })

    expect(screen.getByRole('heading', { name: 'Audio de jugadores' })).toBeInTheDocument()
    expect(screen.getByText('La voz de la mesa todavía se está conectando.')).toBeInTheDocument()

    // Se puede cerrar la hoja desde el botón de cerrar.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar audio de jugadores' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('renderiza sala, audio y control de microfono cuando recibe token', async () => {
    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    const room = await screen.findByTestId('livekit-room')

    expect(room).toHaveAttribute('data-token', 'voice-token')
    expect(room).toHaveAttribute('data-server-url', 'wss://voice.test')
    expect(screen.getByTestId('room-audio-renderer')).toBeInTheDocument()
    expect(screen.getByTitle('Activar o desactivar micrófono')).toBeEnabled()
  })

  it('permite activar el microfono si esta conectado y tiene permiso', async () => {
    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    const micButton = await screen.findByTitle('Activar o desactivar micrófono')
    await act(async () => {
      fireEvent.click(micButton)
    })

    expect(setMicrophoneEnabled).toHaveBeenCalledWith(true)
  })

  it.each([
    ['denied', /denegaste el permiso/i],
    ['unavailable', /HTTPS/i],
  ] as const)('explica por qué el control está deshabilitado con permiso %s', async (permission, reason) => {
    microphonePermission = permission
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    const mic = await screen.findByTitle('Activar o desactivar micrófono')
    expect(mic).toBeDisabled()
    expect(mic).toHaveAccessibleDescription(reason)
    expect(screen.getByTestId('room-audio-renderer')).toBeInTheDocument()
    expect(setMicrophoneEnabled).not.toHaveBeenCalled()
  })

  it('tolera la ausencia temporal del participante local y muestra quién habla sin apodo', async () => {
    participants = [{ identity: 'seat-1', name: '', isSpeaking: true }]
    localParticipant = undefined
    render(<VoiceChat roomName="mesa-1" username="Jose" showSpeakers />)
    fireEvent.click(await screen.findByTitle('Activar o desactivar micrófono'))
    expect(screen.getByText('seat-1')).toBeVisible()
    expect(setMicrophoneEnabled).not.toHaveBeenCalled()
  })

  it('bloquea el microfono si el navegador no tiene permisos', async () => {
    microphonePermission = 'denied'

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    expect(await screen.findByTitle('Activar o desactivar micrófono')).toBeDisabled()
  })

  it('apaga y bloquea el microfono cuando moderacion silencia al jugador', async () => {
    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    await screen.findByTitle('Activar o desactivar micrófono')
    await act(async () => {
      window.dispatchEvent(new CustomEvent('admin-voice-muted'))
    })

    expect(setMicrophoneEnabled).toHaveBeenCalledWith(false)
    expect(screen.getByTitle('Micrófono silenciado por administración')).toBeDisabled()
  })

  it('reactiva el control cuando administración retira el mute', async () => {
    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    await screen.findByTitle('Activar o desactivar micrófono')
    await act(async () => {
      window.dispatchEvent(new Event('admin-voice-muted'))
      window.dispatchEvent(new Event('admin-voice-unmuted'))
    })

    expect(screen.getByTitle('Activar o desactivar micrófono')).toBeEnabled()
  })

  it('muestra participantes activos cuando showSpeakers esta habilitado', async () => {
    participants = [
      { identity: 'p1', name: 'Ana', isSpeaking: true },
      { identity: 'p2', name: 'Luis', isSpeaking: false },
    ]

    render(<VoiceChat roomName="mesa-1" username="Jose" showSpeakers />)

    expect(await screen.findByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('Luis')).toBeInTheDocument()
  })

  it('abre el modal de audio desde el evento global y permite cerrarlo', async () => {
    participants = [{ identity: 'local-user', name: 'Yo', isSpeaking: false }]

    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    await screen.findByTestId('livekit-room')

    await act(async () => {
      window.dispatchEvent(new Event('open-player-audio-modal'))
    })


    expect(await screen.findByText('Audio de jugadores')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button').at(-1)!)

    await waitFor(() => {
      expect(screen.queryByText('Audio de jugadores')).not.toBeInTheDocument()
    })
  })
})

describe('VoiceChat (solicitud de token)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    microphoneEnabled = false
    connectionState = 'connected'
    microphonePermission = 'granted'
    participants = []
    localParticipant = { identity: 'local-user', setMicrophoneEnabled }
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  function okResponse(payload: unknown = { token: 'voice-token', url: 'wss://voice.test' }) {
    return { ok: true, status: 200, json: async () => payload }
  }

  it.each([
    [403, /no estás autorizado/i],
    [429, /demasiados intentos/i],
    [503, /servicio de voz no está disponible/i],
  ] as const)('explica el error HTTP %i sin revelar la respuesta', async (status, message) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status, json: async () => ({ error: 'interno' }) })
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(alert).not.toHaveTextContent('interno')
  })

  it('no desconecta el audio entrante por permiso de micrófono denegado', async () => {
    global.fetch = jest.fn().mockResolvedValue(okResponse())
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    await screen.findByTestId('livekit-room')
    const events = mockVoiceEvents.mock.calls.at(-1)![0]
    act(() => events.onError(new DOMException('permiso', 'NotAllowedError')))
    expect(screen.getByTestId('livekit-room')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/micrófono/i)
    await act(async () => { fireEvent.click(screen.getByTitle('Activar o desactivar micrófono')) })
    expect(setMicrophoneEnabled).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['onError', 'onDisconnected'])('permite recuperar voz tras %s del SDK sin exponer detalles', async event => {
    global.fetch = jest.fn().mockResolvedValue(okResponse())
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    await screen.findByTestId('livekit-room')
    const events = mockVoiceEvents.mock.calls.at(-1)![0]
    act(() => events[event](new Error('datos privados')))
    expect(screen.getByRole('alert')).not.toHaveTextContent('datos privados')
    fireEvent.click(screen.getByRole('button', { name: /reintentar/i }))
    await screen.findByTestId('livekit-room')
    act(() => events.onDisconnected())
    expect(screen.getByTestId('livekit-room')).toBeInTheDocument()
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('muestra un aviso accesible y Reintentar si el HTTP no es exitoso', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({ error: 'sin servicio' }) })) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo conectar la voz/i)
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(screen.queryByTestId('livekit-room')).not.toBeInTheDocument()
  })

  it('trata un JSON inválido como fallo sin mostrar la respuesta', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } })) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo conectar la voz/i)
    expect(screen.queryByText(/bad json/i)).not.toBeInTheDocument()
  })

  it('trata una respuesta incompleta (sin url) como fallo', async () => {
    global.fetch = jest.fn(async () => okResponse({ token: 'voice-token' })) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo conectar la voz/i)
    expect(screen.queryByTestId('livekit-room')).not.toBeInTheDocument()
  })

  it('aborta la espera tras 10 segundos y permite reintentar', async () => {
    jest.useFakeTimers()
    const hangingFetch = jest.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    global.fetch = hangingFetch as unknown as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    expect(screen.getByRole('status')).toHaveTextContent('Conectando la voz…')

    await act(async () => {
      jest.advanceTimersByTime(10_000)
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo conectar la voz/i)
    const signal = hangingFetch.mock.calls[0][1]?.signal as AbortSignal
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal.aborted).toBe(true)
  })

  it('no solicita publicar audio al reconectar tras un silencio administrativo', async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(okResponse())
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    const retry = await screen.findByRole('button', { name: /reintentar/i })
    act(() => { window.dispatchEvent(new Event('admin-voice-muted')) })
    fireEvent.click(retry)
    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'false')
    expect(setMicrophoneEnabled).not.toHaveBeenCalledWith(true)
  })

  it('conserva el silencio de la pestaña tras desmontar y requiere una decisión para volver a emitir', async () => {
    microphoneEnabled = true
    setMicrophoneEnabled.mockResolvedValue(undefined)
    global.fetch = jest.fn().mockResolvedValue(okResponse())
    const first = render(<VoiceChat roomName="mesa-1" username="Jose" />)
    const toggle = await screen.findByTitle('Activar o desactivar micrófono')
    await act(async () => { fireEvent.click(toggle) })
    expect(setMicrophoneEnabled).toHaveBeenCalledWith(false)
    first.unmount()
    microphoneEnabled = false
    const second = render(<VoiceChat roomName="mesa-recuperada" username="Jose" />)
    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'false')
    expect(setMicrophoneEnabled).not.toHaveBeenCalledWith(true)
    await act(async () => { fireEvent.click(screen.getByTitle('Activar o desactivar micrófono')) })
    expect(setMicrophoneEnabled).toHaveBeenCalledWith(true)
    second.unmount()
    render(<VoiceChat roomName="mesa-recuperada" username="Jose" />)
    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'true')
  })

  it('si se bloquea el almacenamiento empieza sin publicar audio y el control sigue disponible', async () => {
    const read = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denegado') })
    const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denegado') })
    try {
      global.fetch = jest.fn().mockResolvedValue(okResponse())
      render(<VoiceChat roomName="mesa-1" username="Jose" />)
      expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'false')
      await act(async () => { fireEvent.click(screen.getByTitle('Activar o desactivar micrófono')) })
      expect(setMicrophoneEnabled).toHaveBeenCalledWith(true)
      expect(screen.getByTestId('livekit-room')).toHaveAttribute('data-audio', 'true')
    } finally {
      read.mockRestore()
      write.mockRestore()
    }
  })

  it('conserva el micrófono silenciado por el jugador al reconectar y lo reactiva solo si el jugador lo vuelve a activar', async () => {
    microphoneEnabled = true
    setMicrophoneEnabled.mockResolvedValue(undefined)
    global.fetch = jest.fn().mockResolvedValue(okResponse())
    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'true')
    const micButton = screen.getByTitle('Activar o desactivar micrófono')
    await act(async () => {
      fireEvent.click(micButton)
    })
    expect(setMicrophoneEnabled).toHaveBeenCalledWith(false)
    microphoneEnabled = false

    const events = mockVoiceEvents.mock.calls.at(-1)![0]
    act(() => events.onDisconnected())
    fireEvent.click(await screen.findByRole('button', { name: /reintentar/i }))

    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'false')

    await act(async () => {
      fireEvent.click(screen.getByTitle('Activar o desactivar micrófono'))
    })
    expect(setMicrophoneEnabled).toHaveBeenCalledWith(true)
    microphoneEnabled = true

    const eventsAfterUnmute = mockVoiceEvents.mock.calls.at(-1)![0]
    act(() => eventsAfterUnmute.onDisconnected())
    fireEvent.click(await screen.findByRole('button', { name: /reintentar/i }))

    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-audio', 'true')
  })

  it('reintenta manualmente y conecta cuando la segunda respuesta es válida', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(okResponse()) as jest.Mock

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    fireEvent.click(await screen.findByRole('button', { name: /reintentar/i }))

    const room = await screen.findByTestId('livekit-room')
    expect(room).toHaveAttribute('data-token', 'voice-token')
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('no vuelve a renderizar el token de una sala ya conectada al cambiar de mesa', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(okResponse()).mockImplementationOnce(() => new Promise(() => {}))
    const { rerender } = render(<VoiceChat roomName="mesa-1" username="Jose" />)
    await screen.findByTestId('livekit-room')
    mockRenderedToken.mockClear()
    rerender(<VoiceChat roomName="mesa-2" username="Jose" />)
    expect(mockRenderedToken).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Conectando la voz')
  })

  it('descarta una denegación tardía de la mesa anterior sin desconectar la nueva', async () => {
    const pending = Promise.withResolvers<{ ok: false; status: 403 }>()
    global.fetch = jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(okResponse())
    const { rerender } = render(<VoiceChat roomName="anterior" username="Jose" />)
    rerender(<VoiceChat roomName="actual" username="Jose" />)
    const connected = await screen.findByTestId('livekit-room')
    await act(async () => { pending.resolve({ ok: false, status: 403 }) })
    expect(screen.getByTestId('livekit-room')).toBe(connected)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([null, 'token inesperado'])('rechaza respuestas sin objeto antes de montar la sala %#', async body => {
    global.fetch = jest.fn().mockResolvedValueOnce(okResponse(body))
    render(<VoiceChat roomName="mesa-1" username="Jose" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo conectar la voz')
    expect(mockRenderedToken).not.toHaveBeenCalled()
  })

  it('descarta la respuesta de la sala anterior al cambiar de sala', async () => {
    let resolveOld: (value: unknown) => void = () => {}
    global.fetch = jest
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce(okResponse({ token: 'token-nueva', url: 'wss://nueva.test' })) as jest.Mock

    const { rerender } = render(<VoiceChat roomName="mesa-1" username="Jose" />)
    rerender(<VoiceChat roomName="mesa-2" username="Jose" />)

    expect(await screen.findByTestId('livekit-room')).toHaveAttribute('data-token', 'token-nueva')

    await act(async () => {
      resolveOld(okResponse({ token: 'token-vieja', url: 'wss://vieja.test' }))
    })

    expect(screen.getByTestId('livekit-room')).toHaveAttribute('data-token', 'token-nueva')
    expect(screen.getByTestId('livekit-room')).toHaveAttribute('data-server-url', 'wss://nueva.test')
  })

  it('cancela la solicitud pendiente al desmontar sin actualizar estado', async () => {
    const pendingFetch = jest.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    global.fetch = pendingFetch as unknown as jest.Mock
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    const { unmount } = render(<VoiceChat roomName="mesa-1" username="Jose" />)
    unmount()

    expect((pendingFetch.mock.calls[0][1]?.signal as AbortSignal).aborted).toBe(true)
    await act(async () => { await Promise.resolve() })
    expect(consoleError).not.toHaveBeenCalled()
  })
})

describe('PlayerAudioModal', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    localParticipant = { identity: 'local-user', setMicrophoneEnabled }
  })

  it('no renderiza contenido cuando esta cerrado', () => {
    participants = [{ identity: 'remote-1', name: 'Ana' }]

    render(<PlayerAudioModal isOpen={false} onClose={jest.fn()} />)

    expect(screen.queryByText('Audio de jugadores')).not.toBeInTheDocument()
  })

  it('muestra estado vacio si no hay participantes remotos', () => {
    participants = [{ identity: 'local-user', name: 'Yo' }]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    expect(screen.getByText('No hay otros jugadores con voz en la mesa.')).toBeInTheDocument()
  })

  it('silencia y restaura el audio remoto adjunto (aria-pressed)', () => {
    const audioElement = document.createElement('audio')
    participants = [
      { identity: 'local-user', name: 'Yo' },
      {
        identity: 'remote-1',
        name: 'Ana',
        getTrackPublication: () => ({ track: { attachedElements: [audioElement], enabled: true } }),
      },
    ]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    const toggle = screen.getByRole('button', { name: 'Silenciar a Ana' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    expect(audioElement.muted).toBe(true)
    expect(screen.getByText('Silenciado')).toBeInTheDocument()

    const activate = screen.getByRole('button', { name: 'Activar voz de Ana' })
    expect(activate).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(activate)
    expect(audioElement.muted).toBe(false)
  })

  it('deshabilita la accion cuando el participante remoto no tiene track de audio', () => {
    participants = [
      { identity: 'local-user', name: 'Yo' },
      { identity: 'remote-1', name: 'Ana', getTrackPublication: () => null },
    ]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    expect(screen.getByRole('button', { name: 'Silenciar a Ana' })).toBeDisabled()
  })

  it('conserva el estado si la pista remota desaparece entre render y clic', () => {
    const audio = { muted: false }
    const publication: { track: { attachedElements: typeof audio[] } | null } = {
      track: { attachedElements: [audio] },
    }
    participants = [{ identity: 'remote-1', name: 'Ana', getTrackPublication: () => publication }]
    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)
    const button = screen.getByRole('button', { name: 'Silenciar a Ana' })
    expect(button).toBeEnabled()
    publication.track = null
    fireEvent.click(button)
    expect(audio.muted).toBe(false)
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  it('no hace nada al silenciar si el track existe pero es null', () => {
    participants = [
      { identity: 'local-user', name: 'Yo' },
      { identity: 'remote-1', name: 'Ana', getTrackPublication: () => ({ track: null }) },
    ]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Silenciar a Ana' }))
    expect(screen.getByRole('button', { name: 'Silenciar a Ana' })).toBeInTheDocument()
  })

  it('silencia via track.enabled cuando no hay elementos adjuntos', () => {
    const mockTrack = { attachedElements: [] as HTMLMediaElement[], enabled: true }
    participants = [
      { identity: 'local-user', name: 'Yo' },
      { identity: 'remote-1', name: 'Ana', isSpeaking: true, getTrackPublication: () => ({ track: mockTrack }) },
    ]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Silenciar a Ana' }))
    expect(mockTrack.enabled).toBe(false)
    expect(screen.getByText('Silenciado')).toBeInTheDocument()
  })

  it('muestra identity cuando el nombre es "Jugador" o esta ausente en el modal', () => {
    const audioEl = document.createElement('audio')
    participants = [
      { identity: 'local-user', name: 'Yo' },
      { identity: 'jug-1', name: 'Jugador', isSpeaking: false, getTrackPublication: () => ({ track: { attachedElements: [audioEl], enabled: true } }) },
      { identity: 'jug-2', name: undefined, isSpeaking: false, getTrackPublication: () => ({ track: { attachedElements: [audioEl], enabled: true } }) },
    ]

    render(<PlayerAudioModal isOpen onClose={jest.fn()} />)

    expect(screen.getByText('jug-1')).toBeInTheDocument()
    expect(screen.getByText('jug-2')).toBeInTheDocument()
  })
})

describe('VoiceChat (branches adicionales)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    microphoneEnabled = false
    connectionState = 'connected'
    microphonePermission = 'granted'
    participants = []
    localParticipant = { identity: 'local-user', setMicrophoneEnabled }
    global.fetch = jest.fn(async () =>
      ({ ok: true, status: 200, json: async () => ({ token: 'voice-token', url: 'wss://voice.test' }) })
    ) as jest.Mock
  })

  it('maneja error al solicitar token de LiveKit', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('network error')))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    // Expectativa sustituida: antes esperaba una carga infinita con console.error;
    // ahora el fallo de red se anuncia y ofrece reintento, sin registrar detalles.
    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo conectar la voz/i)
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('muestra aviso role=alert cuando falla togglear microfono', async () => {
    setMicrophoneEnabled.mockRejectedValue(new Error('hardware error'))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    const micButton = await screen.findByTitle('Activar o desactivar micrófono')
    await act(async () => {
      fireEvent.click(micButton)
    })

    expect(consoleError).toHaveBeenCalledWith('Failed to toggle mic', expect.any(Error))
    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudo activar el micrófono/i)
  })

  it('oculta el aviso del micrófono después de 6 segundos', async () => {
    jest.useFakeTimers()
    setMicrophoneEnabled.mockRejectedValue(new Error('hardware error'))
    jest.spyOn(console, 'error').mockImplementation(() => {})

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    // Avanza timers para resolver el fetch del token.
    await act(async () => {
      await Promise.resolve()
    })
    const micButton = screen.getByTitle('Activar o desactivar micrófono')
    await act(async () => {
      fireEvent.click(micButton)
    })

    expect(screen.getByRole('alert')).toHaveTextContent(/no se pudo activar el micrófono/i)

    await act(async () => {
      jest.advanceTimersByTime(6000)
    })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    jest.useRealTimers()
  })

  it('muestra icono de microfono activo cuando esta habilitado', async () => {
    microphoneEnabled = true

    render(<VoiceChat roomName="mesa-1" username="Jose" />)

    const micButton = await screen.findByTitle('Activar o desactivar micrófono')
    expect(micButton).toHaveClass('from-[#4ade80]')
    expect(micButton.querySelector('.animate-ping')).toBeInTheDocument()
  })

  it('oculta nombre cuando el participante se llama "Jugador" en speakers activos', async () => {
    participants = [{ identity: 'p1', name: 'Jugador', isSpeaking: false }]

    render(<VoiceChat roomName="mesa-1" username="Jose" showSpeakers />)

    await screen.findByTestId('livekit-room')
    expect(screen.queryByText('Jugador')).not.toBeInTheDocument()
  })
})
