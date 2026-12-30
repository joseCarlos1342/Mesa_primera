import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { RequestCard } from '../RequestCard'
import { UserBalanceControl } from '../UserBalanceControl'
import { UserBanControl } from '../UserBanControl'
import { UserMessageControl } from '../UserMessageControl'
import { sendPlayerNotice } from '@/app/actions/admin-broadcast'
jest.mock('@/app/actions/admin-broadcast', () => ({ sendPlayerNotice: jest.fn() }))
import { adjustUserBalance } from '@/app/actions/admin-users'
import { createSanction, getActiveSanctions, revokeSanction, type SanctionRecord } from '@/app/actions/admin-sanctions'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@/app/actions/admin-users', () => ({
  adjustUserBalance: jest.fn(),
}))

jest.mock('@/app/actions/admin-sanctions', () => ({
  createSanction: jest.fn(),
  getActiveSanctions: jest.fn(),
  revokeSanction: jest.fn(),
}))

const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>
const mockAdjustUserBalance = adjustUserBalance as jest.MockedFunction<typeof adjustUserBalance>
const mockCreateSanction = createSanction as jest.MockedFunction<typeof createSanction>
const mockGetActiveSanctions = getActiveSanctions as jest.MockedFunction<typeof getActiveSanctions>
const mockRevokeSanction = revokeSanction as jest.MockedFunction<typeof revokeSanction>

const sanction: SanctionRecord = {
  id: 'sanction-1',
  user_id: 'user-1',
  sanction_type: 'game_suspension',
  reason: 'Abuso de chat',
  applied_by: 'admin-1',
  source_room_id: null,
  starts_at: '2026-05-25T00:00:00.000Z',
  expires_at: '2026-06-01T00:00:00.000Z',
  revoked_at: null,
  revoked_by: null,
  metadata: {},
  created_at: '2026-05-25T00:00:00.000Z',
}

describe('admin user moderation controls', () => {
  it('conserva el mensaje si falla y confirma solo la bandeja del jugador elegido', async () => {
    ;(sendPlayerNotice as jest.Mock).mockRejectedValueOnce(new Error('privado')).mockResolvedValueOnce({ success: true })
    render(<UserMessageControl userId="user-1" userName="Ana" />)
    fireEvent.click(screen.getByRole('button', { name: 'Mensaje para Ana' }))
    const field = screen.getByRole('textbox', { name: 'Mensaje' })
    fireEvent.change(field, { target: { value: 'Hola' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByRole('alert')).not.toHaveTextContent('privado')
    expect(field).toHaveValue('Hola')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Guardado en la bandeja de Ana')
    expect(sendPlayerNotice).toHaveBeenCalledWith('user-1', 'Hola')
  })
  const refresh = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useRealTimers()
    window.confirm = jest.fn(() => true)
    mockUseRouter.mockReturnValue({ refresh } as unknown as ReturnType<typeof useRouter>)
    mockAdjustUserBalance.mockResolvedValue({ success: true, balance_after: 200000 })
    mockCreateSanction.mockResolvedValue({ success: true, sanction })
    mockGetActiveSanctions.mockResolvedValue([sanction])
    mockRevokeSanction.mockResolvedValue({ success: true, sanction })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    document.body.style.overflow = ''
  })

  it('distingue el retiro sin fondos del que agota exactamente el saldo', () => {
    const request = (amountCents: number) => (
      <RequestCard userName="Ana" createdAt="2026-01-02T00:00:00Z" requestId="retiro" status="pending" balanceCents={250000}
        amountCents={amountCents} amountLabel="Retiro" direction="debit" actions={<button>Revisar</button>} />
    )
    const view = render(request(250001))
    expect(screen.getByText('Saldo insuficiente')).toBeVisible()
    expect(screen.getByText('Quedaría').nextElementSibling).toHaveClass('text-adm-danger')
    view.rerender(request(250000))
    expect(screen.queryByText('Saldo insuficiente')).toBeNull()
    expect(screen.getByText('Quedaría').nextElementSibling).toHaveClass('text-adm-fg')
  })

  it('conserva la referencia tras perder la respuesta y pasar a la vista móvil', async () => {
    const props = { userId: 'u-vista', userName: 'Ana', currentBalance: 50000 }
    mockAdjustUserBalance.mockRejectedValueOnce(new Error('Red interrumpida'))
    const first = render(<UserBalanceControl {...props} />)
    const send = async () => {
      fireEvent.click(screen.getByTitle('Ajustar Saldo'))
      fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '30' } })
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ajuste de prueba' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sumar' })) })
    }
    await send()
    expect(await screen.findByText('Red interrumpida')).toBeVisible()
    first.unmount()
    render(<UserBalanceControl {...props} layout="mobile-split" />)
    await send()
    expect(await screen.findByText(/aplicado correctamente/)).toBeVisible()
    expect(mockAdjustUserBalance.mock.calls[1]).toEqual(mockAdjustUserBalance.mock.calls[0])
  })

  it('muestra un centavo en el saldo, la vista previa y el recibo sin perderlo al redondear', async () => {
    render(<UserBalanceControl userId="u-centavo" userName="Ana" currentBalance={1} />)
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '0.01' } })
    expect(screen.getByText(/saldo actual/)).toHaveTextContent('0,01')
    expect(screen.getByText(/^=/)).toHaveTextContent('0,01 COP')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Corregir centavo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sumar' }))
    expect(await screen.findByText(/Ajuste de .*0,01 aplicado correctamente/)).toBeVisible()
    expect(mockAdjustUserBalance).toHaveBeenCalledWith('u-centavo', 1, 'Corregir centavo', expect.any(String))
  })

  it.each(['1000.009', '21474836.48'])('rechaza un ajuste que no cabe exactamente en centavos de la RPC (%s)', async amount => {
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: amount } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ajuste' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sumar' }))
    expect(mockAdjustUserBalance).not.toHaveBeenCalled()
    expect(screen.getByText(/monto válido/)).toBeVisible()
  })

  it('impide otra orden y el cierre mientras confirma un débito sin perder la referencia', async () => {
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Corrección' } })
    const debit = screen.getByRole('button', { name: 'Restar' })
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof adjustUserBalance>>>()
    mockAdjustUserBalance.mockImplementationOnce(() => {
      fireEvent.click(debit)
      return pending.promise
    })
    fireEvent.click(debit)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(debit).toBeDisabled()
    expect(mockAdjustUserBalance).toHaveBeenCalledTimes(1)
    await act(async () => pending.reject('red'))
    expect(screen.getByText('Error desconocido')).toBeVisible()
    fireEvent.click(debit)
    expect(await screen.findByText(/Ajuste de -.*1.000 aplicado correctamente/)).toBeVisible()
    expect(mockAdjustUserBalance.mock.calls[1]).toEqual(mockAdjustUserBalance.mock.calls[0])
    expect(debit).toBeDisabled()
  })

  it('no aplica a otra persona un ajuste preparado antes de cambiar la ficha', async () => {
    const view = render(<UserBalanceControl userId="a" userName="Ana" currentBalance={150000} />)
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Solo Ana' } })
    view.rerender(<UserBalanceControl userId="b" userName="Beto" currentBalance={50000} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.getByPlaceholderText('0')).toHaveValue(null)
  })

  it('abre ajuste de saldo, valida monto/motivo y acredita con ledger action', async () => {
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} layout="mobile-split" />)

    fireEvent.click(screen.getByRole('button', { name: /saldo/i }))

    expect(await screen.findByText('Ajustar Saldo')).toBeInTheDocument()
    expect(screen.getByText('Ana')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.click(screen.getByRole('button', { name: /sumar/i }))
    expect(screen.getByText('Ingresa un monto válido mayor a $0')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '2500' } })
    fireEvent.click(screen.getByRole('button', { name: /sumar/i }))
    expect(screen.getByText('El motivo del ajuste es obligatorio')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42'), {
      target: { value: 'Correccion soporte' },
    })
    fireEvent.click(screen.getByRole('button', { name: /sumar/i }))

    await waitFor(() => expect(mockAdjustUserBalance).toHaveBeenCalledWith('user-1', 250000, 'Correccion soporte', expect.any(String)))
    expect(await screen.findByText(/Ajuste de \+.*2.500 aplicado correctamente/)).toBeInTheDocument()
  })

  it('reutiliza el identificador sin confirmar aunque se intente otro ajuste entre medias', async () => {
    mockAdjustUserBalance.mockRejectedValueOnce(new Error('Sin respuesta'))
      .mockRejectedValueOnce(new Error('Motivo inválido'))
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)
    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '1000' } })
    const send = (value: string) => {
      fireEvent.change(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42'), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: /sumar/i }))
    }
    send('Corrección')
    await screen.findByText('Sin respuesta')
    send('Motivo alternativo')
    await screen.findByText('Motivo inválido')
    send('Corrección')
    await screen.findByText(/aplicado correctamente/)
    const [first, other, retry] = mockAdjustUserBalance.mock.calls
    expect(first[3]).not.toBe(other[3])
    expect(retry[3]).toBe(first[3])
  })

  it('debita saldo y muestra error de ajuste', async () => {
    mockAdjustUserBalance.mockRejectedValueOnce(new Error('Saldo insuficiente'))
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)

    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '1000' } })
    fireEvent.change(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42'), {
      target: { value: 'Debito manual' },
    })
    fireEvent.click(screen.getByRole('button', { name: /restar/i }))

    await waitFor(() => expect(mockAdjustUserBalance).toHaveBeenCalledWith('user-1', -100000, 'Debito manual', expect.any(String)))
    expect(screen.getByText('Saldo insuficiente')).toBeInTheDocument()
  })

  it('cierra automaticamente tras ajuste exitoso y limpia el formulario', async () => {
    jest.useFakeTimers()
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)

    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '1500' } })
    fireEvent.change(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42'), {
      target: { value: 'Bono manual autorizado' },
    })
    fireEvent.click(screen.getByRole('button', { name: /sumar/i }))

    await waitFor(() => expect(mockAdjustUserBalance).toHaveBeenCalledWith('user-1', 150000, 'Bono manual autorizado', expect.any(String)))
    expect(await screen.findByText(/Ajuste de \+.*1.500 aplicado correctamente/)).toBeInTheDocument()
    expect(screen.getByPlaceholderText('0')).toBeDisabled()
    expect(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42')).toBeDisabled()
    expect(screen.getByRole('button', { name: /sumar/i })).toBeDisabled()

    act(() => {
      jest.advanceTimersByTime(1500)
    })

    expect(screen.queryByText('Ajustar Saldo')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    expect(await screen.findByPlaceholderText('0')).toHaveValue(null)
    expect(screen.getByPlaceholderText('Ej: Corrección por error en mesa #42')).toHaveValue('')
  })

  it('permite cerrar manualmente el ajuste y resetear errores visibles', async () => {
    render(<UserBalanceControl userId="user-1" userName="Ana" currentBalance={150000} />)

    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    fireEvent.click(await screen.findByRole('button', { name: /sumar/i }))
    expect(screen.getByText('Ingresa un monto válido mayor a $0')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Cerrar' })[0])
    expect(screen.queryByText('Ingresa un monto válido mayor a $0')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Ajustar Saldo'))
    expect(await screen.findByText('Ajustar Saldo')).toBeInTheDocument()
    expect(screen.queryByText('Ingresa un monto válido mayor a $0')).not.toBeInTheDocument()
  })

  it('un segundo envío antes de actualizar la interfaz no entrega dos avisos', async () => {
    render(<UserMessageControl userId="user-1" userName="Ana" />)
    fireEvent.click(screen.getByRole('button', { name: 'Mensaje para Ana' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Una sola vez' } })
    const send = screen.getByRole('button', { name: 'Enviar' })
    ;(sendPlayerNotice as jest.Mock).mockImplementationOnce(async () => {
      fireEvent.click(send)
      return { success: true }
    })
    fireEvent.click(send)
    expect(await screen.findByRole('status')).toHaveTextContent('Ana')
    expect(sendPlayerNotice).toHaveBeenCalledTimes(1)
  })

  it('aísla el borrador y la confirmación al cambiar el destinatario', async () => {
    const pending = Promise.withResolvers<{ success: boolean }>()
    ;(sendPlayerNotice as jest.Mock).mockReturnValueOnce(pending.promise)
    const page = render(<UserMessageControl userId="user-1" userName="Ana" />)
    fireEvent.click(screen.getByRole('button', { name: 'Mensaje para Ana' }))
    const field = screen.getByRole('textbox', { name: 'Mensaje' })
    fireEvent.change(field, { target: { value: '  ' } })
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled()
    fireEvent.change(field, { target: { value: 'Solo para Ana' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(field).toBeDisabled()
    page.rerender(<UserMessageControl userId="user-2" userName="Beto" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mensaje para Beto' }))
    await act(async () => pending.resolve({ success: true }))
    expect(screen.getByRole('textbox', { name: 'Mensaje' })).toHaveValue('')
    expect(screen.queryByRole('status')).toBeNull()
    expect(sendPlayerNotice).toHaveBeenCalledTimes(1)
    expect(sendPlayerNotice).toHaveBeenCalledWith('user-1', 'Solo para Ana')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['', '0', '-1', '1.5', '366'])('rechaza la duración %j sin cambiarla por otra sanción', async duration => {
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)
    fireEvent.click(screen.getByRole('button', { name: /sancionar/i }))
    const apply = screen.getByRole('button', { name: 'Aplicar' })
    expect(apply).toBeDisabled()
    fireEvent.change(await screen.findByLabelText('Motivo'), { target: { value: 'Conducta reiterada' } })
    fireEvent.change(screen.getByLabelText('Duración'), { target: { value: duration } })
    fireEvent.click(apply)
    expect(await screen.findByText(/duración debe ser un entero entre 1 y 365/i)).toBeVisible()
    expect(mockCreateSanction).not.toHaveBeenCalled()
  })

  it('preserva la sanción confirmada sin duplicados si la segunda consulta falla', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof createSanction>>>()
    mockCreateSanction.mockReturnValueOnce(pending.promise)
    mockGetActiveSanctions.mockResolvedValueOnce([sanction]).mockRejectedValueOnce(new Error('red'))
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)
    fireEvent.click(screen.getByRole('button', { name: /sancionar/i }))
    fireEvent.change(await screen.findByLabelText('Motivo'), { target: { value: sanction.reason } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('dialog')).toBeVisible()
    await act(async () => pending.resolve({ success: true, sanction }))
    expect(await screen.findByText('Sanción aplicada exitosamente')).toBeVisible()
    expect(screen.getAllByText(sanction.reason)).toHaveLength(1)
    expect(mockCreateSanction).toHaveBeenCalledTimes(1)
  })

  it('conserva una sanción sin vencimiento si se cancela la revocación', async () => {
    const legacy = { ...sanction, display_reference: 'SAN-4', sanction_type: 'anterior' as SanctionRecord['sanction_type'], expires_at: null }
    mockGetActiveSanctions.mockResolvedValueOnce([legacy])
    window.confirm = jest.fn(() => false)
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)
    fireEvent.click(screen.getByRole('button', { name: /sanciones/i }))
    expect(await screen.findByText('anterior')).toBeVisible()
    expect(screen.queryByText(/Expira:/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /revocar/i }))
    expect(mockRevokeSanction).not.toHaveBeenCalled()
    expect(screen.getByText('SAN-4 · Abuso de chat')).toBeVisible()
  })

  it('descarta las sanciones anteriores al pasar a otro usuario', async () => {
    const { rerender } = render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)
    fireEvent.click(screen.getByRole('button', { name: /sanciones/i }))
    expect(await screen.findByText('Abuso de chat')).toBeInTheDocument()
    mockGetActiveSanctions.mockRejectedValueOnce(new Error('fallo'))
    rerender(<UserBanControl userId="user-2" userName="Beto" isBanned={false} />)
    expect(screen.queryByText('Abuso de chat')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /revocar/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /sanciones/i }))
    expect(await screen.findByText('No se pudieron consultar las sanciones.')).toBeInTheDocument()
    expect(screen.queryByText('Abuso de chat')).not.toBeInTheDocument()
  })

  it('lista sanciones activas y permite revocar una sancion', async () => {
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)

    fireEvent.click(screen.getByRole('button', { name: /sanciones/i }))

    expect(await screen.findByText('Suspensión de Juego')).toBeInTheDocument()
    expect(screen.getByText('Abuso de chat')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /revocar/i }))

    await waitFor(() => expect(mockRevokeSanction).toHaveBeenCalledWith('sanction-1'))
    expect(refresh).toHaveBeenCalled()
    expect(screen.queryByText('Abuso de chat')).not.toBeInTheDocument()
  })

  it('crea sancion temporal y luego muestra resultado exitoso', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-05-25T00:00:00.000Z').getTime())
    const initial = Promise.withResolvers<SanctionRecord[]>()
    mockGetActiveSanctions
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce([sanction])

    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} layout="mobile-split" />)

    fireEvent.click(screen.getByRole('button', { name: /sancionar/i }))
    expect(await screen.findByText('Tipo de sanción')).toBeInTheDocument()

    fireEvent.change(screen.getByDisplayValue('7'), { target: { value: '2' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'months' } })
    fireEvent.change(screen.getByPlaceholderText('Describe el motivo de la sanción...'), {
      target: { value: 'Conducta reiterada' },
    })
    fireEvent.click(screen.getByRole('button', { name: /aplicar/i }))

    await waitFor(() => expect(mockCreateSanction).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      sanctionType: 'game_suspension',
      reason: 'Conducta reiterada',
      expiresAt: '2026-07-24T00:00:00.000Z',
    })))
    expect(await screen.findByText('Sanción aplicada exitosamente')).toBeInTheDocument()
    await act(async () => { initial.resolve([]) })
    expect(screen.getByText(sanction.reason)).toBeInTheDocument()
    expect(refresh).toHaveBeenCalled()
  })

  it('permite cerrar el panel y crear sancion temporal por dias', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-05-25T00:00:00.000Z').getTime())
    mockGetActiveSanctions
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([sanction])

    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Sancionar$/i })[0])
    expect(await screen.findByText('Tipo de sanción')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: /^Sanciones$/i })[1])
    expect(await screen.findByText('Sin sanciones activas')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: /^Sancionar$/i })[1])
    expect(await screen.findByText('Tipo de sanción')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }))
    expect(screen.queryByText('Tipo de sanción')).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: /^Sancionar$/i })[0])
    expect(await screen.findByText('Tipo de sanción')).toBeInTheDocument()

    fireEvent.change(screen.getByDisplayValue('7'), { target: { value: '3' } })
    fireEvent.change(screen.getByPlaceholderText('Describe el motivo de la sanción...'), {
      target: { value: 'Abandono reiterado' },
    })
    fireEvent.click(screen.getByRole('button', { name: /aplicar/i }))

    await waitFor(() => expect(mockCreateSanction).toHaveBeenCalledWith(expect.objectContaining({
      sanctionType: 'game_suspension',
      reason: 'Abandono reiterado',
      expiresAt: '2026-05-28T00:00:00.000Z',
    })))
    expect(await screen.findByText('Sanción aplicada exitosamente')).toBeInTheDocument()
  })

  it('muestra error visible cuando falla revocar una sancion', async () => {
    mockRevokeSanction.mockRejectedValueOnce(new Error('No autorizada'))
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)

    fireEvent.click(screen.getByRole('button', { name: /sanciones/i }))

    expect(await screen.findByText('Abuso de chat')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /revocar/i }))

    await waitFor(() => expect(mockRevokeSanction).toHaveBeenCalledWith('sanction-1'))
    expect(await screen.findByText('Error: No autorizada')).toBeInTheDocument()
    expect(screen.getByText('Abuso de chat')).toBeInTheDocument()
  })

  it('crea veto permanente sin expiracion y muestra errores', async () => {
    mockCreateSanction.mockRejectedValueOnce(new Error('Duplicada'))
    render(<UserBanControl userId="user-1" userName="Ana" isBanned={false} />)

    fireEvent.click(screen.getAllByRole('button', { name: /^Sancionar$/i })[0])
    fireEvent.click(await screen.findByText('Veto Permanente'))
    expect(screen.queryByDisplayValue('7')).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Describe el motivo de la sanción...'), {
      target: { value: 'Fraude confirmado' },
    })
    fireEvent.click(screen.getByRole('button', { name: /aplicar/i }))

    await waitFor(() => expect(mockCreateSanction).toHaveBeenCalledWith(expect.objectContaining({
      sanctionType: 'permanent_ban',
      reason: 'Fraude confirmado',
      expiresAt: undefined,
    })))
    expect(screen.getByText('Error: Duplicada')).toBeInTheDocument()
  })
})
