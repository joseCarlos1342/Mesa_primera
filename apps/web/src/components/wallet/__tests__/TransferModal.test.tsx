import { act, fireEvent, render, screen } from '@testing-library/react'
import { remainingHandLimit } from '@/config/table-presets'
import { TransferModal } from '../TransferModal'
import { WalletContent } from '../WalletContent'

const mockStatus = jest.fn()
const mockLookup = jest.fn()
const mockSend = jest.fn()
jest.mock('@/app/actions/transfer', () => ({
  getBetaTransferStatus: () => mockStatus(),
  lookupBetaRecipient: (...args: unknown[]) => mockLookup(...args),
  sendBetaTransfer: (...args: unknown[]) => mockSend(...args),
}))

const wallet = { balance_cents: 10_000_000 }
const movement = {
  id: 'id', type: 'demo_transfer', amount_cents: 100_000, direction: 'credit',
  created_at: '2026-12-14T00:00:00Z', status: 'completed',
}
const button = (name: string) => screen.getByRole('button', { name })
const input = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

function open(amount = '50000', alias = 'Beto') {
  render(<WalletContent wallet={wallet} transactions={[movement]} />)
  fireEvent.click(button('Enviar fichas'))
  input('Alias exacto del jugador', alias)
  input('Cantidad de fichas', amount)
  fireEvent.click(button('Revisar envío'))
}

beforeEach(() => {
  jest.resetAllMocks()
  mockLookup.mockResolvedValue({ user: { username: 'Beto', id: 'recipient' } })
  mockSend.mockImplementation(async (operationId: string, _: string, amountCents: number) => ({
    success: true, operationId, amountCents, senderBalanceAfter: wallet.balance_cents - amountCents,
  }))
})

it('oculta la opción de envío si no hay otro asiento disponible', () => {
  render(<TransferModal balance={wallet.balance_cents} className="" table={{ room: {} as never, recipients: [], minEntry: 0 }} />)
  expect(screen.queryByRole('button', { name: 'Enviar fichas' })).toBeNull()
  expect(mockStatus).not.toHaveBeenCalled()
})

it('recibir no consume el envío y confirmar dos veces genera una sola operación', async () => {
  open('50000', ' Beto ')
  const confirm = await screen.findByRole('button', { name: 'Confirmar envío' })
  expect(mockLookup).toHaveBeenCalledWith('Beto')
  expect(screen.getByRole('dialog')).toHaveTextContent(/50.000 fichas a Beto/)
  expect(mockSend).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  expect(await screen.findByText('Envío confirmado')).toBeInTheDocument()
  expect(mockSend).toHaveBeenCalledTimes(1)
  expect(mockSend).toHaveBeenCalledWith(expect.any(String), 'recipient', 5_000_000)
  expect(screen.getByRole('dialog')).toHaveTextContent(/Saldo al confirmar.*50.000 fichas/)
  fireEvent.click(button('Listo'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Enviar fichas' })).not.toBeInTheDocument()
})

it('lee el cupo utilizado en mesa desde los movimientos propios de la billetera', () => {
  render(<WalletContent wallet={wallet} transactions={[{ ...movement, direction: 'debit' }]} />)
  expect(screen.getByText(/ya utilizaste tu único envío/i)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Enviar fichas' })).not.toBeInTheDocument()
})

it('retira la confirmación abierta si la otra pestaña ya utilizó el cupo en mesa', async () => {
  const props = { balance: wallet.balance_cents, className: '' }
  const view = render(<TransferModal {...props} />)
  fireEvent.click(button('Enviar fichas'))
  input('Alias exacto del jugador', 'Beto')
  input('Cantidad de fichas', '12000')
  fireEvent.click(button('Revisar envío'))
  await screen.findByRole('button', { name: 'Confirmar envío' })
  view.rerender(<TransferModal {...props} used />)
  expect(screen.getByRole('alert')).toHaveTextContent(/historial/i)
  expect(screen.queryByText(/Enviarás/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Confirmar envío' })).toBeNull()
  fireEvent.click(button('Listo'))
  expect(mockSend).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('respeta el recibo propio si el saldo se sincroniza antes de volver la respuesta', async () => {
  const receipt = Promise.withResolvers<unknown>()
  mockSend.mockReturnValueOnce(receipt.promise)
  const props = { balance: wallet.balance_cents, className: '' }
  const view = render(<TransferModal {...props} />)
  fireEvent.click(button('Enviar fichas'))
  input('Alias exacto del jugador', 'Beto')
  input('Cantidad de fichas', '12000')
  fireEvent.click(button('Revisar envío'))
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
  view.rerender(<TransferModal {...props} used />)
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { receipt.resolve({
    success: true, operationId: mockSend.mock.calls[0][0], amountCents: 1_200_000, senderBalanceAfter: 8_800_000,
  }) })
  expect(screen.getByText('Envío confirmado')).toBeVisible()
  expect(screen.getByText(/Saldo al confirmar/)).toHaveTextContent('88.000 fichas')
  expect(mockSend).toHaveBeenCalledTimes(1)
})

it('retira el aviso de cantidad al corregir el valor sin volver a enviar', () => {
  open('51000')
  expect(screen.getByRole('alert')).toHaveTextContent(/50.000/)
  input('Cantidad de fichas', '50000')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(mockLookup).not.toHaveBeenCalled()
})

it.each(['0', '500', '1500', '51000', '1e3', '-1000', '1.000'])('rechaza %s antes de buscar', (amount) => {
  open(amount)
  expect(screen.getByRole('alert')).toHaveTextContent(/1.000/)
  expect(screen.getByRole('alert')).toHaveFocus()
  expect(mockLookup).not.toHaveBeenCalled()
})

it('rechaza un alias inválido y permite corregirlo', async () => {
  open('1000', '*')
  expect(screen.getByRole('alert')).toHaveTextContent(/alias/i)
  expect(mockLookup).not.toHaveBeenCalled()
  input('Alias exacto del jugador', 'Beto')
  expect(screen.queryByRole('alert')).toBeNull()
  mockLookup.mockResolvedValueOnce({ error: 'Jugador no disponible' })
  fireEvent.click(button('Revisar envío'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Jugador no disponible')
  expect(mockSend).not.toHaveBeenCalled()
  fireEvent.click(button('Cerrar'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('al editar cambia el destinatario antes de generar la operación', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }))
  input('Alias exacto del jugador', 'Carlos')
  mockLookup.mockResolvedValueOnce({ user: { username: 'Carlos', id: 'other' } })
  fireEvent.click(button('Revisar envío'))
  mockSend.mockResolvedValueOnce({ success: false, error: 'Envío ya utilizado', retryable: false })
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Envío ya utilizado')
  expect(mockSend).toHaveBeenCalledWith(expect.any(String), 'other', 5_000_000)
  expect(screen.queryByRole('button', { name: 'Reintentar envío' })).not.toBeInTheDocument()
})

it('ante un recibo ajeno y un fallo de red conserva el mismo identificador', async () => {
  open('1000')
  mockSend.mockResolvedValueOnce({ success: true, operationId: 'ajena', amountCents: 100_000, senderBalanceAfter: 9_900_000 })
    .mockRejectedValueOnce(new Error('internal'))
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/historial/i)
  fireEvent.click(button('Reintentar envío'))
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar envío' }))
  expect(await screen.findByText('Envío confirmado')).toBeInTheDocument()
  expect(mockSend).toHaveBeenCalledTimes(3)
  for (const call of mockSend.mock.calls) expect(call).toEqual(mockSend.mock.calls[0])
})

it('no muestra detalles internos cuando falla la búsqueda', async () => {
  mockLookup.mockRejectedValueOnce(new Error('internal'))
  open()
  expect(await screen.findByRole('alert')).not.toHaveTextContent('internal')
})

it('libera la pantalla tras una respuesta perdida y permite repetir la solicitud', async () => {
  jest.useFakeTimers()
  try {
    mockSend.mockReturnValueOnce(new Promise(() => {}))
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
    fireEvent.click(button('Cerrar'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(() => jest.advanceTimersByTimeAsync(15_000))
    fireEvent.click(button('Reintentar envío'))
    expect(await screen.findByText('Envío confirmado')).toBeInTheDocument()
    expect(mockSend.mock.calls[1]).toEqual(mockSend.mock.calls[0])
  } finally {
    jest.useRealTimers()
  }
})

it('mantiene la misma operación cuando el servidor pide reintentar', async () => {
  open('1000')
  mockSend.mockResolvedValueOnce({ success: false, retryable: true, error: 'Vuelve a intentar' })
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Vuelve a intentar')
  fireEvent.click(button('Reintentar envío'))
  expect(await screen.findByText('Envío confirmado')).toBeInTheDocument()
  expect(mockSend.mock.calls[0]).toEqual(mockSend.mock.calls[1])
})

it.each([
  [0, 10_000_000], [9_999_999, 1], [10_000_000, 0], [10_000_001, 0], [-1, 0], [0.5, 0], [NaN, 0],
])('aplica el límite acumulado y cierra el cupo si el aporte es inválido (%s)', (bet, expected) => {
  expect(remainingHandLimit(bet)).toBe(expected)
})

it('no abre una orden sin un generador de identificadores seguro', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined })
  try {
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Tu navegador no permite confirmar')
    expect(mockSend).not.toHaveBeenCalled()
  } finally {
    if (descriptor) Object.defineProperty(crypto, 'randomUUID', descriptor)
    else Reflect.deleteProperty(crypto, 'randomUUID')
  }
})

it('evita dos envíos simultáneos antes de que React deshabilite el botón', async () => {
  open()
  const confirm = await screen.findByRole('button', { name: 'Confirmar envío' })
  mockSend.mockImplementationOnce(async () => {
    fireEvent.click(confirm)
    return { success: false }
  })
  fireEvent.click(confirm)
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo realizar el envío.')
  expect(mockSend).toHaveBeenCalledTimes(1)
})

it.each(['consulta', 'destinatario', 'envío'])('descarta una respuesta tardía de %s tras el plazo', async stage => {
  jest.useFakeTimers()
  const late = Promise.withResolvers<unknown>()
  try {
    if (stage === 'consulta') {
      mockStatus.mockReturnValueOnce(late.promise)
      render(<TransferModal balance={wallet.balance_cents} className=""
        table={{ room: {} as never, recipients: [{ id: 'p2', username: 'Beto' }], minEntry: 0 }} />)
      fireEvent.click(button('Enviar fichas'))
    } else {
      if (stage === 'destinatario') mockLookup.mockReturnValueOnce(late.promise)
      open()
      if (stage === 'envío') {
        mockSend.mockReturnValueOnce(late.promise)
        fireEvent.click(await screen.findByRole('button', { name: 'Confirmar envío' }))
      }
    }
    await act(() => jest.advanceTimersByTimeAsync(12_001))
    const notice = screen.getByRole('alert').textContent
    await act(async () => {
      late.resolve(stage === 'consulta' ? { used: true } : stage === 'destinatario'
        ? { user: { id: 'tardío', username: 'Tarde' } }
        : { success: true, operationId: mockSend.mock.calls[0][0], amountCents: 5_000_000, senderBalanceAfter: 5_000_000 })
    })
    expect(screen.getByRole('alert').textContent).toBe(notice)
    expect(screen.queryByText('Envío confirmado')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Confirmar envío' })).toBeNull()
    expect(mockSend).toHaveBeenCalledTimes(stage === 'envío' ? 1 : 0)
  } finally {
    jest.useRealTimers()
  }
})
