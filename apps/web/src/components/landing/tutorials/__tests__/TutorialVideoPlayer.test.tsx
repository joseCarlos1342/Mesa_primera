import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { video as tutorialVideo, type TutorialDefinition } from '../../tutorialCatalog'
import { parseVtt, TutorialVideoPlayer } from '../TutorialVideoPlayer'

// Ejemplos aislados del catálogo público. El reproductor sigue soportando
// tramos mixtos y pasos por plataforma aunque la beta use guías escritas.
function recording(key: string): TutorialDefinition {
  const mixed = key === 'first-game'
  return {
    key, title: key, description: key,
    orientation: mixed ? 'mixed' : 'portrait',
    video: tutorialVideo(key, mixed ? [['portrait', 12.6], ['landscape', 89.658]] : [['portrait', 16]]),
    stepCount: mixed ? 19 : key === 'friends' ? 7 : key === 'install' ? 6 : 5,
    platforms: key === 'install' ? [
      { throughStep: 3, label: 'Android · Chrome' },
      { throughStep: 6, label: 'iPhone · Safari' },
    ] : undefined,
  }
}

const originalPlay = HTMLMediaElement.prototype.play
const originalMatchMedia = window.matchMedia
const originalFetch = global.fetch

const VTT: Record<string, string> = {
  '/tutorials/install-1.vtt': Array.from({ length: 6 }, (_, n) =>
    `00:0${n}.000 --> 00:0${n + 1}.000\nInstrucción ${n + 1}`,
  ).join('\n\n'),
  '/tutorials/first-game-1.vtt': 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nEn Inicio toca «Jugar ahora»\n\n2\n00:00:04.000 --> 00:00:12.600\nUn texto largo que ocupa\ndos líneas del bloque\n',
  '/tutorials/first-game-2.vtt': 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:05.000\nSala de espera\n',
  '/tutorials/login-1.vtt': 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:03.000\nEscribe tu número de celular\n',
}

function mockReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({ matches: reduce && query.includes('reduce'), media: query })),
  })
}

function setTime(video: HTMLVideoElement, time: number) {
  Object.defineProperty(video, 'currentTime', { configurable: true, value: time })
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
    mockReducedMotion(false)
    global.fetch = jest.fn((url: string) =>
      Promise.resolve({ ok: url in VTT, text: () => Promise.resolve(VTT[url] ?? '') }),
    ) as unknown as typeof fetch
  })

  afterEach(() => {
    HTMLMediaElement.prototype.play = originalPlay
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    global.fetch = originalFetch
  })

  it('muestra la pantalla dentro de un marco vertical, sin subtítulos encima del video', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)

    const phone = screen.getByTestId('tutorial-phone')
    expect(phone).toHaveAttribute('data-orientation', 'portrait')
    expect(screen.getByTestId('tutorial-screen').className).toContain('aspect-[390/844]')
    const video = container.querySelector('video') as HTMLVideoElement
    expect(video.className).toContain('object-cover')
    expect(video.muted).toBe(true)
    expect(video.querySelector('source')).toHaveAttribute('src', '/tutorials/login-1.mp4')
    expect(video.querySelector('track')).not.toHaveAttribute('default')
    expect(screen.queryByRole('group', { name: /partes del tutorial/i })).not.toBeInTheDocument()

    expect(await screen.findByRole('button', { name: /Escribe tu número de celular/ })).toBeInTheDocument()
    expect(screen.getByTestId('tutorial-caption-text')).toHaveTextContent('Escribe tu número de celular')
    expect(screen.getByText('Paso 1 de 5')).toBeInTheDocument()
    expect(screen.getByTestId('tutorial-caption-text').className).not.toContain('line-clamp')
  })

  it('muestra la plataforma del paso grabado y conserva el salto desde la barra', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('install')} onClose={jest.fn()} />)
    expect(await screen.findByText('Paso 1 de 6 · Android · Chrome')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Paso 5: Instrucción 5' }))
    expect(container.querySelector('video')?.currentTime).toBe(4)
    expect(screen.getByRole('status')).toHaveTextContent('Paso 5 de 6 · iPhone · Safari')
    expect(screen.getByRole('button', { name: 'Paso 5: Instrucción 5' })).toHaveAttribute('aria-current', 'step')
    expect(screen.queryByText(/grabado en la app real/i)).not.toBeInTheDocument()
  })

  it('sigue el video con el subtítulo y numera los pasos entre tramos', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    await screen.findByRole('button', { name: /En Inicio toca/ })

    let video = container.querySelector('video') as HTMLVideoElement
    setTime(video, 6)
    expect(screen.getByTestId('tutorial-caption-text')).toHaveTextContent('Un texto largo que ocupa dos líneas del bloque')
    expect(screen.getByText('Paso 2 de 19')).toBeInTheDocument()
    setTime(video, 20)
    expect(screen.getByText('Paso 2 de 19')).toBeInTheDocument()

    act(() => { fireEvent.ended(video) })
    const phone = screen.getByTestId('tutorial-phone')
    expect(phone).toHaveAttribute('data-orientation', 'landscape')
    expect(screen.getByTestId('tutorial-screen').className).toContain('aspect-[844/390]')
    video = container.querySelector('video') as HTMLVideoElement
    expect(video.querySelector('source')).toHaveAttribute('src', '/tutorials/first-game-2.mp4')
    expect(video).not.toHaveAttribute('poster')
    expect(screen.getByTestId('tutorial-caption-text')).toHaveTextContent('Sala de espera')
    expect(screen.getByText('Paso 3 de 19')).toBeInTheDocument()

    // El último tramo no avanza más.
    act(() => { fireEvent.ended(video) })
    expect(screen.getByTestId('tutorial-phone')).toHaveAttribute('data-orientation', 'landscape')

    fireEvent.click(screen.getByRole('button', { name: /parte 1/i }))
    expect(screen.getByTestId('tutorial-phone')).toHaveAttribute('data-orientation', 'portrait')
    expect(screen.getByRole('button', { name: /parte 1/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('tolera subtítulos que no cargan y no reproduce solo con movimiento reducido', async () => {
    mockReducedMotion(true)
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch
    render(<TutorialVideoPlayer tutorial={recording('wallet')} onClose={jest.fn()} />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    expect(screen.getByText('5 pasos')).toBeInTheDocument()
  })

  it('tolera el bloqueo de autoplay y una respuesta sin éxito', async () => {
    HTMLMediaElement.prototype.play = jest.fn().mockRejectedValue(new Error('NotAllowedError'))
    render(<TutorialVideoPlayer tutorial={recording('friends')} onClose={jest.fn()} />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/tutorials/friends-1.vtt'))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
    expect(screen.getByText('7 pasos')).toBeInTheDocument()
  })

  it('vuelve a la lista de tutoriales', () => {
    const onClose = jest.fn()
    render(<TutorialVideoPlayer tutorial={recording('install')} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /volver a tutoriales/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('en escritorio lista todos los pasos y salta al tocar uno, también de otro tramo', async () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('first-game')} onClose={jest.fn()} />)
    const list = screen.getByRole('list', { name: /pasos del tutorial/i })
    await screen.findByRole('button', { name: /sala de espera/i })
    expect(list.querySelectorAll('li')).toHaveLength(3)
    expect(screen.getByRole('button', { name: /jugar ahora/i })).toHaveAttribute('aria-current', 'step')

    // Mismo tramo: mueve el video al inicio del paso.
    const video = container.querySelector('video') as HTMLVideoElement
    fireEvent.click(screen.getByRole('button', { name: /un texto largo/i }))
    expect(video.currentTime).toBe(4)
    expect(screen.getByText('Paso 2 de 19')).toBeInTheDocument()

    // Otro tramo: cambia de video y busca al cargar los metadatos.
    fireEvent.click(screen.getByRole('button', { name: /sala de espera/i }))
    expect(screen.getByTestId('tutorial-phone')).toHaveAttribute('data-orientation', 'landscape')
    const next = container.querySelector('video') as HTMLVideoElement
    fireEvent.loadedMetadata(next)
    expect(next.currentTime).toBe(0)
    expect(screen.getByText('Paso 3 de 19')).toBeInTheDocument()
    fireEvent.loadedMetadata(next)
  })

  it('el video llena la pantalla del teléfono', () => {
    const { container } = render(<TutorialVideoPlayer tutorial={recording('login')} onClose={jest.fn()} />)
    const video = container.querySelector('video') as HTMLVideoElement
    for (const cls of ['absolute', 'inset-0', 'h-full', 'w-full', 'object-cover']) expect(video.className).toContain(cls)
  })
})
