import { render } from '@testing-library/react'
import { useCardPreloader } from '../useCardPreloader'

function CardPreloaderProbe() {
  useCardPreloader()
  return null
}

describe('useCardPreloader', () => {
  const originalImage = global.Image

  afterEach(() => {
    global.Image = originalImage
  })

  it('precarga cartas españolas y dorso solo una vez', () => {
    const loadedSources: string[] = []

    class MockImage {
      set src(value: string) {
        loadedSources.push(value)
      }
    }

    global.Image = MockImage as unknown as typeof Image

    const { unmount } = render(<CardPreloaderProbe />)

    expect(loadedSources).toHaveLength(29)
    for (const suit of ['oros', 'copas', 'espadas', 'bastos']) {
      for (let i = 1; i <= 7; i++) expect(loadedSources).toContain(`/cards/0${i}-${suit}.webp?v=4`)
    }
    expect(loadedSources).toContain('/cards/dorso.svg')

    unmount()
    render(<CardPreloaderProbe />)

    expect(loadedSources).toHaveLength(29)
  })
})
