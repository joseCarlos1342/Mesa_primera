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
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 1 de 12')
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
    expect(video.querySelector('source')).toHaveAttribute('src', '/noprecache/guias-beta1/first-game-2.mp4')
    fireEvent.loadedMetadata(video)
    expect(video.muted).toBe(true)
    expect(video.playbackRate).toBe(0.75)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('tutorial-screen').className).toContain('aspect-[884/420]')
    await screen.findByText('Sala de espera')
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 4 de 12')
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    const first = container.querySelector('video')!
    fireEvent.loadedMetadata(first)
    expect(first.currentTime).toBeCloseTo(11.917)
    expect(screen.getByRole('button', { name: /Parte 1/ })).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText(/Instrucción 3 de 12/)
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

  it('respeta la posición elegida mientras se carga la mesa', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByText('En Inicio')
    fireEvent.click(screen.getByRole('button', { name: /Parte 2/ }))
    const video = container.querySelector('video')!
    fireEvent.change(screen.getByRole('slider'), { target: { value: '6' } })
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(6)
    fireEvent.seeked(video)
    expect(screen.getByRole('status')).toHaveTextContent('Instrucción 5 de 12')
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    await screen.findByText(/Instrucción 5 de 12/)
  })

  it('ignora un salto si el catálogo no contiene el paso solicitado', () => {
    const definition = recording('install')
    const steps = definition.steps.filter(item => !item.text.startsWith('iPhone'))
    const { container } = render(<TutorialVideoPlayer tutorial={{ ...definition, steps }} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    setTime(video, 10)
    fireEvent.click(screen.getByRole('button', { name: 'iPhone' }))
    expect(video.currentTime).toBe(10)
    expect(video.play).not.toHaveBeenCalled()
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

  it.each([true, false])('restaura controles y pistas al terminar o fallar la pantalla completa (%s)', async accepted => {
    const enabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled')
    const element = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
    try {
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
      const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
      const video = container.querySelector('video')!
      const track = { mode: 'disabled' }
      Object.defineProperty(video, 'textTracks', { value: [track] })
      video.requestFullscreen = jest.fn(async () => { if (!accepted) throw new Error('Sin permiso') })
      fireEvent.loadedMetadata(video)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' })) })
      expect(video.requestFullscreen).toHaveBeenCalledTimes(1)
      if (accepted) {
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: video })
        fireEvent(video, new Event('fullscreenchange'))
        expect(video.controls).toBe(true)
        expect(track.mode).toBe('showing')
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
        fireEvent(video, new Event('fullscreenchange'))
      } else {
        expect(screen.queryByRole('button', { name: 'Pantalla completa' })).toBeNull()
      }
      expect(video.controls).toBe(false)
      expect(track.mode).toBe('disabled')
    } finally {
      for (const [name, descriptor] of [['fullscreenEnabled', enabled], ['fullscreenElement', element]] as const) {
        if (descriptor) Object.defineProperty(document, name, descriptor)
        else Reflect.deleteProperty(document, name)
      }
    }
  })

  it('abre el texto sin dejar la voz sonando y bloquea el paso del video fallido', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    const details = container.querySelector('details')!
    video.pause = jest.fn()
    fireEvent.playing(video)
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(video.pause).toHaveBeenCalledTimes(1)
    fireEvent.error(video)
    expect(screen.getByRole('button', { name: /10 dígitos/ })).toBeDisabled()
  })

  it('respeta el último paso elegido y la reproducción solicitada durante el cambio de tramo', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByText('En Inicio')
    fireEvent.click(screen.getByRole('button', { name: /Parte 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    const video = container.querySelector('video')!
    const time = video.currentTime
    expect(time).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Reproducir con voz' }))
    video.currentTime = 0
    await act(async () => { fireEvent.loadedMetadata(video) })
    expect(video.currentTime).toBe(time)
    expect(video.play).toHaveBeenCalled()
  })

  it('reinicia desde el primer paso al reproducir de nuevo', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
    const video = container.querySelector('video')!
    setTime(video, 18)
    fireEvent.ended(video)
    fireEvent.click(screen.getByRole('button', { name: 'Ver de nuevo' }))
    expect(video.currentTime).toBe(0)
    expect(video.play).toHaveBeenCalledTimes(1)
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
