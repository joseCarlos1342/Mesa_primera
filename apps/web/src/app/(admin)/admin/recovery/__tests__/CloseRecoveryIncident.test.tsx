import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdminSession } from '@/components/admin/shell/admin-session'
import { useRouter } from 'next/navigation'
import { closeRecoveryIncident } from '@/app/actions/admin-recovery'
import { CloseRecoveryIncident } from '../CloseRecoveryIncident'

jest.mock('@/utils/supabase/client', () => ({
  createClient: () => ({ auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } }) } }),
}))

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}))

jest.mock('@/app/actions/admin-recovery', () => ({
  closeRecoveryIncident: jest.fn(),
}))

const mockUseRouter = useRouter as jest.MockedFunction<typeof useRouter>
const mockCloseRecoveryIncident = closeRecoveryIncident as jest.MockedFunction<typeof closeRecoveryIncident>

describe('CloseRecoveryIncident', () => {
  const refresh = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    mockUseRouter.mockReturnValue({ refresh } as unknown as ReturnType<typeof useRouter>)
  })

  function prepareValidClose(reason = ' Motivo operativo confirmado. ') {
    fireEvent.change(screen.getByLabelText(/motivo de cierre/i), { target: { value: reason } })
    fireEvent.click(screen.getByRole('checkbox', { name: /confirmo el cierre irreversible/i }))
  }

  it('mantiene bloqueado el cierre hasta confirmar y escribir un motivo válido', () => {
    render(<CloseRecoveryIncident incidentId="incident-1" />)

    const closeButton = screen.getByRole('button', { name: /cerrar incidente/i })
    expect(closeButton).toBeDisabled()

    fireEvent.change(screen.getByLabelText(/motivo de cierre/i), { target: { value: '123456789' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /confirmo el cierre irreversible/i }))
    expect(closeButton).toBeDisabled()

    fireEvent.change(screen.getByLabelText(/motivo de cierre/i), { target: { value: '1234567890' } })
    expect(closeButton).toBeEnabled()
  })

  it('una segunda activación antes del repintado no duplica la operación', async () => {
    render(<CloseRecoveryIncident incidentId="registro-1" />)
    fireEvent.click(screen.getByText('Cerrar incidente', { selector: 'summary' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Comprobado manualmente' } })
    fireEvent.click(screen.getByRole('checkbox'))
    const button = screen.getByRole('button', { name: /cerrar incidente/i })
    const pending = Promise.withResolvers<{ error: string }>()
    mockCloseRecoveryIncident.mockImplementationOnce(() => {
      fireEvent.click(button)
      return pending.promise
    }).mockResolvedValue({ error: 'Duplicada' })

    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(mockCloseRecoveryIncident).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve({ error: 'Operación pendiente de revisar' })
      await pending.promise
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Operación pendiente de revisar')
    expect(button).toBeEnabled()
    expect(mockCloseRecoveryIncident).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('exige confirmar de nuevo al cambiar el registro en pantalla', () => {
    const view = render(<CloseRecoveryIncident incidentId="registro-1" />)
    fireEvent.click(screen.getByText('Cerrar incidente', { selector: 'summary' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Solo para el primero' } })
    fireEvent.click(screen.getByRole('checkbox'))
    view.rerender(<CloseRecoveryIncident incidentId="registro-2" />)
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    expect(screen.getByRole('button', { name: /cerrar incidente/i })).toBeDisabled()
  })

  it('envía el motivo recortado y refresca después de cerrar el incidente', async () => {
    mockCloseRecoveryIncident.mockResolvedValue({ data: { incidentId: 'incident-1', closedAt: '2026-07-27T03:00:00.000Z', alreadyClosed: false } })
    render(<AdminSession adminId="operador-1"><CloseRecoveryIncident incidentId="incident-1" /></AdminSession>)
    prepareValidClose()

    fireEvent.click(screen.getByRole('button', { name: /cerrar incidente/i }))

    await waitFor(() => expect(mockCloseRecoveryIncident).toHaveBeenCalledWith({
      adminId: 'operador-1',
      incidentId: 'incident-1',
      reason: 'Motivo operativo confirmado.',
      confirmed: true,
    }))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  })

  it('muestra el error de dominio y conserva el formulario para reintentar', async () => {
    mockCloseRecoveryIncident.mockResolvedValue({ error: 'El incidente ya fue cerrado.' })
    render(<CloseRecoveryIncident incidentId="incident-1" />)
    prepareValidClose()

    fireEvent.click(screen.getByRole('button', { name: /cerrar incidente/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent('El incidente ya fue cerrado.')
    expect(refresh).not.toHaveBeenCalled()
    expect(screen.getByLabelText(/motivo de cierre/i)).toHaveValue(' Motivo operativo confirmado. ')
  })

  it('convierte una excepción inesperada en un error operativo visible', async () => {
    mockCloseRecoveryIncident.mockRejectedValue(new Error('network unavailable'))
    render(<CloseRecoveryIncident incidentId="incident-1" />)
    prepareValidClose()

    fireEvent.click(screen.getByRole('button', { name: /cerrar incidente/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No fue posible cerrar el incidente')
    expect(refresh).not.toHaveBeenCalled()
  })
})
