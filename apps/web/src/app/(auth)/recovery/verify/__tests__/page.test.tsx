import { fireEvent, render, screen } from '@testing-library/react'
import { useActionState } from 'react'
import { useSearchParams } from 'next/navigation'
import RecoveryVerifyPage from '../page'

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

describe('RecoveryVerifyPage', () => {
  const formAction = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    setSearchParams({ phone: '3009991122' })
    mockUseActionState.mockReturnValue([null, formAction, false])
  })

  it('asocia el rechazo al código sin mostrar el número del destinatario', () => {
    mockUseActionState.mockReturnValue([{ fieldErrors: { token: 'Código vencido' } }, jest.fn(), false])
    const { container } = render(<RecoveryVerifyPage />)
    expect(screen.getByText('Código vencido')).toBeVisible()
    expect(container.querySelector('input[name="phone"]')).toBeNull()
  })

  it('renderiza recuperacion con telefono y flujo recovery', () => {
    const { container } = render(<RecoveryVerifyPage />)

    expect(screen.getByRole('group', { name: 'Progreso' })).toHaveTextContent('Paso 2 de 3')
    expect(screen.getByRole('heading', { name: 'Confirma tu identidad', level: 1 })).toBeInTheDocument()
    expect(screen.queryByText('3009991122')).not.toBeInTheDocument()
    expect(container.querySelector('input[name="phone"]')).toBeNull()
    expect(container.querySelector('input[name="flow"]')).toHaveValue('recovery')
    expect(screen.getByRole('button', { name: /confirmar código/i })).toBeEnabled()
  })

  it('muestra error del OTP', () => {
    mockUseActionState.mockReturnValue([{ error: 'Código vencido' }, formAction, false])

    render(<RecoveryVerifyPage />)

    expect(screen.getByText('Código vencido')).toBeInTheDocument()
  })

  it('bloquea el submit mientras verifica', () => {
    mockUseActionState.mockReturnValue([null, formAction, true])

    render(<RecoveryVerifyPage />)

    expect(screen.getByRole('button', { name: /verificando/i })).toBeDisabled()
  })

  it('al corregir el código retira su aviso, conserva el de sesión y valida antes del envío', () => {
    const submit = jest.fn()
    mockUseActionState.mockReturnValue([
      { fieldErrors: { token: 'SMS rechazado' }, error: 'Revisa la sesión' }, submit, false,
    ])
    const { container } = render(<RecoveryVerifyPage />)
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
