import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { OtpResendControl } from '../OtpResendControl'
import { resendOtp } from '@/app/(auth)/auth-actions'

jest.mock('../turnstile-widget', () => ({
  TurnstileWidget: () => <input type="hidden" name="cf-turnstile-response" value="demo" />,
}))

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

  it('ignora un segundo envío del formulario durante la espera y la petición', async () => {
    const pending = Promise.withResolvers<{ ok: true }>()
    mockResendOtp.mockReturnValueOnce(pending.promise)
    render(<OtpResendControl flow="register" changePhoneHref="/register/player" initialCooldownSeconds={1} />)
    const form = screen.getByRole('button').closest('form')!
    fireEvent.submit(form)
    expect(mockResendOtp).not.toHaveBeenCalled()
    act(() => jest.advanceTimersByTime(1000))
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(mockResendOtp).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve({ ok: true }))
    expect(screen.getByRole('button')).toBeDisabled()
  })

  it('mantiene el botón deshabilitado durante el cooldown y permite reenviar al terminar', async () => {
    mockResendOtp.mockResolvedValueOnce({ ok: true })
    render(<OtpResendControl flow="register" changePhoneHref="/register/player" initialCooldownSeconds={2} />)

    const button = screen.getByRole('button', { name: /reintentar envío \(2s\)/i })
    expect(button).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Cambiar número' })).toHaveAttribute('href', '/register/player')

    act(() => { jest.advanceTimersByTime(1000) })
    expect(screen.getByRole('button', { name: /reintentar envío \(1s\)/i })).toBeDisabled()
    act(() => { jest.advanceTimersByTime(1000) })

    const readyButton = screen.getByRole('button', { name: 'Reintentar envío' })
    expect(readyButton).toBeEnabled()

    fireEvent.click(readyButton)
    await waitFor(() => expect(mockResendOtp).toHaveBeenCalledWith('register', expect.any(FormData)))
    expect(mockResendOtp.mock.calls[0][1].get('cf-turnstile-response')).toBe('demo')
    expect(await screen.findByRole('status')).toHaveTextContent('Enviamos un nuevo código por SMS.')
    expect(screen.getByRole('button', { name: /reintentar envío \(2s\)/i })).toBeDisabled()
  })

  it('muestra error devuelto por la acción o por excepción sin reiniciar cooldown', async () => {
    mockResendOtp
      .mockResolvedValueOnce({ error: 'Espera 60 segundos antes de solicitar otro código.' })
      .mockRejectedValueOnce(new Error('network'))

    render(<OtpResendControl flow="login-set-pin" changePhoneHref="/login/player" initialCooldownSeconds={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 60 segundos')
    expect(screen.getByRole('button', { name: 'Reintentar envío' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos reenviar el código')
  })
})
