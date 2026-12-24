import { act, fireEvent, render, screen } from '@testing-library/react'
import CommunityVoice, { TalkControls } from '../community-voice'
import { createLocalAudioTrack } from 'livekit-client'

const mockParticipant = { publishTrack: jest.fn(), unpublishTrack: jest.fn(async () => {}) }
const mockRemote = { name: "Ana", identity: "s1", metadata: "p1", isSpeaking:true }
const mockLocal = { name: "Yo", isLocal:true, identity:"s2" }
const mockRoom = jest.fn(({children}: React.PropsWithChildren) => children)
jest.mock('@livekit/components-react', () => ({
  useLocalParticipant: () => ({ localParticipant: mockParticipant }),
  LiveKitRoom: (props:React.PropsWithChildren) => mockRoom(props),
  StartAudio: ({label}:{label:string}) => <button>{label}</button>,
  AudioTrack: () => <div data-testid="audio-remoto" />,
  useTracks: () => [mockLocal, mockRemote].map(participant => ({participant, publication:{trackSid:participant.identity}})),
  useParticipants: () => [mockLocal, mockRemote, { identity:"s3" }],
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

it('entra sin publicar y permite silenciar por identidad estable o por sesión', () => {
  const controls = {grant:{url:'wss://voz.invalid',token:'prueba'}, leave:jest.fn(), toggle:jest.fn()}
  const {rerender} = render(<CommunityVoice {...controls} muted={new Map()} />)
  expect(mockRoom).toHaveBeenCalledWith(expect.objectContaining({
    serverUrl:controls.grant.url, token:controls.grant.token, audio:false, video:false,
    onError:controls.leave, onDisconnected:controls.leave,
  }))
  expect(screen.getByText('3 en voz · Ana')).toBeInTheDocument()
  expect(screen.getAllByTestId('audio-remoto')).toHaveLength(1)
  fireEvent.click(screen.getByText('Silenciar a Ana'))
  expect(controls.toggle).toHaveBeenCalledWith('p1','Ana')
  fireEvent.click(screen.getByText('Silenciar a'))
  expect(controls.toggle).toHaveBeenCalledWith('s3','Jugador')
  rerender(<CommunityVoice {...controls} muted={new Map([['p1','Ana']])} />)
  expect(screen.queryByTestId('audio-remoto')).toBeNull()
  fireEvent.click(screen.getByText('Activar a Ana'))
  expect(controls.toggle).toHaveBeenLastCalledWith('p1','Ana')
  fireEvent.click(screen.getByText('Salir de voz'))
  expect(controls.leave).toHaveBeenCalledTimes(1)
  expect(createLocalAudioTrack).not.toHaveBeenCalled()
})

it('si se suelta mientras se publica, retira la pista tardía y no muestra que se está hablando',async () => {
  let finish!: () => void
  const track = { stop:jest.fn() }
  ;(createLocalAudioTrack as jest.Mock).mockResolvedValueOnce(track)
  mockParticipant.publishTrack.mockReturnValueOnce(new Promise<void>(resolve => {finish=resolve}))
  render(<TalkControls muted={new Map()} toggle={jest.fn()} />)
  const button = screen.getByText('Mantén pulsado para hablar')
  await act(async () => {fireEvent.keyDown(button,{key:'Enter'})})
  fireEvent.keyDown(button,{key:'Enter'})
  fireEvent.keyDown(button,{key:'Enter',repeat:true})
  expect(createLocalAudioTrack).toHaveBeenCalledTimes(1)
  fireEvent.keyUp(button,{key:'Enter'})
  expect(track.stop).toHaveBeenCalledTimes(1)
  const previous = mockParticipant.unpublishTrack.mock.calls.length
  await act(async () => {finish()})
  expect(mockParticipant.unpublishTrack.mock.calls.length).toBeGreaterThan(previous)
  expect(mockParticipant.unpublishTrack).toHaveBeenLastCalledWith(track)
  expect(screen.queryByRole('status')).toBeNull()
})

it('ignora el botón auxiliar y explica un permiso rechazado sin publicar audio', async () => {
  ;(createLocalAudioTrack as jest.Mock).mockRejectedValueOnce(Error('Sin permiso'))
  render(<TalkControls muted={new Map()} toggle={jest.fn()} />)
  const button = screen.getByText('Mantén pulsado para hablar')
  const capture = jest.fn()
  button.setPointerCapture = capture
  function press(primary:boolean, key:number) {
    const event = new MouseEvent('pointerdown',{bubbles:true,button:key})
    Object.defineProperties(event,{isPrimary:{value:primary},pointerId:{value:42}})
    fireEvent(button,event)
  }
  press(false,0)
  press(true,2)
  expect(fireEvent.contextMenu(button)).toBe(false)
  expect(capture).not.toHaveBeenCalled()
  await act(async () => {press(true,0)})
  expect(capture).toHaveBeenCalledWith(42)
  expect(screen.getByRole('status')).toHaveTextContent('Revisa el permiso')
  expect(mockParticipant.publishTrack).not.toHaveBeenCalled()
})

it('sin metadatos usa la sesión para silenciar y muestra el canal en silencio', () => {
  const initial = {...mockRemote}
  try {
    Object.assign(mockRemote,{metadata:'',isSpeaking:false})
    const toggle = jest.fn()
    render(<TalkControls muted={new Map([['s1','Ana']])} toggle={toggle} />)
    expect(screen.getByText(/Nadie está hablando/)).toBeInTheDocument()
    expect(screen.queryByTestId('audio-remoto')).toBeNull()
    fireEvent.click(screen.getByText('Activar a Ana'))
    expect(toggle).toHaveBeenCalledWith('s1','Ana')
  } finally {
    Object.assign(mockRemote,initial)
  }
})
