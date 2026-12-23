import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { CreateTableModal } from '../CreateTableModal'
import { createCustomTable, createTable, updateTable } from '@/app/actions/admin-tables'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@/app/actions/admin-tables', () => ({
  createTable: jest.fn(),
  updateTable: jest.fn(),
  createCustomTable: jest.fn(),
}))

const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>
const mockCreateTable = createTable as jest.MockedFunction<typeof createTable>
const mockCreateCustomTable = createCustomTable as jest.MockedFunction<typeof createCustomTable>

const getChipButton = (label: string) => screen.getAllByRole('button', { name: label }).at(-1)!

describe('CreateTableModal', () => {
  const refresh = jest.fn()

  const custom = {
    id: 'p', name: 'Privada', table_category: 'custom' as const, max_players: 5,
    min_entry_cents: 7_300_000, min_pique_cents: 700_000, disabled_chips: [],
  }

  it.each([
    ['0', /debe ser mayor/i], ['1.2', /debe ser un monto entero/i],
    ['9007199254740992', /debe ser mayor/i],
  ] as const)('señala el pique inválido %s antes de guardar', (value, feedback) => {
    render(<CreateTableModal table={custom} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar Privada' }))
    const input = screen.getByRole('spinbutton', { name: /otro pique mínimo/i })
    expect(input).toHaveValue(7000)
    fireEvent.change(input, { target: { value } })
    fireEvent.submit(input.closest('form')!)
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription(feedback)
    expect(updateTable).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('no reescribe una mesa con importes personalizados si no se editó', async () => {
    render(<CreateTableModal table={custom} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar Privada' }))
    expect(screen.getByRole('spinbutton', { name: /otro saldo mínimo/i })).toHaveValue(73000)
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(updateTable).not.toHaveBeenCalled()
  })

  it('envía capacidad, entrada y fichas una sola vez y conserva la advertencia del servidor', async () => {
    const pending = Promise.withResolvers<{ warning: string }>()
    ;(updateTable as jest.Mock).mockReturnValueOnce(pending.promise)
    render(<CreateTableModal table={custom} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar Privada' }))
    const input = screen.getByRole('spinbutton', { name: /otro saldo mínimo/i })
    fireEvent.change(input, { target: { value: '84000' } })
    fireEvent.click(screen.getByRole('button', { name: '4' }))
    fireEvent.click(getChipButton('1.000'))
    fireEvent.submit(input.closest('form')!)
    fireEvent.submit(input.closest('form')!)
    expect(updateTable).toHaveBeenCalledTimes(1)
    expect(updateTable).toHaveBeenCalledWith('p', {
      max_players: 4, min_entry_cents: 8_400_000, disabled_chips: [100_000],
    })
    pending.resolve({ warning: 'La mesa actual conserva sus límites' })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(window.alert).toHaveBeenCalledWith('La mesa actual conserva sus límites')
  })

  it('mantiene los cambios editables si se rechaza la actualización', async () => {
    ;(updateTable as jest.Mock).mockRejectedValueOnce(Error('Motivo interno'))
    render(<CreateTableModal table={custom} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar Privada' }))
    fireEvent.change(screen.getByDisplayValue('Privada'), { target: { value: 'Revisar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron guardar los cambios')
    expect(screen.getByDisplayValue('Revisar')).toBeEnabled()
    expect(screen.queryByText('Motivo interno')).toBeNull()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('mantiene el foco mientras se edita el pique personalizado', () => {
    render(<CreateTableModal />)
    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    const field = screen.getByRole('spinbutton', { name: /otro pique mínimo/i })
    field.focus()
    fireEvent.change(field, { target: { value: '15000' } })
    expect(field).toHaveFocus()
  })

  it('solo envía las modificaciones de la mesa y conserva el diálogo mientras guarda', async () => {
    const pending = Promise.withResolvers<{ success: true }>()
    ;(updateTable as jest.Mock).mockReturnValueOnce(pending.promise)
    const table = { id: 't2', name: 'VIP', table_category: 'custom' as const, max_players: 5,
      min_entry_cents: 5_000_000, min_pique_cents: 500_000, disabled_chips: [100_000] }
    const view = render(<CreateTableModal table={table} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar VIP' }))
    fireEvent.change(screen.getByDisplayValue('VIP'), { target: { value: 'Premium' } })
    view.rerender(<CreateTableModal table={{ ...table, min_entry_cents: 10_000_000, max_players: 6 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    expect(updateTable).toHaveBeenCalledWith('t2', { name: 'Premium' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Cerrar' }).at(-1)!)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Premium')).toBeDisabled()
    pending.resolve({ success: true })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('guarda el cambio de pique sin volver a escribir el saldo mínimo', async () => {
    render(<CreateTableModal table={{ id: 't3', name: 'VIP', table_category: 'custom', max_players: 5 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar VIP' }))
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro pique mínimo/i }), { target: { value: '10000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(updateTable).toHaveBeenCalledWith('t3', { min_pique_cents: 1_000_000 }))
  })

  it('edita una mesa común sin modificar su economía', async () => {
    render(<CreateTableModal table={{ id: 't1', name: 'Actual', table_category: 'common', max_players: 5 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editar Actual' }))
    const name = screen.getByDisplayValue('Actual')
    fireEvent.change(name, { target: { value: 'Nueva' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(updateTable).toHaveBeenCalledWith('t1', { name: 'Nueva' }))
    expect(mockCreateTable).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    jest.clearAllMocks()
    window.alert = jest.fn()
    mockUseRouter.mockReturnValue({ refresh } as unknown as ReturnType<typeof useRouter>)
    mockCreateTable.mockResolvedValue({ success: true })
    mockCreateCustomTable.mockResolvedValue({ success: true })
  })

  it('abre, cierra y crea mesa comun con nombre y jugadores', async () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    expect(screen.getByRole('dialog', { name: 'Nueva mesa' })).toBeInTheDocument()
    expect(screen.getByText(/Mesa común/)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa #3'), { target: { value: 'Mesa #3' } })
    fireEvent.click(screen.getByRole('button', { name: '5' }))
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    await waitFor(() => expect(mockCreateTable).toHaveBeenCalledWith({ name: 'Mesa #3', max_players: 5 }))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('cierra el modal desde el botón de cierre sin crear mesa', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    expect(screen.getByRole('dialog', { name: 'Nueva mesa' })).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Cerrar' }).at(-1)!)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(mockCreateTable).not.toHaveBeenCalled()
    expect(mockCreateCustomTable).not.toHaveBeenCalled()
  })

  it('crea mesa personalizada con entrada, pique y fichas deshabilitadas', async () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa VIP'), { target: { value: 'Mesa VIP' } })
    fireEvent.click(screen.getByRole('button', { name: '4' }))
    fireEvent.click(screen.getByRole('button', { name: '200.000' }))
    fireEvent.click(screen.getAllByRole('button', { name: '20.000' })[0])
    fireEvent.click(getChipButton('1.000'))
    fireEvent.click(getChipButton('2.000'))

    expect(screen.getByText('(4/6)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    await waitFor(() => expect(mockCreateCustomTable).toHaveBeenCalledWith({
      name: 'Mesa VIP',
      max_players: 4,
      min_entry_cents: 20000000,
      min_pique_cents: 2000000,
      disabled_chips: [100000, 200000],
    }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('permite volver de una mesa personalizada a una común', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    expect(screen.getByPlaceholderText('Ej: Mesa VIP')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Común' }))

    expect(screen.getByPlaceholderText('Ej: Mesa #3')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Ej: Mesa VIP')).not.toBeInTheDocument()
  })

  it('convierte montos personalizados de fichas a unidades internas al crear una mesa', async () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa VIP'), { target: { value: 'Mesa Evento' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro saldo mínimo/i }), { target: { value: '750000' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro pique mínimo/i }), { target: { value: '15000' } })
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    await waitFor(() => expect(mockCreateCustomTable).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Mesa Evento',
      min_entry_cents: 75_000_000,
      min_pique_cents: 1_500_000,
    })))
  })

  it('rechaza un pique mínimo superior al tope incluso si el saldo de entrada lo cubre', () => {
    render(<CreateTableModal />)
    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa VIP'), { target: { value: 'Mesa Beta' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro saldo mínimo/i }), { target: { value: '200000' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro pique mínimo/i }), { target: { value: '101000' } })
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))
    expect(screen.getByRole('alert')).toHaveTextContent('100.000 fichas')
    expect(mockCreateCustomTable).not.toHaveBeenCalled()
  })

  it('muestra errores inline y no envía una mesa cuando el pique supera la entrada', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa VIP'), { target: { value: 'Mesa inválida' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro saldo mínimo/i }), { target: { value: '10000' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro pique mínimo/i }), { target: { value: '15000' } })
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    expect(screen.getByText('El saldo mínimo debe ser mayor o igual al pique mínimo.')).toBeInTheDocument()
    expect(mockCreateCustomTable).not.toHaveBeenCalled()
  })

  it('muestra validación inline cuando el monto personalizado no es múltiplo de 1.000 fichas', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa VIP'), { target: { value: 'Mesa inválida' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: /otro saldo mínimo/i }), { target: { value: '10500' } })
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    expect(screen.getByText('El monto debe ser múltiplo de 1.000 fichas.')).toBeInTheDocument()
    expect(mockCreateCustomTable).not.toHaveBeenCalled()
  })

  it('impide deshabilitar todas las fichas y muestra mensaje minimo', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))

    for (const label of ['1.000', '2.000', '5.000', '10.000', '20.000']) {
      fireEvent.click(getChipButton(label))
    }

    expect(screen.getByText('(1/6)')).toBeInTheDocument()
    expect(screen.getByText('Debe haber al menos 1 ficha habilitada.')).toBeInTheDocument()
    expect(getChipButton('50.000')).toBeDisabled()
  })

  it('permite volver a habilitar una ficha deshabilitada', () => {
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.click(screen.getByRole('radio', { name: 'Personalizada' }))

    fireEvent.click(getChipButton('1.000'))
    expect(screen.getByText('(5/6)')).toBeInTheDocument()

    fireEvent.click(getChipButton('1.000'))
    expect(screen.getByText('(6/6)')).toBeInTheDocument()
    expect(screen.queryByText('Debe haber al menos 1 ficha habilitada.')).not.toBeInTheDocument()
  })

  it('muestra el error de creación dentro del modal y lo mantiene abierto', async () => {
    mockCreateTable.mockRejectedValueOnce(new Error('Nombre duplicado'))
    render(<CreateTableModal />)

    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))
    fireEvent.change(screen.getByPlaceholderText('Ej: Mesa #3'), { target: { value: 'Mesa repetida' } })
    fireEvent.click(screen.getByRole('button', { name: /crear mesa/i }))

    await waitFor(() => expect(screen.getByText('No se pudo crear la mesa. Intenta nuevamente.')).toBeInTheDocument())
    expect(window.alert).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nueva mesa' })).toBeInTheDocument()
  })

  it('abre como diálogo modal con scroll interno y pie fijo', () => {
    render(<CreateTableModal />)
    fireEvent.click(screen.getByRole('button', { name: /nueva mesa/i }))

    const dialog = screen.getByRole('dialog', { name: 'Nueva mesa' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog.className).not.toMatch(/overflow-y-auto/)
    expect(dialog.querySelector('.overflow-y-auto')).not.toBeNull()
    expect(screen.getByRole('textbox', { name: /nombre de la mesa/i })).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
