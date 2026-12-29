import { act, fireEvent, render, screen } from '@testing-library/react'
import { useActionState } from 'react'
import { useSearchParams } from 'next/navigation'

import RegisterVerifyPage from '../page'
import { InviteMode } from '@/components/auth/invite-only'
import { resendOtp, verifyOtp } from '../../../../auth-actions'

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useActionState: jest.fn(),
}))

jest.mock('next/navigation', () => ({
  useSearchParams: jest.fn(),
}))

jest.mock('../../../../auth-actions', () => ({
  resendOtp: jest.fn(),
  verifyOtp: jest.fn(),
}))

const mockUseActionState = useActionState as unknown as jest.Mock
const mockUseSearchParams = useSearchParams as unknown as jest.Mock

function setupActionState(tuple: [unknown, jest.Mock, boolean] = [null, jest.fn(), false]) {
  mockUseActionState.mockImplementation((action: unknown) => {
    if (action === verifyOtp) return tuple
    throw new Error('Unexpected action passed to useActionState mock')
  })
}

describe('RegisterVerifyPage', () => {
  it('al cerrar las altas no pide un código que ya no podrá verificar ni ofrece reenviarlo', () => {
    render(<InviteMode enabled={false} notice={<h1>Registro cerrado</h1>}><RegisterVerifyPage /></InviteMode>)
    expect(screen.getByRole('heading', { name: 'Registro cerrado' })).toBeVisible()
    expect(screen.queryByRole('group', { name: 'Código del SMS' })).toBeNull()
    expect(screen.queryByText(/reenviar/i)).toBeNull()
    expect(mockUseActionState).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseSearchParams.mockReturnValue({
      get: jest.fn((key: string) => (key === 'phone' ? '+573001234567' : null)),
    })
    setupActionState()
  })

  it('asocia el rechazo al código sin mostrar el número del destinatario', () => {
    setupActionState([{ fieldErrors: { token: 'Código vencido' } }, jest.fn(), false])
    const { container } = render(<RegisterVerifyPage />)
    expect(screen.getByText('Código vencido')).toBeVisible()
    expect(container.querySelector('input[name="phone"]')).toBeNull()
  })

  it('mantiene el teléfono fuera del formulario y muestra el código', () => {
    const { container } = render(<RegisterVerifyPage />)

    expect(screen.getByRole('heading', { name: /confirma tu número/i, level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Progreso' })).toHaveTextContent('Paso 2 de 3')
    expect(screen.queryByText('+573001234567')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: /código del sms/i })).toBeInTheDocument()
    expect(screen.getAllByLabelText(/dígito \d de 6/i)[0]).toHaveAttribute('autocomplete', 'one-time-code')
    expect(container.querySelector('input[type="hidden"][name="token"]')).toHaveValue('')
    expect(container.querySelector('input[name="phone"]')).toBeNull()
    expect(container.querySelector('input[name="flow"]')).toHaveValue('register')
    expect(screen.getByRole('button', { name: /confirmar código/i })).toBeEnabled()
  })

  it('renderiza error del action', () => {
    setupActionState([{ error: 'Código inválido' }, jest.fn(), false])
    render(<RegisterVerifyPage />)

    expect(screen.getByText(/código inválido/i)).toBeInTheDocument()
  })

  it('muestra estado pending en el submit', () => {
    setupActionState([null, jest.fn(), true])
    render(<RegisterVerifyPage />)

    expect(screen.getByRole('button', { name: /verificando/i })).toBeDisabled()
  })

  it('permite corregir el código SMS y nunca muestra un botón para revelar una clave', () => {
    setupActionState([{ fieldErrors: { token: 'Revisa los seis dígitos' } }, jest.fn(), false])
    render(<RegisterVerifyPage />)
    expect(screen.getByText('Revisa los seis dígitos')).toBeVisible()
    fireEvent.change(screen.getByLabelText(/dígito 1 de 6/i), { target: { value: '012345' } })
    expect(screen.queryByText('Revisa los seis dígitos')).toBeNull()
    expect(screen.queryByRole('button', { name: /mostrar clave/i })).toBeNull()
  })

  it('no envía códigos incompletos y dirige el foco al primer dígito que falta', () => {
    const submit = jest.fn()
    setupActionState([null, submit, false])
    const { container } = render(<RegisterVerifyPage />)
    const form = container.querySelector('form')!
    const digits = screen.getAllByLabelText(/dígito \d de 6/i)
    fireEvent.change(digits[0], { target: { value: '013' } })
    expect(fireEvent.submit(form)).toBe(false)
    expect(digits[3]).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent(/exactamente 6 dígitos/i)
    expect(submit).not.toHaveBeenCalled()
    fireEvent.change(digits[3], { target: { value: '345' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.submit(form)
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('descuenta el tiempo que pasó en la aplicación de mensajes al volver al registro', () => {
    jest.useFakeTimers()
    try {
      render(<RegisterVerifyPage />)
      const resend = screen.getByRole('button', { name: /reintentar envío/i })
      const started = Date.now()
      jest.setSystemTime(started + 59_500)
      fireEvent(document, new Event('visibilitychange'))
      expect(resend).toHaveTextContent('Reintentar envío (1s)')
      expect(resend).toBeDisabled()
      jest.setSystemTime(started + 60_000)
      fireEvent(document, new Event('visibilitychange'))
      expect(resend).toBeEnabled()
      expect(resendOtp).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('evita verificar el código anterior durante el reenvío y lo conserva si el SMS falla', async () => {
    jest.useFakeTimers()
    try {
      const sending = Promise.withResolvers<{ error: string }>()
      jest.mocked(resendOtp).mockReturnValueOnce(sending.promise)
      const submit = jest.fn()
      setupActionState([null, submit, false])
      const { container } = render(<RegisterVerifyPage />)
      const confirm = screen.getByRole('button', { name: /confirmar código/i })
      const digit = screen.getByLabelText(/dígito 1 de 6/i)
      fireEvent.change(digit, { target: { value: '012345' } })
      for (let i = 0; i < 60; i++) act(() => jest.advanceTimersByTime(1000))
      fireEvent.click(screen.getByRole('button', { name: /reintentar envío/i }))
      expect(confirm).toBeDisabled()
      expect(digit).toBeDisabled()
      expect(fireEvent.submit(confirm.closest('form')!)).toBe(false)
      expect(submit).not.toHaveBeenCalled()
      await act(async () => sending.resolve({ error: 'No se envió' }))
      expect(confirm).toBeEnabled()
      expect(digit).toBeEnabled()
      expect(container.querySelector('input[name="token"]')).toHaveValue('012345')
    } finally {
      jest.useRealTimers()
    }
  })

  it('descarta el error general del SMS anterior únicamente tras un reenvío confirmado', async () => {
    jest.useFakeTimers()
    try {
      const message = 'No pudimos verificar el código. Intenta de nuevo en unos minutos.'
      const response = () => setupActionState([{ error: message }, jest.fn(), false])
      response()
      jest.mocked(resendOtp).mockResolvedValueOnce({ error: 'No se envió' }).mockResolvedValueOnce({ ok: true })
      const { rerender } = render(<RegisterVerifyPage />)
      act(() => jest.advanceTimersByTime(60_000))
      const resend = screen.getByRole('button', { name: /reintentar envío/i })
      await act(async () => { fireEvent.click(resend) })
      expect(screen.getByText(message)).toBeVisible()
      await act(async () => { fireEvent.click(resend) })
      expect(screen.getByRole('status')).toHaveTextContent('Enviamos un nuevo código por SMS.')
      expect(screen.queryByText(message)).toBeNull()
      response()
      rerender(<RegisterVerifyPage />)
      expect(screen.getByText(message)).toBeVisible()
    } finally {
      jest.useRealTimers()
    }
  })

  it('limpia y enfoca el código solo si se confirma el reenvío', async () => {
    jest.useFakeTimers()
    try {
      const resend = jest.mocked(resendOtp)
      resend.mockResolvedValueOnce({ error: 'Reenvío no disponible' }).mockResolvedValueOnce({ ok: true })
      const { container } = render(<RegisterVerifyPage />)
      const digits = screen.getAllByLabelText(/dígito \d de 6/i)
      fireEvent.change(digits[0], { target: { value: '012345' } })
      const hidden = container.querySelector('input[name="token"]')
      for (let i = 0; i < 60; i++) act(() => jest.advanceTimersByTime(1000))
      const button = screen.getByRole('button', { name: /reintentar envío/i })
      await act(async () => { fireEvent.click(button) })
      expect(screen.getByText('Reenvío no disponible')).toBeVisible()
      expect(hidden).toHaveValue('012345')
      await act(async () => { fireEvent.click(button) })
      expect(container.querySelector('input[name="token"]')).toHaveValue('')
      expect(screen.getByLabelText(/dígito 1 de 6/i)).toHaveFocus()
    } finally {
      jest.useRealTimers()
    }
  })
})
