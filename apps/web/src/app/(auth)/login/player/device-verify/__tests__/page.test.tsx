import { fireEvent, render, screen } from '@testing-library/react'
import { useActionState } from 'react'
import { useSearchParams } from 'next/navigation'
import DeviceVerifyPage from '../page'

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useActionState: jest.fn(),
}))

jest.mock('next/navigation', () => ({
  useSearchParams: jest.fn(),
}))

jest.mock('@/app/(auth)/auth-actions', () => ({
  verifyOtp: jest.fn(),
}))

const mockUseActionState = useActionState as unknown as jest.Mock
const mockUseSearchParams = useSearchParams as jest.MockedFunction<typeof useSearchParams>

function setSearchParams(params: Record<string, string>) {
  mockUseSearchParams.mockReturnValue({
    get: (name: string) => params[name] ?? null,
  } as ReturnType<typeof useSearchParams>)
}

describe('DeviceVerifyPage', () => {
  const formAction = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    setSearchParams({ phone: '3005556677' })
    mockUseActionState.mockReturnValue([null, formAction, false])
  })

  it('sin teléfono no habilita el reenvío ni suplanta un destinatario', () => {
    setSearchParams({})
    const { container } = render(<DeviceVerifyPage />)
    expect(container.querySelector('input[name="phone"]')).toHaveValue('')
    expect(screen.getByRole('button', { name: /reintentar envío/i })).toBeDisabled()
  })

  it('renderiza verificacion de dispositivo y fija el flujo device-verify', () => {
    const { container } = render(<DeviceVerifyPage />)

    expect(screen.getByText(/dispositivo nuevo/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Verifica tu identidad', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('3005556677')).toBeInTheDocument()
    expect(container.querySelector('input[name="phone"]')).toHaveValue('3005556677')
    expect(container.querySelector('input[name="flow"]')).toHaveValue('device-verify')
    expect(screen.getByText(/recordado por 30 días/i)).toBeInTheDocument()
  })

  it('muestra error y bloquea el boton mientras verifica', () => {
    mockUseActionState.mockReturnValue([{ error: 'Dispositivo rechazado' }, formAction, true])

    render(<DeviceVerifyPage />)

    expect(screen.getByText('Dispositivo rechazado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /verificando/i })).toBeDisabled()
  })

  it('al corregir el código retira su aviso, conserva el de sesión y valida antes del envío', () => {
    const submit = jest.fn()
    mockUseActionState.mockReturnValue([
      { fieldErrors: { token: 'SMS rechazado' }, error: 'Revisa la sesión' }, submit, false,
    ])
    const { container } = render(<DeviceVerifyPage />)
    const digits = screen.getAllByLabelText(/dígito \d de 6/i)
    expect(screen.getByText('SMS rechazado')).toBeVisible()
    fireEvent.change(digits[0], { target: { value: '05' } })
    expect(screen.queryByText('SMS rechazado')).toBeNull()
    expect(screen.getByText('Revisa la sesión')).toBeVisible()
    fireEvent.submit(container.querySelector('form')!)
    expect(digits[2]).toHaveFocus()
    expect(screen.getByText(/exactamente 6 dígitos/i)).toBeVisible()
    expect(submit).not.toHaveBeenCalled()
  })
})
