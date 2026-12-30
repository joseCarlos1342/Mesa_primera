import { act, fireEvent, render, screen } from '@testing-library/react'
import type { Room } from '@colyseus/sdk'
import { GameTransferModal } from '../TransferModal'
import { getTransferReceipt } from '@/app/actions/transfer'

jest.mock('@/app/actions/transfer', () => ({ getTransferReceipt: jest.fn() }))

jest.mock('@/utils/avatars', () => ({
  getAvatarSvg: jest.fn((avatarId?: string | null) => (avatarId === 'avatar-ok' ? <svg data-testid="game-transfer-avatar" /> : null)),
}))

type MessageData = {
  success: boolean | 'true' // El transporte también puede entregar un acuse inválido.
  requestId?: string
  operationId?: string
  display_reference?: string
  retryable?: boolean
  userId?: string
  name?: string
  recipientName?: string
  amountCents?: number
  newBalance?: number | null
  avatar_url?: string | null
  error?: string
}

type Handler = (data: MessageData) => void
type MockRoom = Pick<Room, 'send' | 'onMessage'> & {
  emitMessage: (type: string, data: MessageData) => void
}

function currentLookup(room: MockRoom): string {
  return (room.send as jest.Mock).mock.calls.at(-1)[1].requestId
}

function makeRoom(): MockRoom {
  const handlers = new Map<string, Handler>()
  return {
    send: jest.fn(),
    onMessage: jest.fn((type: string, handler: Handler) => {
      handlers.set(type, handler)
      return jest.fn(() => handlers.delete(type))
    }),
    emitMessage(type: string, data: MessageData) {
      act(() => {
        handlers.get(type)?.(data)
      })
    },
  } as unknown as MockRoom
}

const asRoom = (room: MockRoom): Room => room as unknown as Room

// Recorre search → confirm-recipient → amount, dejando el modal en el paso del monto.
async function goToAmountStep(room: MockRoom) {
  fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
  fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
  room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }))
}

describe('GameTransferModal', () => {
  beforeEach(() => sessionStorage.clear())

  it('un corte al enviar desde la mesa permite revisar el recibo en una vista nueva sin otro envío', async () => {
    const room = makeRoom()
    const onClose = jest.fn()
    const modal = <GameTransferModal senderId="user-1" isOpen onClose={onClose} room={asRoom(room)} myChips={100000} />
    const first = render(modal)
    const op = await reachReviewAndSend(room)
    first.unmount()
    expect(Object.values(sessionStorage)).toEqual([op])
    const second = render(modal)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    expect(Object.values(sessionStorage)).toEqual([op])
    second.unmount()
    render(modal)
    jest.mocked(getTransferReceipt).mockRejectedValueOnce(new Error('Red'))
    fireEvent.click(screen.getByRole('button', { name: 'Consultar recibo' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ya revisé mis movimientos' }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(sessionStorage).toHaveLength(0)
    expect(room.send).toHaveBeenCalledTimes(2)
  })

  it('una respuesta tardía de una vista anterior conserva una referencia más reciente', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={100000} />)
    const op = await reachReviewAndSend(room)
    const recent = crypto.randomUUID()
    sessionStorage.setItem(sessionStorage.key(0)!, recent)
    room.emitMessage('transfer-result', { success: true, operationId: op, amountCents: 100000 })
    expect(Object.values(sessionStorage)).toEqual([recent])
  })

  it('exige múltiplos de mil y respeta el tope por envío incluso al pulsar Enter', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={60000000} />)
    await goToAmountStep(room)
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

  it('permite reintentar con la misma referencia si se corta la conexión al enviar', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    const send = jest.mocked(room.send)
    send.mockImplementationOnce(() => { throw new Error('desconectado') })
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    expect(screen.getByText(/No recibimos respuesta de la mesa/)).toBeVisible()
    send.mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw new Error('desconectado') })
    const op = await reachReviewAndSend(room)
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(send).toHaveBeenLastCalledWith('transfer', { operationId: op, recipientUserId: 'user-2', amountCents: 100000 })
    room.emitMessage('transfer-result', { success: true, operationId: op, amountCents: 100000 })
    expect(screen.getByText('Transferencia exitosa')).toBeVisible()
  })

  it('no renderiza cuando está cerrado', () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen={false} onClose={jest.fn()} room={asRoom(room)} myChips={100000} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('muestra el título y la descripción con el paso actual', () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={100000} />)

    expect(screen.getByRole('heading', { name: 'Transferir saldo' })).toBeInTheDocument()
    expect(screen.getByText(/Paso 1 de 4/)).toBeInTheDocument()
    expect(screen.getByLabelText('Celular del jugador')).toBeInTheDocument()
  })

  it('busca jugador por teléfono sanitizado y maneja lookup fallido', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={100000} />)

    const phoneInput = screen.getByPlaceholderText('3001234567')
    fireEvent.change(phoneInput, { target: { value: '300-123-4567abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))

    expect(phoneInput).toHaveValue('3001234567')
    expect(room.send).toHaveBeenCalledWith('lookup-player', { phone: '3001234567', requestId: expect.any(String) })

    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: false, error: 'No existe' })
    expect(await screen.findByText('No existe')).toBeInTheDocument()
  })

  it('recorre lookup, confirmación, monto y envía la transferencia', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.keyDown(screen.getByPlaceholderText('3001234567'), { key: 'Enter' })

    expect(room.send).toHaveBeenCalledWith('lookup-player', { phone: '3001234567', requestId: expect.any(String) })

    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })

    expect(await screen.findByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('300••••567')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    expect(screen.getByLabelText('Monto a enviar')).toBeInTheDocument()

    const amountInput = screen.getByLabelText('Monto a enviar')
    fireEvent.change(amountInput, { target: { value: '500' } })
    expect(screen.getByText('Monto mínimo: $1.000')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()

    fireEvent.change(amountInput, { target: { value: '5000' } })
    expect(screen.getByText('Excede tus fichas disponibles')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()

    fireEvent.change(amountInput, { target: { value: '1000' } })
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))

    expect(screen.getByText(/Revisar y confirmar/)).toBeInTheDocument()
    expect(screen.getByText(/no se puede deshacer/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    expect(room.send).toHaveBeenCalledWith('transfer', {
      operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      recipientUserId: 'user-2',
      amountCents: 100000,
    })
  })

  it('solo acepta dígitos en el monto', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    await goToAmountStep(room)

    const amountInput = screen.getByLabelText('Monto a enviar')
    fireEvent.change(amountInput, { target: { value: '1a2b3c' } })
    expect(amountInput).toHaveValue('123')
  })

  it('avanza a la confirmación al presionar Enter con un monto válido', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    await goToAmountStep(room)

    const amountInput = screen.getByLabelText('Monto a enviar')
    fireEvent.change(amountInput, { target: { value: '1000' } })
    fireEvent.keyDown(amountInput, { key: 'Enter' })

    expect(screen.getByText(/Revisar y confirmar/)).toBeInTheDocument()
    expect(room.send).not.toHaveBeenCalledWith('transfer', expect.anything())
  })

  it.each([
    ['vacío', ''],
    ['inferior al mínimo', '500'],
    ['superior al balance', '3000'],
  ])('no avanza con Enter cuando el monto es %s', async (_scenario, amount) => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    await goToAmountStep(room)

    const amountInput = screen.getByLabelText('Monto a enviar')
    if (amount) fireEvent.change(amountInput, { target: { value: amount } })
    fireEvent.keyDown(amountInput, { key: 'Enter' })

    expect(screen.getByText(/Ingresar monto/)).toBeInTheDocument()
    expect(screen.queryByText(/Revisar y confirmar/)).not.toBeInTheDocument()
    expect(room.send).not.toHaveBeenCalledWith('transfer', expect.anything())
  })

  it('muestra resultado exitoso, fichas restantes y cierra reseteando estado', async () => {
    const room = makeRoom()
    const onClose = jest.fn()
    render(<GameTransferModal senderId="user-1" isOpen onClose={onClose} room={asRoom(room)} myChips={250000} />)

    const operationId = await reachReviewAndSend(room)

    room.emitMessage('transfer-result', {
      success: true,
      operationId,
      display_reference: 'TRF-9',
      recipientName: 'Ana',
      amountCents: 100000,
      newBalance: 150000,
    })

    expect(await screen.findByText('Transferencia exitosa')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar TRF-9' })).toBeVisible()
    expect(screen.getByText(/enviados a/i)).toBeInTheDocument()
    expect(screen.getByText(/Fichas restantes/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la mesa' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('muestra error de transferencia en AuthAlert y permite cancelar hacia el monto', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    await goToAmountStep(room)
    fireEvent.change(screen.getByLabelText('Monto a enviar'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    room.emitMessage('transfer-result', { operationId: (room.send as jest.Mock).mock.calls.at(-1)[1].operationId, success: false, error: 'Saldo insuficiente' })

    expect(await screen.findByText('Saldo insuficiente')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByText(/Ingresar monto/)).toBeInTheDocument()
  })

  it('navega hacia atrás con el botón "Volver al paso anterior"', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })

    expect(await screen.findByText(/Confirmar destinatario/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver al paso anterior' }))
    expect(screen.getByText(/Paso 1 de 4/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }))
    expect(screen.getByText(/Ingresar monto/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver al paso anterior' }))
    expect(screen.getByText(/Confirmar destinatario/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    fireEvent.change(screen.getByLabelText('Monto a enviar'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(screen.getByText(/Revisar y confirmar/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Volver al paso anterior' }))
    expect(screen.getByText(/Ingresar monto/)).toBeInTheDocument()
  })

  it('permite buscar otro jugador y limpia el destinatario previo', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })

    expect(await screen.findByText('Ana')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Buscar otro' }))

    expect(screen.getByText(/Paso 1 de 4/)).toBeInTheDocument()
    expect(screen.queryByText('Ana')).not.toBeInTheDocument()
  })

  it('muestra avatar custom cuando lookup lo devuelve', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana', avatar_url: 'avatar-ok' })

    expect(await screen.findByTestId('game-transfer-avatar')).toBeInTheDocument()
  })

  it('muestra errores por defecto cuando el servidor no envía detalle', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: false })

    expect(await screen.findByText('Usuario no encontrado')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'user-2', name: 'Ana' })
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }))
    fireEvent.change(screen.getByLabelText('Monto a enviar'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    room.emitMessage('transfer-result', { operationId: (room.send as jest.Mock).mock.calls.at(-1)[1].operationId, success: false })

    // Un fallo de transferencia no abre la pantalla de resultado: mantiene el
    // paso de confirmación y muestra el mensaje por defecto en AuthAlert.
    expect(await screen.findByText('Error en la transferencia')).toBeInTheDocument()
    expect(screen.queryByText('No se pudo transferir')).not.toBeInTheDocument()
  })

  it('cierra la transferencia desde el botón de cerrar', () => {
    const room = makeRoom()
    const onClose = jest.fn()
    render(<GameTransferModal senderId="user-1" isOpen onClose={onClose} room={asRoom(room)} myChips={250000} />)

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('desregistra listeners al desmontar mientras está abierto', () => {
    const room = makeRoom()
    const { unmount } = render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)

    expect(room.onMessage).toHaveBeenCalledWith('transfer-result', expect.any(Function))
    expect(room.onMessage).toHaveBeenCalledWith('lookup-result', expect.any(Function))

    unmount()

    const listeners = (room.onMessage as jest.Mock).mock.results
    expect(listeners).toHaveLength(2)
    for (const { value: unsubscribe } of listeners) expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('no busca ni transfiere si falta room', () => {
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={null} myChips={250000} />)

    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '3001234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))

    expect(screen.getByText(/Paso 1 de 4/)).toBeInTheDocument()
  })

  async function reachReviewAndSend(room: MockRoom) {
    await goToAmountStep(room)
    fireEvent.change(screen.getByLabelText('Monto a enviar'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    const call = (room.send as jest.Mock).mock.calls.find(([type]) => type === 'transfer')
    return call[1].operationId as string
  }

  it.each([
    { operationId: undefined }, { amountCents: 200000 }, { error: 'Inconsistente' },
    { newBalance: -1 }, { newBalance: null }, { success: 'true' as const },
  ])('ignora un acuse de éxito incompleto o ajeno (%j) y espera el correcto', async invalid => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    const op = await reachReviewAndSend(room)
    const ack = { success: true, amountCents: 100000, recipientName: 'Ana' }
    room.emitMessage('transfer-result', { ...ack, operationId: op, ...invalid })
    expect(screen.queryByText('Transferencia exitosa')).not.toBeInTheDocument()
    room.emitMessage('transfer-result', { ...ack, operationId: op })
    expect(await screen.findByText('Transferencia exitosa')).toBeVisible()
  })

  it('conserva la orden si empieza una mano antes de recuperar el recibo de la mesa', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    const operationId = await reachReviewAndSend(room)
    room.emitMessage('transfer-result', { success: false, operationId, retryable: true, error: 'Sin respuesta' })
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    room.emitMessage('transfer-result', { success: false, operationId, error: 'Podrás transferir cuando termine la mano' })
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(room.send).toHaveBeenLastCalledWith('transfer', { operationId, recipientUserId: 'user-2', amountCents: 100000 })
    room.emitMessage('transfer-result', { success: true, operationId, amountCents: 100000 })
    expect(await screen.findByText('Transferencia exitosa')).toBeVisible()
  })

  it('detiene la confirmación si ya no hay fichas suficientes en la mesa', async () => {
    const room = makeRoom()
    const view = (myChips: number) => <GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={myChips} />
    const { rerender } = render(view(250000))
    await goToAmountStep(room)
    fireEvent.change(screen.getByLabelText('Monto a enviar'), { target: { value: '1000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    rerender(view(99999))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    expect(room.send).not.toHaveBeenCalledWith('transfer', expect.anything())
    expect(screen.getByText('Saldo insuficiente')).toBeVisible()
  })

  it('puede presentar una respuesta del motor con un número corto', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    fireEvent.change(screen.getByPlaceholderText('3001234567'), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: 'Buscar jugador' }))
    room.emitMessage('lookup-result', { requestId: currentLookup(room), success: true, userId: 'id', name: 'Ana' })
    expect(await screen.findByText('12345')).toBeVisible()
  })

  it('conserva la orden durante un cambio de conexión y al reabrir tras el plazo', async () => {
    jest.useFakeTimers()
    try {
      const room = makeRoom()
      const next = makeRoom()
      const onClose = jest.fn()
      const view = (current: MockRoom, isOpen = true) =>
        <GameTransferModal senderId="user-1" isOpen={isOpen} onClose={onClose} room={asRoom(current)} myChips={250000} />
      const { rerender } = render(view(room))
      const op = await reachReviewAndSend(room)
      room.emitMessage('lookup-result', { success: true, userId: 'otra', name: 'Otro' })
      expect(screen.queryByText('Otro')).toBeNull()
      expect(screen.getByRole('button', { name: 'Volver al paso anterior' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
      expect(onClose).not.toHaveBeenCalled()
      rerender(view(next))
      act(() => { jest.advanceTimersByTime(15_000) })
      expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar transferencia' }))
      expect(onClose).toHaveBeenCalledTimes(1)
      rerender(view(next, false))
      rerender(view(next))
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
      expect(next.send).toHaveBeenCalledWith('transfer', { operationId: op, recipientUserId: 'user-2', amountCents: 100000 })
      next.emitMessage('transfer-result', { success: true, operationId: op, amountCents: 100000 })
      fireEvent.click(screen.getByRole('button', { name: 'Volver a la mesa' }))
      expect(screen.getByPlaceholderText('3001234567')).toHaveValue('')
    } finally {
      jest.useRealTimers()
    }
  })

  it('no mezcla el número nuevo con una respuesta tardía de la búsqueda anterior', () => {
    jest.useFakeTimers()
    try {
      const room = makeRoom()
      render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
      const input = screen.getByPlaceholderText('3001234567')
      const search = (value: string) => {
        fireEvent.change(input, { target: { value } })
        fireEvent.keyDown(input, { key: 'Enter' })
        return currentLookup(room)
      }
      const old = search('3001234567')
      room.emitMessage('transfer-result', { success: false, error: 'Otra orden' })
      expect(input).toBeDisabled()
      act(() => { jest.advanceTimersByTime(15_000) })
      const current = search('3007654321')
      expect(current).not.toBe(old)
      room.emitMessage('lookup-result', { requestId: old, success: true, userId: 'viejo', name: 'Ana' })
      expect(input).toBeDisabled()
      expect(screen.queryByText('Ana')).toBeNull()
      room.emitMessage('lookup-result', { requestId: current, success: true, userId: 'nuevo', name: 'Beto' })
      expect(screen.getByText('Beto')).toBeVisible()
      expect(screen.getByText('300••••321')).toBeVisible()
      room.emitMessage('lookup-result', { requestId: old, success: false, error: 'Error tardío' })
      expect(screen.queryByText('Error tardío')).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })

  it('impide otra búsqueda simultánea y libera el teléfono cuando vence el plazo', () => {
    jest.useFakeTimers()
    try {
      const room = makeRoom()
      render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
      const input = screen.getByPlaceholderText('3001234567')
      fireEvent.change(input, { target: { value: '3001234567' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(room.send).toHaveBeenCalledTimes(1)
      expect(input).toBeDisabled()
      act(() => { jest.advanceTimersByTime(15_000) })
      expect(input).toBeEnabled()
      expect(screen.getByText('No recibimos respuesta de la mesa.')).toBeVisible()
    } finally {
      jest.useRealTimers()
    }
  })

  it('reintenta con el mismo operationId e ignora respuestas de otra operación', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    const op = await reachReviewAndSend(room)

    room.emitMessage('transfer-result', { success: true, operationId: 'otra', amountCents: 1 })
    room.emitMessage('transfer-result', { success: true, display_reference: 'TRF-3', amountCents: 100000 })
    room.emitMessage('transfer-result', { success: true, operationId: op, display_reference: 'TRF-3', amountCents: 200000 })
    expect(screen.queryByText('Transferencia exitosa')).not.toBeInTheDocument()
    expect(screen.queryByText('TRF-3')).not.toBeInTheDocument()

    room.emitMessage('transfer-result', { success: false, operationId: op, error: 'Error interno', retryable: true })
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    const sends = (room.send as jest.Mock).mock.calls.filter(([type]) => type === 'transfer')
    expect(sends).toHaveLength(2)
    expect(sends[1][1].operationId).toBe(op)

    room.emitMessage('transfer-result', { success: true, operationId: op, recipientName: 'Ana', amountCents: 100000, newBalance: 150000 })
    expect(screen.getByText('Transferencia exitosa')).toBeInTheDocument()
  })

  it('ofrece reintentar si la mesa no responde a tiempo', async () => {
    jest.useFakeTimers()
    try {
      const room = makeRoom()
      render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
      await reachReviewAndSend(room)
      act(() => { jest.advanceTimersByTime(15_000) })
      expect(screen.getByText(/No recibimos respuesta de la mesa/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('un error de negocio no ofrece reintentar y cancelar crea una operación nueva', async () => {
    const room = makeRoom()
    render(<GameTransferModal senderId="user-1" isOpen onClose={jest.fn()} room={asRoom(room)} myChips={250000} />)
    const op = await reachReviewAndSend(room)
    room.emitMessage('transfer-result', { success: false, operationId: op, error: 'Podrás transferir cuando termine la mano' })
    expect(screen.getByText('Podrás transferir cuando termine la mano')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    const sends = (room.send as jest.Mock).mock.calls.filter(([type]) => type === 'transfer')
    expect(sends[1][1].operationId).not.toBe(op)
  })
})
