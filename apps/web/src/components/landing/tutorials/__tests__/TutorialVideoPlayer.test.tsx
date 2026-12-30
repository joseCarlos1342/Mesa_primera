import { act, fireEvent, render, screen } from '@testing-library/react'
import { getTutorialDefinition as recording } from '../../tutorialCatalog'
import { parseVtt, TutorialVideoPlayer } from '../TutorialVideoPlayer'

const originalPlay = HTMLMediaElement.prototype.play
const originalFetch = global.fetch

const VTT: Record<string, string> = {
  [recording('first-game').video.segments[0].captions]:
    'WEBVTT\n\n1.1\n00:00:00.000 --> 00:00:02.000\nEn Inicio\n\n1.2\n00:00:02.000 --> 00:00:04.583\nToca Jugar ahora\n\n2.3\n00:00:04.583 --> 00:00:06.000\nLa entrada mínima',
  [recording('first-game').video.segments[1].captions]:
    'WEBVTT\n\n1.1\n00:00:00.000 --> 00:00:05.625\nSala de espera',
}

function setTime(video: HTMLVideoElement, time: number) {
  Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: time })
  fireEvent.timeUpdate(video)
}

describe('parseVtt', () => {
  it('lee tiempos y une el texto de varias líneas', () => {
    expect(parseVtt('WEBVTT\r\n\r\n1\r\n00:01.500 --> 00:00:03.000 align:start\r\nHola\r\nmundo\r\n\r\nNOTE sin tiempo\r\n\r\n00:00:04.000 --> 00:00:05.000\r\n')).toEqual([
      { start: 1.5, end: 3, text: 'Hola mundo' },
    ])
  })
})

describe('TutorialVideoPlayer', () => {
  beforeEach(() => {
    HTMLMediaElement.prototype.play = jest.fn().mockResolvedValue(undefined)
    global.fetch = jest.fn((url: string) =>
      Promise.resolve({ ok: url in VTT, text: () => Promise.resolve(VTT[url] ?? '') }),
    ) as unknown as typeof fetch
  })

  afterEach(() => {
    HTMLMediaElement.prototype.play = originalPlay
    global.fetch = originalFetch
  })

  it('sincroniza el subtítulo que llega con el video ya en pausa', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    setTime(container.querySelector('video')!, 3)
    await screen.findByText('Toca Jugar ahora')
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 1 de 11')
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
  })

  it('mantiene el segundo tramo en pausa si se pidió reducir el movimiento', async () => {
    const original = window.matchMedia
    window.matchMedia = jest.fn().mockReturnValue({ matches: true })
    try {
      const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
      await screen.findByText('En Inicio')
      fireEvent.ended(container.querySelector('video')!)
      fireEvent.loadedMetadata(container.querySelector('video')!)
      await screen.findByText('Sala de espera')
      expect(window.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    } finally {
      window.matchMedia = original
    }
  })

  it('espera una acción para reproducir con voz y permite silenciarla', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    expect(video.muted).toBe(false)
    expect(video.querySelector('track')).not.toHaveAttribute('default')
    expect(screen.getByTestId('tutorial-screen').className).toContain('aspect-[412/716]')
    expect(video.className).toContain('object-contain')
    expect(video.parentElement).not.toContainElement(screen.getByTestId('tutorial-caption-text'))
    fireEvent.click(screen.getByRole('button', { name: 'Reproducir con voz' }))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Silenciar voz' }))
    expect(video.muted).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Activar voz' }))
    expect(video.muted).toBe(false)
  })

  it('repite el paso completo aunque cambie la frase y permite avanzar en pausa', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    await screen.findByText('En Inicio')
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()
    setTime(video, 3)
    expect(screen.getByRole('status')).toHaveTextContent('Toca Jugar ahora')
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 1 de 11')
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    expect(video.currentTime).toBeCloseTo(4.583)
    expect(screen.getByRole('status')).toHaveTextContent('La entrada mínima')
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    setTime(video, 3)
    fireEvent.click(screen.getByRole('button', { name: 'Repetir paso' }))
    expect(video.currentTime).toBe(0)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
  })

  it('sigue en la mesa con la velocidad y el silencio elegidos y deja volver a Inicio', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByText('En Inicio')
    fireEvent.click(screen.getByRole('button', { name: 'Silenciar voz' }))
    fireEvent.click(screen.getByRole('button', { name: /Cambiar velocidad/ }))
    fireEvent.ended(container.querySelector('video')!)
    const video = container.querySelector('video')!
    expect(video.querySelector('source')).toHaveAttribute('src', '/noprecache/guias/first-game-2.mp4')
    fireEvent.loadedMetadata(video)
    expect(video.muted).toBe(true)
    expect(video.playbackRate).toBe(0.75)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('tutorial-screen').className).toContain('aspect-[884/420]')
    await screen.findByText('Sala de espera')
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 4 de 11')
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    const first = container.querySelector('video')!
    fireEvent.loadedMetadata(first)
    expect(first.currentTime).toBeCloseTo(12.333)
    expect(screen.getByRole('button', { name: /Parte 1/ })).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText(/Instrucción 3 de 11/)
  })

  it('permite ir directo a iPhone y Android sin depender de la descarga del VTT', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('sin red'))
    const { container } = render(<TutorialVideoPlayer tutorial={recording('install')} onClose={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'iPhone' }))
    expect(screen.getByRole('status')).toHaveTextContent('Safari')
    expect(container.querySelector('video')!.currentTime).toBe(26.75)
    fireEvent.click(screen.getByRole('button', { name: 'Android' }))
    expect(screen.getByRole('status')).toHaveTextContent('Chrome')
    expect(container.querySelector('video')!.currentTime).toBe(7.75)
    fireEvent.error(container.querySelector('source')!)
    expect(screen.getByRole('alert')).toHaveTextContent('pasos escritos')
    expect(screen.getByRole('list')).toHaveAttribute('aria-label', 'Pasos del tutorial')
  })

  it('conserva la posición si el catálogo no contiene el paso de la plataforma', () => {
    const guide = recording('install')
    const steps = guide.steps.filter(item => !item.text.startsWith('iPhone'))
    const { container } = render(<TutorialVideoPlayer tutorial={{ ...guide, steps }} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    video.currentTime = 3
    fireEvent.click(screen.getByRole('button', { name: 'iPhone' }))
    expect(video.currentTime).toBe(3)
  })

  it('respeta la posición elegida mientras se carga la mesa', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByText('En Inicio')
    fireEvent.click(screen.getByRole('button', { name: /Parte 2/ }))
    const video = container.querySelector('video')!
    fireEvent.change(screen.getByRole('slider'), { target: { value: '6' } })
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(6)
    fireEvent.seeked(video)
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 5 de 11')
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    await screen.findByText(/Instrucción 5 de 11/)
  })

  it('permite pausar y elegir otro paso desde la lista escrita', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    video.scrollIntoView = jest.fn()
    video.pause = jest.fn()
    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    fireEvent.playing(video)
    fireEvent.click(screen.getByRole('button', { name: 'Pausar' }))
    expect(video.pause).toHaveBeenCalled()
    fireEvent.pause(video)
    fireEvent.click(screen.getByText(/Leer los 5 pasos/))
    fireEvent.click(screen.getByRole('button', { name: /10 dígitos/ }))
    expect(video.currentTime).toBe(4.625)
    expect(container.querySelector('details')).not.toHaveAttribute('open')
    expect(screen.getByRole('button', { name: 'Reproducir con voz' })).toHaveFocus()
  })

  it('devuelve el control al reproductor al salir de la pantalla completa del celular', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('register')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    const enter = jest.fn()
    const track = { mode: 'disabled' }
    Object.defineProperties(video, {
      webkitEnterFullscreen: { value: enter },
      textTracks: { value: [track] },
    })
    fireEvent.loadedMetadata(video)
    fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' }))
    expect(enter).toHaveBeenCalled()
    expect(video.controls).toBe(true)
    expect(track.mode).toBe('showing')
    fireEvent(video, new Event('webkitendfullscreen'))
    expect(video.controls).toBe(false)
    expect(track.mode).toBe('disabled')
  })

  it.each([true, false])('recupera los controles tras salir o fallar el modo de pantalla completa (%s)', async allowed => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('register')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    const enter = jest.fn(async () => {
      if (!allowed) throw new Error('No disponible')
    })
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
    Object.defineProperty(video, 'requestFullscreen', { value: enter })
    try {
      fireEvent.loadedMetadata(video)
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' })))
      expect(enter).toHaveBeenCalledTimes(1)
      if (allowed) {
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: video })
        fireEvent(video, new Event('fullscreenchange'))
        expect(video.controls).toBe(true)
        Reflect.deleteProperty(document, 'fullscreenElement')
        fireEvent(video, new Event('fullscreenchange'))
      } else {
        expect(screen.queryByRole('button', { name: 'Pantalla completa' })).toBeNull()
      }
      expect(video.controls).toBe(false)
    } finally {
      Reflect.deleteProperty(document, 'fullscreenEnabled')
      Reflect.deleteProperty(document, 'fullscreenElement')
    }
  })

  it('al volver a reproducir empieza desde el primer paso', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('install')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    fireEvent.ended(video)
    fireEvent.click(screen.getByRole('button', { name: 'Ver de nuevo' }))
    expect(video.currentTime).toBe(0)
    expect(video.play).toHaveBeenCalled()
  })

  it('conserva un salto y la orden de reproducir si los metadatos llegan tarde', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByText('En Inicio')
    fireEvent.click(screen.getByRole('button', { name: /Parte 2/ }))
    const video = container.querySelector('video')!
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    const selected = video.currentTime
    expect(selected).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Reproducir con voz' }))
    video.currentTime = 0
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(selected)
    expect(video.play).toHaveBeenCalled()
  })

  it('pausa el vídeo al desplegar la transcripción y conserva el paso si falla el vídeo', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('register')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    video.pause = jest.fn()
    const details = container.querySelector('details')!
    fireEvent.playing(video)
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(video.pause).toHaveBeenCalledTimes(1)
    fireEvent.pause(video)
    details.open = false
    fireEvent(details, new Event('toggle'))
    fireEvent.error(video)
    expect(details.open).toBe(true)
    expect(screen.getByRole('button', { name: /10 dígitos/ })).toBeDisabled()
  })

  it('permite reintentar si el navegador bloquea el audio', async () => {
    HTMLMediaElement.prototype.play = jest.fn().mockRejectedValue(new Error('NotAllowedError'))
    render(<TutorialVideoPlayer tutorial={recording('wallet')} onClose={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reproducir con voz' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('continuar')
  })

  it('ofrece la guía siguiente al finalizar sin abrirla automáticamente', () => {
    const next = { title: 'Amigos', open: jest.fn() }
    const onClose = jest.fn()
    const { container } = render(<TutorialVideoPlayer tutorial={recording('install')} onClose={onClose} next={next} />)
    fireEvent.ended(container.querySelector('video')!)
    expect(next.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Otra guía/ }))
    expect(next.open).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /volver a tutoriales/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
