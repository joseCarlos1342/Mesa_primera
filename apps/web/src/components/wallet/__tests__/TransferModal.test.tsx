import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { TransferModal } from '../TransferModal'
import { getTransferReceipt, lookupUserByPhone, transferToPlayer } from '@/app/actions/transfer'
import { getAvatarSvg } from '@/utils/avatars'

jest.mock('@/app/actions/transfer', () => ({
  getTransferReceipt: jest.fn(),
  lookupUserByPhone: jest.fn(),
  transferToPlayer: jest.fn(),
}))

jest.mock('@/utils/avatars', () => ({
  getAvatarSvg: jest.fn(() => null),
}))

const mockLookupUserByPhone = lookupUserByPhone as jest.MockedFunction<typeof lookupUserByPhone>
const mockTransferToPlayer = transferToPlayer as jest.MockedFunction<typeof transferToPlayer>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const mockGetAvatarSvg = getAvatarSvg as jest.MockedFunction<typeof getAvatarSvg>

describe('TransferModal', () => {
  beforeEach(() => {
    sessionStorage.clear()
    jest.clearAllMocks()
    mockGetAvatarSvg.mockReturnValue(null)
    mockLookupUserByPhone.mockResolvedValue({ user: { id: 'user-2', username: 'AsDelDestino', avatar_url: null, level: 8 } } as never)
    mockTransferToPlayer.mockImplementation(async (operationId, _recipient, amountCents) => ({
      success: true, operationId, display_reference: 'TRF-1', amountCents, senderBalanceAfter: 150000, recipientName: 'Ana',
    }))
  })

  it('exige múltiplos de mil y respeta el tope por envío incluso al pulsar Enter', async () => {
    render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={60000000} />)
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }))
    const input = screen.getByLabelText('Monto a enviar')
    const next = screen.getByRole('button', { name: 'Continuar' })
    fireEvent.change(input, { target: { value: '1500' } })
    expect(screen.getByText('Usa múltiplos de $1.000')).toBeVisible()
    expect(next).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '501000' } })
    expect(screen.getByText('Máximo por envío: $500.000')).toBeVisible()
    expect(next).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '500000' } })
    expect(next).toBeEnabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText(/Revisar y confirmar/)).toBeVisible()
  })

  it('no renderiza nada cuando isOpen es false', () => {
    const { container } = render(<TransferModal senderId="user-1" isOpen={false} onClose={jest.fn()} currentBalance={275000} />)
    expect(container.firstChild).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renderiza la hoja con título y primer paso', () => {
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Transferir saldo' })).toBeInTheDocument()
    expect(screen.getByText(/paso 1 de 4/i)).toBeInTheDocument()
  })

  it('permite buscar destinatario y avanzar a confirmación', async () => {
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))

    await waitFor(() => {
      expect(mockLookupUserByPhone).toHaveBeenCalledWith('3001234567')
      expect(screen.getByText('AsDelDestino')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /^confirmar$/i })).toBeInTheDocument()
    })
  })

  it('normaliza teléfono, permite buscar con Enter y renderiza avatar custom', async () => {
    mockLookupUserByPhone.mockResolvedValue({ user: { id: 'user-2', username: 'AsDelDestino', avatar_url: 'as-oros', level: 8 } } as never)
    mockGetAvatarSvg.mockReturnValue(<svg data-testid="recipient-avatar" />)
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    const input = screen.getByPlaceholderText('3001234567')
    fireEvent.change(input, { target: { value: '+57 300-123-456789' } })
    expect(input).toHaveValue('5730012345')

    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(mockLookupUserByPhone).toHaveBeenCalledWith('5730012345')
      expect(screen.getByTestId('recipient-avatar')).toBeInTheDocument()
    })
  })

  it('no busca con teléfono vacío y limpia error al editar el teléfono', async () => {
    mockLookupUserByPhone.mockResolvedValue({ error: 'Jugador no encontrado' } as never)
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    fireEvent.keyDown(screen.getByPlaceholderText('3001234567'), { key: 'Enter' })
    expect(mockLookupUserByPhone).not.toHaveBeenCalled()

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    expect(await screen.findByText(/jugador no encontrado/i)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234568' } })
    expect(screen.queryByText(/jugador no encontrado/i)).not.toBeInTheDocument()
  })

  it('muestra error en AuthAlert si lookupUserByPhone falla', async () => {
    mockLookupUserByPhone.mockResolvedValue({ error: 'Jugador no encontrado' } as never)
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))

    expect(await screen.findByText(/jugador no encontrado/i)).toBeInTheDocument()
  })

  it('valida monto mínimo y saldo disponible antes de continuar', async () => {
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^confirmar$/i }))

    const amountInput = screen.getByPlaceholderText('0')
    fireEvent.change(amountInput, { target: { value: '999' } })
    expect(screen.getByText(/monto mínimo: \$1.000/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /continuar/i })).toBeDisabled()

    fireEvent.change(amountInput, { target: { value: '3000' } })
    expect(screen.getByText(/excede tu saldo disponible/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /continuar/i })).toBeDisabled()
  })

  it('permite volver entre pasos y buscar otro destinatario', async () => {
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    expect(await screen.findByText('AsDelDestino')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /volver al paso anterior/i }))
    expect(screen.getByText(/buscar destinatario/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /buscar otro/i }))
    expect(screen.getByText(/buscar destinatario/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^confirmar$/i }))
    expect(screen.getByText(/ingresar monto/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /volver al paso anterior/i }))
    expect(screen.getByText(/confirmar destinatario/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    const amountInput = screen.getByPlaceholderText('0')
    fireEvent.change(amountInput, { target: { value: '1000' } })
    fireEvent.keyDown(amountInput, { key: 'Enter' })
    expect(screen.getByText(/revisar y confirmar/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /volver al paso anterior/i }))
    expect(screen.getByText(/ingresar monto/i)).toBeInTheDocument()
  })

  it('completa la transferencia exitosa y muestra resultado', async () => {
    const onClose = jest.fn()
    render(<TransferModal senderId="user-1" isOpen={true} onClose={onClose} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^confirmar$/i }))

    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: /continuar/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))

    await waitFor(() => {
      expect(mockTransferToPlayer).toHaveBeenCalledWith(expect.stringMatching(UUID), 'user-2', 100000, 'user-1')
      expect(screen.getByText('TRF-1')).toBeVisible()
      expect(screen.getByText(/transferencia exitosa/i)).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /^cerrar$/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('muestra error del transfer y permite cerrar reseteando el modal', async () => {
    const onClose = jest.fn()
    mockTransferToPlayer.mockResolvedValue({ error: 'Saldo insuficiente' } as never)
    render(<TransferModal senderId="user-1" isOpen={true} onClose={onClose} currentBalance={275000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^confirmar$/i }))
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: /continuar/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))

    expect(await screen.findByText(/saldo insuficiente/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /cerrar transferencia/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  async function reachReview() {
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: /buscar jugador/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^confirmar$/i }))
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: /continuar/i }))
  }

  it('impide cambiar el teléfono o repetir Enter mientras resuelve la búsqueda', async () => {
    mockLookupUserByPhone.mockRejectedValueOnce(new Error('red'))
    render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={200000} />)
    const input = screen.getByPlaceholderText('3001234567')
    fireEvent.change(input, { target: { value: '3001234567' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toBeDisabled()
    expect(mockLookupUserByPhone).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/error al buscar usuario/i)).toBeVisible()
    expect(input).toBeEnabled()
  })

  it.each([{ operationId: 'otra' }, { amountCents: 100001 }, { senderBalanceAfter: -1 },
    { senderBalanceAfter: 1.5 }, { success: false }])('no presenta un recibo incorrecto %j y conserva la orden al cerrar', async change => {
    mockTransferToPlayer.mockImplementationOnce(async (operationId, _recipient, amountCents) => ({
      success: true, operationId, amountCents, senderBalanceAfter: 150000, recipientName: 'Ana', ...change,
    }))
    const onClose = jest.fn()
    const view = (isOpen: boolean) => <TransferModal senderId="user-1" isOpen={isOpen} onClose={onClose} currentBalance={275000} />
    const { rerender } = render(view(true))
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    expect(screen.getByRole('button', { name: 'Volver al paso anterior' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(view(false))
    rerender(view(true))
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText(/transferencia exitosa/i)).toBeVisible()
    expect(mockTransferToPlayer.mock.calls[1]).toEqual(mockTransferToPlayer.mock.calls[0])
  })

  it('conserva la referencia cuando el servidor no responde en quince segundos', async () => {
    jest.useFakeTimers()
    try {
      mockTransferToPlayer.mockReturnValueOnce(new Promise(() => {}))
      render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={200000} />)
      await reachReview()
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
      await act(() => jest.advanceTimersByTimeAsync(15_000))
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
      expect(await screen.findByText(/transferencia exitosa/i)).toBeVisible()
      expect(mockTransferToPlayer.mock.calls[1]).toEqual(mockTransferToPlayer.mock.calls[0])
    } finally {
      jest.useRealTimers()
    }
  })

  it('evita la primera orden si el saldo cae durante la revisión', async () => {
    const { rerender } = render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={100000} />)
    await reachReview()
    rerender(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={99999} />)
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    expect(mockTransferToPlayer).not.toHaveBeenCalled()
    expect(screen.getByText('Saldo insuficiente')).toBeVisible()
  })

  it('reintenta con el mismo operationId tras un fallo transitorio', async () => {
    mockTransferToPlayer
      .mockResolvedValueOnce({ error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true } as never)
      .mockRejectedValueOnce(new Error('red caída'))
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)
    await reachReview()

    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^reintentar$/i }))
    await screen.findByRole('button', { name: /^reintentar$/i })

    expect(mockTransferToPlayer).toHaveBeenCalledTimes(2)
    const [first, second] = mockTransferToPlayer.mock.calls
    expect(first[0]).toMatch(UUID)
    expect(second[0]).toBe(first[0])
  })

  it.each(['Demasiados intentos', 'No autenticado'])('mantiene la orden pendiente si el reintento no llega a la base (%s)', async error => {
    mockTransferToPlayer.mockRejectedValueOnce(new Error('Sin respuesta')).mockResolvedValueOnce({ error })
    const view = (isOpen: boolean, currentBalance: number) =>
      <TransferModal senderId="user-1" isOpen={isOpen} onClose={jest.fn()} currentBalance={currentBalance} />
    const { rerender } = render(view(true, 100000))
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText(error)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    rerender(view(false, 0))
    rerender(view(true, 0))
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText(/transferencia exitosa/i)).toBeVisible()
    const [first, second, third] = mockTransferToPlayer.mock.calls
    expect([second, third]).toEqual([first, first])
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    rerender(view(false, 0))
    rerender(view(true, 0))
    expect(screen.getByLabelText('Celular del jugador')).toHaveValue('')
    expect(sessionStorage).toHaveLength(0)
  })

  it('tras recargar consulta el envío del titular sin guardar los datos del destinatario ni reenviar', async () => {
    mockTransferToPlayer.mockRejectedValueOnce(new Error('Sin respuesta'))
    const onClose = jest.fn()
    const view = (senderId = 'user-1') =>
      <TransferModal senderId={senderId} isOpen onClose={onClose} currentBalance={100000} />
    const first = render(view())
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    await screen.findByRole('button', { name: 'Reintentar' })
    const op = mockTransferToPlayer.mock.calls[0][0]
    first.unmount()
    expect(Object.values(sessionStorage)).toEqual([op])
    const other = render(view('user-3'))
    expect(screen.getByPlaceholderText('3001234567')).toBeVisible()
    other.unmount()
    render(view())
    const dialog = screen.getByRole('dialog', { name: 'Revisa tu envío anterior' })
    expect(dialog).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(screen.getByRole('button', { name: 'Consultar recibo' })).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(screen.getByRole('button', { name: 'Cerrar transferencia' })).toHaveFocus()
    expect(screen.queryByPlaceholderText('3001234567')).toBeNull()
    const receipt = jest.mocked(getTransferReceipt)
    receipt.mockResolvedValueOnce(null).mockResolvedValueOnce(100000)
    fireEvent.click(screen.getByRole('button', { name: 'Consultar recibo' }))
    expect(await screen.findByText(/Revisa los movimientos/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Consultar recibo' }))
    expect(await screen.findByText('Envío confirmado')).toBeVisible()
    expect(receipt.mock.calls).toEqual([['user-1', op], ['user-1', op]])
    expect(mockTransferToPlayer).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sessionStorage).toHaveLength(0)
  })

  it('conserva el reintento en memoria si el navegador bloquea el almacenamiento de la pestaña', async () => {
    const blocked = jest.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('Bloqueado') })
    try {
      mockTransferToPlayer.mockRejectedValueOnce(new Error('Sin respuesta'))
      render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={100000} />)
      await reachReview()
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }))
      expect(await screen.findByText('Transferencia exitosa')).toBeVisible()
    } finally {
      blocked.mockRestore()
    }
  })

  it('un navegador que bloquea el borrado de la referencia permite cerrar el recibo', async () => {
    const onClose = jest.fn()
    const blocked = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('Bloqueado') })
    try {
      render(<TransferModal senderId="user-1" isOpen onClose={onClose} currentBalance={100000} />)
      await reachReview()
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
      expect(await screen.findByText('Transferencia exitosa')).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(mockTransferToPlayer).toHaveBeenCalledTimes(1)
    } finally {
      blocked.mockRestore()
    }
  })

  it('permite modificar el importe si la base confirma el rechazo al reintentar', async () => {
    mockTransferToPlayer.mockRejectedValueOnce(new Error('Sin respuesta'))
      .mockResolvedValueOnce({ error: 'Saldo insuficiente', retryable: false })
    render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={100000} />)
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Saldo insuficiente')).toBeVisible()
    expect(sessionStorage).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
  })

  it('no muestra el recibo de otra orden y reintenta con la misma clave', async () => {
    mockTransferToPlayer.mockResolvedValueOnce({
      success: true, operationId: 'otra', display_reference: 'TRF-7',
      recipientName: 'AsDelDestino', amountCents: 100000, senderBalanceAfter: 175000,
    })
    render(<TransferModal senderId="user-1" isOpen onClose={jest.fn()} currentBalance={275000} />)
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    const retry = await screen.findByRole('button', { name: /^reintentar$/i })
    expect(screen.queryByText('TRF-7')).not.toBeInTheDocument()
    fireEvent.click(retry)
    expect(await screen.findByText('TRF-1')).toBeVisible()
    expect(mockTransferToPlayer.mock.calls[1]).toEqual(mockTransferToPlayer.mock.calls[0])
  })

  it('genera una operación nueva si se vuelve a cambiar el monto', async () => {
    mockTransferToPlayer.mockResolvedValue({ error: 'Saldo insuficiente' } as never)
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    await screen.findByText(/saldo insuficiente/i)
    expect(screen.getByRole('button', { name: /^confirmar$/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^cancelar$/i }))
    fireEvent.click(screen.getByRole('button', { name: /continuar/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirmar$/i }))
    await waitFor(() => expect(mockTransferToPlayer).toHaveBeenCalledTimes(2))
    expect(mockTransferToPlayer.mock.calls[1][0]).not.toBe(mockTransferToPlayer.mock.calls[0][0])
  })

  it('no envía dos veces con doble toque mientras espera', async () => {
    let resolve!: (value: never) => void
    mockTransferToPlayer.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)
    await reachReview()
    const confirm = screen.getByRole('button', { name: /^confirmar$/i })
    fireEvent.click(confirm)
    fireEvent.click(screen.getByRole('button', { name: /enviando/i }))
    expect(mockTransferToPlayer).toHaveBeenCalledTimes(1)
    resolve({ success: true, operationId: mockTransferToPlayer.mock.calls[0][0], amountCents: 100000, senderBalanceAfter: 175000 } as never)
    expect(await screen.findByText(/transferencia exitosa/i)).toBeInTheDocument()
  })

  it('vuelve al monto desde la flecha en la revisión', async () => {
    render(<TransferModal senderId="user-1" isOpen={true} onClose={jest.fn()} currentBalance={275000} />)
    await reachReview()
    fireEvent.click(screen.getByRole('button', { name: /volver al paso anterior/i }))
    expect(screen.getByText(/ingresar monto/i)).toBeInTheDocument()
  })
})
