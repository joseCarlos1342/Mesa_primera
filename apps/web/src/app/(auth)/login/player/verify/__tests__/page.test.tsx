import { render, screen } from '@testing-library/react'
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

  it('ignora teléfono y flujo indicados en la URL', () => {
    const { container } = render(<VerifyPage />)

    expect(screen.getByRole('heading', { name: 'Verifica tu código', level: 1 })).toBeInTheDocument()
    expect(screen.queryByText('3001234567')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/dígito \d de 6/i)).toHaveLength(6)
    expect(container.querySelector('input[type="hidden"][name="token"]')).toBeInTheDocument()
    expect(container.querySelector('input[name="phone"]')).toBeNull()
    expect(container.querySelector('input[name="flow"]')).toHaveValue('login-set-pin')
    expect(screen.getByRole('button', { name: /confirmar código/i })).toBeEnabled()
  })

  it('usa el flujo de configuración de PIN y muestra error/estado pendiente', () => {
    setSearchParams({ phone: '3112223344' })
    mockUseActionState.mockReturnValue([{ fieldErrors: { token: 'Código inválido' } }, formAction, true])

    const { container } = render(<VerifyPage />)

    expect(screen.getByText('Código inválido')).toBeInTheDocument()
    expect(container.querySelector('input[name="flow"]')).toHaveValue('login-set-pin')
    expect(screen.getByRole('button', { name: /autenticando/i })).toBeDisabled()
  })
})
