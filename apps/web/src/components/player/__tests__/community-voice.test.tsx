import { act, fireEvent, render, screen } from '@testing-library/react'
import { TalkControls } from '../community-voice'
import { createLocalAudioTrack } from 'livekit-client'

const mockParticipant = { publishTrack: jest.fn(), unpublishTrack: jest.fn(async () => {}) }
jest.mock('@livekit/components-react', () => ({
  useLocalParticipant: () => ({ localParticipant: mockParticipant }),
  useTracks: () => [],
  useParticipants: () => [{ name: 'Yo', isLocal: true }],
}))
jest.mock('livekit-client', () => ({
  createLocalAudioTrack: jest.fn(),
  Track: { Source: { Microphone: 'microphone' } },
}))

beforeEach(() => jest.clearAllMocks())

it('soltar antes de recibir permiso cierra la pista sin publicar', async () => {
  let ready!: (track: { stop: jest.Mock }) => void
  const track = { stop: jest.fn() }
  ;(createLocalAudioTrack as jest.Mock).mockReturnValueOnce(new Promise(resolve => { ready = resolve }))
  render(<TalkControls muted={new Map()} toggle={jest.fn()} />)
  const button = screen.getByText('Mantén pulsado para hablar')
  fireEvent.keyDown(button, { key: ' ' })
  fireEvent.keyUp(button, { key: ' ' })
  await act(async () => { ready(track) })
  expect(track.stop).toHaveBeenCalledTimes(1)
  expect(mockParticipant.publishTrack).not.toHaveBeenCalled()
})

it('corta el audio al perder el foco y al desmontar el panel', async () => {
  const track = { stop: jest.fn() }
  ;(createLocalAudioTrack as jest.Mock).mockResolvedValue(track)
  const { unmount } = render(<TalkControls muted={new Map()} toggle={jest.fn()} />)
  const button = screen.getByText('Mantén pulsado para hablar')
  await act(async () => { fireEvent.keyDown(button, { key: 'Enter' }) })
  expect(mockParticipant.publishTrack).toHaveBeenCalledTimes(1)
  fireEvent.blur(window)
  expect(track.stop).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.keyDown(button, { key: ' ' }) })
  unmount()
  expect(track.stop).toHaveBeenCalledTimes(2)
  expect(mockParticipant.unpublishTrack).toHaveBeenCalledTimes(2)
})
