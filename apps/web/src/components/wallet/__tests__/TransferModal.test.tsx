import { act, fireEvent, render, screen } from '@testing-library/react'
import { WalletContent } from '../WalletContent'

const mockLookup = jest.fn()
const mockSend = jest.fn()
jest.mock('@/app/actions/transfer', () => ({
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
