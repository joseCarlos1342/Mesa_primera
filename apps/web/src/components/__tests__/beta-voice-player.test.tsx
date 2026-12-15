import { fireEvent, render, screen } from '@testing-library/react'
import { getBetaVoice } from '@/app/actions/beta-voice'
import { BetaVoicePlayer } from '../beta-voice-player'

jest.mock('@/app/actions/beta-voice', () => ({ getBetaVoice: jest.fn() }))

const load = jest.mocked(getBetaVoice)
const player = <BetaVoicePlayer ticketId="case-1" />

it('solo carga al pedirlo, ofrece controles sin reproducción automática y revoca al salir', async () => {
  URL.createObjectURL = jest.fn(() => 'blob:local')
  URL.revokeObjectURL = jest.fn()
  const { unmount } = render(player)
  expect(load).not.toHaveBeenCalled()
  load.mockResolvedValueOnce({ data: new Blob(['voz']) })
  fireEvent.click(screen.getByRole('button', { name: 'Escuchar nota de voz' }))
  const audio = await screen.findByLabelText('Nota de voz del reporte')
  expect(audio).toHaveAttribute('controls')
  expect(audio).not.toHaveAttribute('autoplay')
  expect(audio).toHaveAttribute('src', 'blob:local')
  expect(load).toHaveBeenCalledWith('case-1')
  unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local')
})

it('al caducar o perder la red permite reintentar sin exponer errores del proveedor', async () => {
  load.mockRejectedValueOnce(new Error('privado')).mockResolvedValueOnce({ error: 'Nota no disponible' })
  render(player)
  fireEvent.click(screen.getByRole('button'))
  expect(await screen.findByRole('alert')).not.toHaveTextContent('privado')
  fireEvent.click(screen.getByRole('button'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Nota no disponible')
})
