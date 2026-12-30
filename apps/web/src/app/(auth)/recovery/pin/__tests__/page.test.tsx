import { fireEvent, render, screen } from '@testing-library/react'
import { useActionState } from 'react'
import RecoveryPinPage from '../page'

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useActionState: jest.fn(),
}))

jest.mock('@/app/(auth)/auth-actions', () => ({
  setPlayerPin: jest.fn(),
}))

const mockUseActionState = useActionState as unknown as jest.Mock

describe('RecoveryPinPage', () => {
  const formAction = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseActionState.mockReturnValue([null, formAction, false])
  })

  it('filtra PIN a digitos, valida longitud y confirmacion', () => {
    const { container } = render(<RecoveryPinPage />)

    expect(screen.getByRole('heading', { level: 1, name: /restablece tu clave/i })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Progreso' })).toHaveTextContent('Paso 3 de 3')
    expect(container.querySelector('input[name="flow"]')).toHaveValue('recovery')

    const pinGroup = screen.getByRole('group', { name: /nueva clave de 6 dígitos/i })
    const confirmGroup = screen.getByRole('group', { name: /repite tu nueva clave/i })
    const pinFirst = pinGroup.querySelector('input') as HTMLInputElement
    const confirmFirst = confirmGroup.querySelector('input') as HTMLInputElement
    const hiddenPin = container.querySelector('input[type="hidden"][name="pin"]')

    fireEvent.change(pinFirst, { target: { value: '12a34b' } })
    expect(hiddenPin).toHaveValue('1234')
    fireEvent.blur(pinFirst)
    expect(screen.getByText('La clave debe ser exactamente 6 dígitos numéricos')).toBeInTheDocument()

    fireEvent.paste(pinFirst, { clipboardData: { getData: () => '123456' } })
    expect(screen.queryByText('La clave debe ser exactamente 6 dígitos numéricos')).not.toBeInTheDocument()
    fireEvent.paste(confirmFirst, { clipboardData: { getData: () => '654321' } })
    fireEvent.blur(confirmFirst)
    expect(screen.getByText('Las claves no coinciden')).toBeInTheDocument()

    fireEvent.paste(confirmFirst, { clipboardData: { getData: () => '123456' } })
    expect(screen.queryByText('Las claves no coinciden')).not.toBeInTheDocument()
    fireEvent.paste(pinFirst, { clipboardData: { getData: () => '321654' } })
    expect(screen.getByText('Las claves no coinciden')).toBeVisible()
  })

  it('muestra errores server-side y estado pendiente', () => {
    mockUseActionState.mockReturnValue([
      { error: 'Token vencido', fieldErrors: { pin: 'PIN inseguro', pinConfirm: 'No coincide' } },
      formAction,
      true,
    ])

    render(<RecoveryPinPage />)

    expect(screen.getByText('Token vencido')).toBeInTheDocument()
    expect(screen.getByText('PIN inseguro')).toBeInTheDocument()
    expect(screen.getByText('No coincide')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /guardando/i })).toBeDisabled()
  })
  it('quita el mensaje del servidor al corregir la confirmación y acepta una clave con cero inicial', () => {
    mockUseActionState.mockReturnValue([{ fieldErrors: { pinConfirm: 'Las claves no coinciden' } }, formAction, false])
    const { container } = render(<RecoveryPinPage />)
    const inputs = screen.getAllByLabelText(/dígito 1 de 6/i)
    fireEvent.change(inputs[0], { target: { value: '012345' } })
    fireEvent.change(inputs[1], { target: { value: '012345' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Las claves coinciden')).toBeVisible()
    expect(container.querySelector('[name=pin]')).toHaveValue('012345')
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar confirmación' }))
    expect(inputs[1]).toHaveAttribute('type', 'text')
  })

})
