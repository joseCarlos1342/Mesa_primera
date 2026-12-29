import { fireEvent, render, screen } from '@testing-library/react'
import { useActionState } from 'react'
import { useSearchParams } from 'next/navigation'
import VerifyPage from '../page'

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

describe('VerifyPage', () => {
  const formAction = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    setSearchParams({ phone: '3001234567', flow: 'register' })
    mockUseActionState.mockReturnValue([null, formAction, false])
  })

  it('sin teléfono no habilita el reenvío ni suplanta un destinatario', () => {
    setSearchParams({})
    const { container } = render(<VerifyPage />)
    expect(container.querySelector('input[name="phone"]')).toHaveValue('')
    expect(screen.getByRole('button', { name: /reintentar envío/i })).toBeDisabled()
  })

  it('renderiza telefono y conserva phone/flow en inputs ocultos', () => {
    const { container } = render(<VerifyPage />)

    expect(screen.getByRole('heading', { name: 'Verifica tu código', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('3001234567')).toBeInTheDocument()
    expect(screen.getAllByLabelText(/dígito \d de 6/i)).toHaveLength(6)
    expect(container.querySelector('input[type="hidden"][name="token"]')).toBeInTheDocument()
    expect(container.querySelector('input[name="phone"]')).toHaveValue('3001234567')
    expect(container.querySelector('input[name="flow"]')).toHaveValue('register')
    expect(screen.getByRole('button', { name: /confirmar código/i })).toBeEnabled()
  })

  it('usa login como flujo por defecto y muestra error/estado pendiente', () => {
    setSearchParams({ phone: '3112223344' })
    mockUseActionState.mockReturnValue([{ error: 'Código inválido' }, formAction, true])

    const { container } = render(<VerifyPage />)

    expect(screen.getByText('Código inválido')).toBeInTheDocument()
    expect(container.querySelector('input[name="flow"]')).toHaveValue('login')
    expect(screen.getByRole('button', { name: /autenticando/i })).toBeDisabled()
  })

  it('al corregir el código retira su aviso, conserva el de sesión y valida antes del envío', () => {
    const submit = jest.fn()
    mockUseActionState.mockReturnValue([
      { fieldErrors: { token: 'SMS rechazado' }, error: 'Revisa la sesión' }, submit, false,
    ])
    const { container } = render(<VerifyPage />)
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
