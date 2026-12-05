import { fireEvent, render, screen } from '@testing-library/react'
import { getTutorialDefinition } from '../../tutorialCatalog'
import { TutorialVideoPlayer } from '../TutorialVideoPlayer'

const originalPlay = HTMLMediaElement.prototype.play
const originalMatchMedia = window.matchMedia

function mockReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({ matches: reduce && query.includes('reduce'), media: query })),
  })
}

describe('TutorialVideoPlayer', () => {
  afterEach(() => {
    HTMLMediaElement.prototype.play = originalPlay
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  })

  it('muestra el video silenciado con su póster y subtítulos en español', () => {
    HTMLMediaElement.prototype.play = jest.fn().mockResolvedValue(undefined)
    mockReducedMotion(false)
    const tutorial = getTutorialDefinition('first-game')
    const { container } = render(<TutorialVideoPlayer tutorial={tutorial} onClose={jest.fn()} />)

    const video = container.querySelector('video') as HTMLVideoElement
    expect(video).toHaveAttribute('poster', '/tutorials/first-game-tutorial-poster.jpg')
    expect(video.muted).toBe(true)
    expect(video).toHaveAttribute('aria-label', 'Video: Cómo jugar tu primera partida')
    expect(video.querySelector('source')).toHaveAttribute('src', '/tutorials/first-game-tutorial.mp4')
    const track = video.querySelector('track')
    expect(track).toHaveAttribute('src', '/tutorials/first-game-tutorial.vtt')
    expect(track).toHaveAttribute('srclang', 'es')
    expect(screen.getByText(/19 pasos, con subtítulos en español/i)).toBeInTheDocument()
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
  })

  it('no reproduce solo con movimiento reducido y tolera el bloqueo de autoplay', () => {
    HTMLMediaElement.prototype.play = jest.fn().mockRejectedValue(new Error('NotAllowedError'))
    mockReducedMotion(true)
    render(<TutorialVideoPlayer tutorial={getTutorialDefinition('login')} onClose={jest.fn()} />)
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()

    mockReducedMotion(false)
    expect(() => render(<TutorialVideoPlayer tutorial={getTutorialDefinition('wallet')} onClose={jest.fn()} />)).not.toThrow()
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
  })

  it('activa la pista de subtítulos aunque el navegador ignore default', () => {
    HTMLMediaElement.prototype.play = jest.fn().mockReturnValue(undefined)
    mockReducedMotion(false)
    const track = { mode: 'disabled' }
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'textTracks')
    Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', { configurable: true, get: () => [track] })
    try {
      render(<TutorialVideoPlayer tutorial={getTutorialDefinition('friends')} onClose={jest.fn()} />)
      expect(track.mode).toBe('showing')
    } finally {
      if (descriptor) Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', descriptor)
      else delete (HTMLMediaElement.prototype as unknown as { textTracks?: unknown }).textTracks
    }
  })

  it('vuelve a la lista de tutoriales', () => {
    HTMLMediaElement.prototype.play = jest.fn().mockResolvedValue(undefined)
    mockReducedMotion(false)
    const onClose = jest.fn()
    render(<TutorialVideoPlayer tutorial={getTutorialDefinition('install')} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /volver a tutoriales/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
