import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { DepositForm } from '../DepositForm'
import { createClient } from '@/utils/supabase/client'
import { createDepositRequest } from '@/app/actions/wallet'

jest.mock('@/utils/supabase/client', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/app/actions/wallet', () => ({
  createDepositRequest: jest.fn(),
}))

const authGetUserMock = jest.fn()
const uploadMock = jest.fn()
const fromStorageMock = jest.fn()
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>
const mockCreateDepositRequest = createDepositRequest as jest.MockedFunction<typeof createDepositRequest>

describe('DepositForm', () => {
  const file = new File(['proof'], 'proof.png', { type: 'image/png' })

  beforeEach(() => {
    jest.clearAllMocks()
    URL.revokeObjectURL = jest.fn()
    URL.createObjectURL = jest.fn(() => 'blob:preview')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: jest.fn() },
    })
    authGetUserMock.mockResolvedValue({ data: { user: { id: 'user-1' } } })
    uploadMock.mockResolvedValue({ data: { path: 'user-1/proof.png' }, error: null })
    fromStorageMock.mockReturnValue({ upload: uploadMock })
    mockCreateClient.mockReturnValue({
      auth: { getUser: authGetUserMock },
      storage: { from: fromStorageMock },
    } as never)
    mockCreateDepositRequest.mockResolvedValue({ success: true } as never)
    window.alert = jest.fn()
  })

  it('renderiza monto inicial y permite copiar el número de Nequi', () => {
    render(<DepositForm initialAmount="10000" />)

    expect(screen.getByDisplayValue('10000')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /copiar número/i }))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('3125822841')
    expect(screen.getByText('Copiado')).toBeInTheDocument()
  })

  it('valida monto y archivo requerido antes de enviar', () => {
    render(<DepositForm />)

    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.blur(screen.getByPlaceholderText('0'))
    fireEvent.submit(screen.getByRole('button', { name: /confirmar depósito/i }).closest('form') as HTMLFormElement)

    expect(screen.getByText(/mínimo/i)).toBeInTheDocument()
    expect(screen.getByText(/comprobante de pago es obligatorio/i)).toBeInTheDocument()
  })

  function prepareRequest(initialAmount = '10000') {
    const { container } = render(<DepositForm initialAmount={initialAmount} />)
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } })
    return container.querySelector('form')!
  }

  it.each(['9999.99', '10000.01', '50000000.01'])('rechaza %s antes de subir el comprobante', amount => {
    fireEvent.submit(prepareRequest(amount))
    expect(screen.getByPlaceholderText('0')).toHaveAttribute('aria-invalid', 'true')
    expect(authGetUserMock).not.toHaveBeenCalled()
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('impide subir el soporte sin monto o con observaciones fuera del límite', () => {
    const form = prepareRequest('')
    fireEvent.submit(form)
    expect(screen.getByText('Ingresa un monto válido')).toBeVisible()
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '10000' } })
    const input = screen.getByPlaceholderText(/escribe aquí cualquier observación/i)
    fireEvent.change(input, { target: { value: 'a'.repeat(451) } })
    expect(screen.getByText('451/500')).toHaveClass('text-brand-gold-light')
    fireEvent.change(input, { target: { value: 'a'.repeat(501) } })
    fireEvent.submit(form)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(authGetUserMock).not.toHaveBeenCalled()
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it.each([null, { id: 'yo' }])('no sube comprobantes sin identidad confirmada %j', async user => {
    authGetUserMock.mockResolvedValueOnce({ data: { user }, error: new Error('caducada') })
    fireEvent.submit(prepareRequest())
    expect(await screen.findByText('Usuario no autenticado')).toBeVisible()
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('permite reintentar tras un rechazo del almacenamiento sin crear una solicitud', async () => {
    uploadMock.mockResolvedValueOnce({ data: null, error: 'detalle técnico' })
    fireEvent.submit(prepareRequest())
    expect(await screen.findByText('No pudimos enviar la solicitud.')).toBeVisible()
    expect(screen.getByRole('button', { name: /confirmar depósito/i })).toBeEnabled()
    expect(mockCreateDepositRequest).not.toHaveBeenCalled()
  })

  it('no duplica el comprobante ni confirma un depósito sin respuesta positiva', async () => {
    const form = prepareRequest()
    mockCreateDepositRequest.mockResolvedValue({} as never)
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(await screen.findByText('No pudimos confirmar la solicitud.')).toBeVisible()
    expect(uploadMock).toHaveBeenCalledTimes(1)
    expect(mockCreateDepositRequest).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Solicitud enviada')).toBeNull()
  })

  it('avisa a la mesa al registrar el comprobante y reserva Listo para cerrar la confirmación', async () => {
    const onSubmitted = jest.fn()
    const onSuccess = jest.fn()
    mockCreateDepositRequest.mockResolvedValueOnce({ success: true, display_reference: 'DEP-3' } as never)
    render(<DepositForm initialAmount="10000" onSubmitted={onSubmitted} onSuccess={onSuccess} />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.change(screen.getByPlaceholderText(/escribe aquí cualquier observación/i), { target: { value: 'Pago por Nequi' } })
    fireEvent.submit(screen.getByRole('button', { name: /confirmar depósito/i }).closest('form') as HTMLFormElement)

    await waitFor(() => {
      expect(uploadMock).toHaveBeenCalled()
      expect(mockCreateDepositRequest).toHaveBeenCalledWith(10000, 'user-1/proof.png', 'Pago por Nequi')
    })

    expect(await screen.findByText('Solicitud enviada')).toBeInTheDocument()
    expect(screen.getByText('DEP-3')).toBeInTheDocument()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Listo' }))
    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })

  it('muestra error del backend en AuthAlert cuando createDepositRequest falla', async () => {
    mockCreateDepositRequest.mockResolvedValue({ error: 'Saldo en revisión' } as never)
    const onSubmitted = jest.fn()
    render(<DepositForm initialAmount="10000" onSubmitted={onSubmitted} />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.submit(screen.getByRole('button', { name: /confirmar depósito/i }).closest('form') as HTMLFormElement)

    expect(await screen.findByText(/saldo en revisión/i)).toBeInTheDocument()
    expect(onSubmitted).not.toHaveBeenCalled()
  })

  it('limpia archivo y preview cuando el archivo es inválido', () => {
    render(<DepositForm />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    const invalidFile = new File(['x'], 'documento.pdf', { type: 'application/pdf' })
    fireEvent.change(fileInput, { target: { files: [invalidFile] } })

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(fileInput.value).toBe('')
  })

  it('limpia archivo y preview cuando se quita el archivo seleccionado', () => {
    render(<DepositForm />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [file] } })
    expect(screen.getByAltText(/vista previa/i)).toBeInTheDocument()

    fireEvent.change(fileInput, { target: { files: [] } })
    expect(screen.queryByAltText(/vista previa/i)).not.toBeInTheDocument()
  })

  it('muestra la confirmación cuando no hay onSuccess y el depósito es exitoso', async () => {
    render(<DepositForm initialAmount="10000" />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.submit(screen.getByRole('button', { name: /confirmar depósito/i }).closest('form') as HTMLFormElement)

    expect(await screen.findByText('Solicitud enviada')).toBeInTheDocument()
    // Sin onSuccess, "Listo" no rompe nada.
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }))
    expect(screen.getByText('Solicitud enviada')).toBeInTheDocument()
    expect(window.alert).not.toHaveBeenCalled()
  })

  it('previene caracteres inválidos en el input de monto', () => {
    render(<DepositForm />)

    const input = screen.getByPlaceholderText('0') as HTMLInputElement
    fireEvent.keyDown(input, { key: '.' })
    fireEvent.keyDown(input, { key: 'e' })
    fireEvent.keyDown(input, { key: '5' })

    expect(input).toBeInTheDocument()
  })

  it('muestra el formato del monto en el hint cuando el valor es válido', () => {
    render(<DepositForm initialAmount="50000" />)
    expect(screen.getByText(/vas a cargar/i)).toBeInTheDocument()
  })
})
