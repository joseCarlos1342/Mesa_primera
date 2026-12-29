import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useActionState } from 'react'

import SetPinPage from '../page'
import { InviteMode } from '@/components/auth/invite-only'
import { setPlayerPin } from '../../../../auth-actions'

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useActionState: jest.fn(),
}))

jest.mock('../../../../auth-actions', () => ({
  setPlayerPin: jest.fn(),
}))

const mockUseActionState = useActionState as unknown as jest.Mock

function setupActionState(tuple: [unknown, jest.Mock, boolean] = [null, jest.fn(), false]) {
  mockUseActionState.mockImplementation((action: unknown) => {
    if (action === setPlayerPin) return tuple
    throw new Error('Unexpected action passed to useActionState mock')
  })
}

function groupBoxes(name: RegExp) {
  return Array.from(screen.getByRole('group', { name }).querySelectorAll('input')) as HTMLInputElement[]
}

function hidden(container: HTMLElement, name: string) {
  return container.querySelector(`input[type="hidden"][name="${name}"]`) as HTMLInputElement
}

describe('SetPinPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setupActionState()
  })

  it('tras verificar el celular, el cierre de nuevas altas conserva la creación de clave', () => {
    render(<InviteMode enabled={false} notice={<h1>Registro cerrado</h1>}><SetPinPage /></InviteMode>)
    expect(screen.queryByRole('heading', { name: 'Registro cerrado' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Mostrar clave' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Mostrar confirmación' })).toBeVisible()
  })

  it('muestra la creación de la clave en el paso 3 de 3 del registro', () => {
    const { container } = render(<SetPinPage />)

    expect(screen.getByRole('heading', { name: /crea tu clave/i, level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Progreso' })).toHaveTextContent('Paso 3 de 3')
    expect(groupBoxes(/^clave de 6 dígitos$/i)).toHaveLength(6)
    expect(groupBoxes(/repite tu clave/i)).toHaveLength(6)
    expect(groupBoxes(/^clave de 6 dígitos$/i)[0]).toHaveAttribute('type', 'password')
    expect(container.querySelector('input[name="flow"]')).toHaveValue('register')
    expect(hidden(container, 'pin')).toHaveValue('')
    expect(hidden(container, 'pinConfirm')).toHaveValue('')
    expect(screen.getByRole('button', { name: /guardar mi clave/i })).toBeEnabled()
  })

  it('permite recorrer ambas filas vacías con el teclado y solo pide los datos al guardar', async () => {
    const user = userEvent.setup()
    render(<SetPinPage />)
    const [first] = groupBoxes(/^clave de 6 dígitos$/i)
    expect(first).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Mostrar confirmación' })).toHaveFocus()
    await user.tab()
    expect(groupBoxes(/repite tu clave/i)[0]).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: /guardar mi clave/i })).toHaveFocus()
    expect(screen.queryByRole('alert')).toBeNull()
    await user.keyboard('{Enter}')
    expect(first).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent(/exactamente 6 dígitos/i)
  })

  it('valida PIN inválido, revalida al corregir y detecta confirmación distinta', () => {
    const { container } = render(<SetPinPage />)

    const [pinFirst] = groupBoxes(/^clave de 6 dígitos$/i)
    fireEvent.change(pinFirst, { target: { value: '12a' } })
    fireEvent.blur(pinFirst)
    expect(hidden(container, 'pin')).toHaveValue('12')
    expect(screen.getByText(/exactamente 6 dígitos numéricos/i)).toBeInTheDocument()

    fireEvent.paste(pinFirst, { clipboardData: { getData: () => '123456' } })
    expect(hidden(container, 'pin')).toHaveValue('123456')
    expect(screen.queryByText(/exactamente 6 dígitos numéricos/i)).not.toBeInTheDocument()

    const [confirmFirst] = groupBoxes(/repite tu clave/i)
    fireEvent.paste(confirmFirst, { clipboardData: { getData: () => '654321' } })
    fireEvent.blur(confirmFirst)
    expect(screen.getByText(/las claves no coinciden/i)).toBeInTheDocument()

    fireEvent.keyDown(groupBoxes(/repite tu clave/i)[5], { key: 'Backspace' })
    expect(hidden(container, 'pinConfirm')).toHaveValue('65432')
    fireEvent.paste(confirmFirst, { clipboardData: { getData: () => '123456' } })
    expect(screen.queryByText(/las claves no coinciden/i)).not.toBeInTheDocument()
    fireEvent.paste(pinFirst, { clipboardData: { getData: () => '321654' } })
    expect(screen.getByText(/las claves no coinciden/i)).toBeInTheDocument()
  })

  it('muestra error global y estado pending del action', () => {
    setupActionState([{ error: 'No se pudo configurar la clave' }, jest.fn(), true])
    render(<SetPinPage />)

    expect(screen.getByText(/no se pudo configurar la clave/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /configurando/i })).toBeDisabled()
  })

  it('prioriza fieldErrors del servidor', () => {
    setupActionState([{ fieldErrors: { pin: 'PIN inseguro', pinConfirm: 'No coincide' } }, jest.fn(), false])
    render(<SetPinPage />)

    expect(screen.getByText('PIN inseguro')).toBeInTheDocument()
    expect(screen.getByText('No coincide')).toBeInTheDocument()
  })

  it('retira el rechazo anterior y compara ambas claves sin esperar a perder el foco', () => {
    setupActionState([{ fieldErrors: { pinConfirm: 'Las claves no coinciden' } }, jest.fn(), false])
    const { rerender } = render(<SetPinPage />)
    const first = groupBoxes(/^clave de 6 dígitos$/i)[0]
    const confirm = groupBoxes(/repite tu clave/i)[0]
    expect(screen.getByRole('alert')).toHaveTextContent('Las claves no coinciden')
    fireEvent.change(first, { target: { value: '123456' } })
    expect(confirm).toHaveFocus()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.change(confirm, { target: { value: '123457' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Las claves no coinciden')
    fireEvent.change(groupBoxes(/repite tu clave/i)[5], { target: { value: '6' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Las claves coinciden')).toBeVisible()
    expect(confirm).not.toHaveAttribute('aria-invalid')
    fireEvent.change(first, { target: { value: '5' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Las claves no coinciden')
    fireEvent.change(first, { target: { value: '1' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    setupActionState([{ fieldErrors: { pin: 'Elige otra clave' } }, jest.fn(), false])
    rerender(<SetPinPage />)
    expect(screen.getByRole('alert')).toHaveTextContent('Elige otra clave')
    expect(screen.queryByText('Las claves coinciden')).not.toBeInTheDocument()
  })

  it('muestra y oculta cada grupo de forma independiente sin enviar ni borrar dígitos', () => {
    const submit = jest.fn()
    setupActionState([null, submit, false])
    const { container } = render(<SetPinPage />)
    const first = groupBoxes(/^clave de 6 dígitos$/i)
    const confirm = groupBoxes(/repite tu clave/i)
    fireEvent.change(first[0], { target: { value: '123456' } })
    fireEvent.change(confirm[0], { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar clave' }))
    expect(first.every(input => input.type === 'text')).toBe(true)
    expect(confirm.every(input => input.type === 'password')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar confirmación' }))
    expect(confirm.every(input => input.type === 'text')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar clave' }))
    expect(first[0]).toHaveAttribute('type', 'password')
    fireEvent(document, new Event('visibilitychange'))
    expect(confirm[0]).toHaveAttribute('type', 'password')
    expect(hidden(container, 'pinConfirm')).toHaveValue('123456')
    expect(submit).not.toHaveBeenCalled()
  })

  it('bloquea envíos incompletos o distintos y enfoca la fila que falta corregir', () => {
    const submit = jest.fn()
    setupActionState([null, submit, false])
    const { container } = render(<SetPinPage />)
    const form = container.querySelector('form')!
    const pin = groupBoxes(/^clave de 6 dígitos$/i)
    const confirm = groupBoxes(/repite tu clave/i)
    expect(fireEvent.submit(form)).toBe(false)
    expect(pin[0]).toHaveFocus()
    fireEvent.change(pin[0], { target: { value: '123456' } })
    fireEvent.change(confirm[0], { target: { value: '55' } })
    expect(fireEvent.submit(form)).toBe(false)
    expect(confirm[2]).toHaveFocus()
    expect(screen.queryByText('Las claves no coinciden')).not.toBeInTheDocument()
    fireEvent.change(confirm[2], { target: { value: '1111' } })
    expect(fireEvent.submit(form)).toBe(false)
    expect(confirm[0]).toHaveFocus()
    expect(submit).not.toHaveBeenCalled()
  })

  it('admite la clave corregida con cero inicial después de borrar en móvil y pegar desde otra casilla', () => {
    const submit = jest.fn()
    setupActionState([null, submit, false])
    const { container } = render(<SetPinPage />)
    const pin = groupBoxes(/^clave de 6 dígitos$/i)
    const confirm = groupBoxes(/repite tu clave/i)
    fireEvent.change(pin[0], { target: { value: '012345' } })
    fireEvent.change(confirm[0], { target: { value: '012346' } })
    fireEvent.change(confirm[5], { target: { value: '' } })
    expect(hidden(container, 'pinConfirm')).toHaveValue('01234')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.paste(confirm[5], { clipboardData: { getData: () => '012345' } })
    expect(screen.getByRole('status')).toHaveTextContent('Las claves coinciden')
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar clave' }))
    fireEvent.click(screen.getByRole('button', { name: /guardar mi clave/i }))
    expect(pin[0]).toHaveAttribute('type', 'password')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(Object.fromEntries(submit.mock.calls[0][0])).toEqual({
      flow: 'register', pin: '012345', pinConfirm: '012345',
    })
  })

  it('permite corregir solo el dígito equivocado del centro sin desplazar los demás', () => {
    const submit = jest.fn()
    setupActionState([null, submit, false])
    const { container } = render(<SetPinPage />)
    const first = groupBoxes(/^clave de 6 dígitos$/i)
    const confirm = groupBoxes(/repite tu clave/i)
    fireEvent.change(first[0], { target: { value: '012345' } })
    fireEvent.change(confirm[0], { target: { value: '019345' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Las claves no coinciden')
    expect(fireEvent.submit(container.querySelector('form')!)).toBe(false)
    expect(confirm[2]).toHaveFocus()
    expect(submit).not.toHaveBeenCalled()
    fireEvent.keyDown(confirm[2], { key: 'Backspace' })
    expect(confirm.map(input => input.value)).toEqual(['0', '1', '', '3', '4', '5'])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(fireEvent.submit(container.querySelector('form')!)).toBe(false)
    expect(confirm[2]).toHaveFocus()
    fireEvent.change(confirm[2], { target: { value: '2' } })
    expect(hidden(container, 'pinConfirm')).toHaveValue('012345')
    expect(screen.getByText('Las claves coinciden')).toBeVisible()
    expect(submit).not.toHaveBeenCalled()
  })
})
