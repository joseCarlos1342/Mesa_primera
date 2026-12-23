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
})
