import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { OtpResendControl } from '../OtpResendControl'
import { resendOtp } from '@/app/(auth)/auth-actions'

jest.mock('@/app/(auth)/auth-actions', () => ({
  resendOtp: jest.fn(),
}))

const mockResendOtp = resendOtp as jest.MockedFunction<typeof resendOtp>

describe('OtpResendControl (AUTH-05)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('mantiene el botón deshabilitado durante el cooldown y permite reenviar al terminar', async () => {
    mockResendOtp.mockResolvedValueOnce({ ok: true })
    render(<OtpResendControl phone="+573001234567" flow="register" changePhoneHref="/register/player" initialCooldownSeconds={2} />)

    const button = screen.getByRole('button', { name: /reintentar envío \(2s\)/i })
    expect(button).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Cambiar número' })).toHaveAttribute('href', '/register/player')

    act(() => { jest.advanceTimersByTime(1000) })
    expect(screen.getByRole('button', { name: /reintentar envío \(1s\)/i })).toBeDisabled()
    act(() => { jest.advanceTimersByTime(1000) })

    const readyButton = screen.getByRole('button', { name: 'Reintentar envío' })
    expect(readyButton).toBeEnabled()

    fireEvent.click(readyButton)
    await waitFor(() => expect(mockResendOtp).toHaveBeenCalledWith('+573001234567', 'register'))
    expect(await screen.findByRole('status')).toHaveTextContent('Enviamos un nuevo código por SMS.')
    expect(screen.getByRole('button', { name: /reintentar envío \(2s\)/i })).toBeDisabled()
  })

  it('muestra error devuelto por la acción o por excepción sin reiniciar cooldown', async () => {
    mockResendOtp
      .mockResolvedValueOnce({ error: 'Espera 60 segundos antes de solicitar otro código.' })
      .mockRejectedValueOnce(new Error('network'))

    render(<OtpResendControl phone="+573001234567" flow="login" changePhoneHref="/login/player" initialCooldownSeconds={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 60 segundos')
    expect(screen.getByRole('button', { name: 'Reintentar envío' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos reenviar el código')
  })

  it('deshabilita el reenvío cuando no hay número en la URL', () => {
    render(<OtpResendControl phone="" flow="recovery" changePhoneHref="/recovery" initialCooldownSeconds={0} />)
    expect(screen.getByRole('button', { name: 'Reintentar envío' })).toBeDisabled()
  })
})
