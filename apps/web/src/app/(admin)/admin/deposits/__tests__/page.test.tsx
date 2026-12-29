import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminDepositsPage from '../page'
import { DepositActions } from '../DepositActions'
import { getPendingDeposits, processTransaction } from '@/app/actions/admin-wallet'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/app/actions/admin-wallet', () => ({
  getPendingDeposits: jest.fn(),
  processTransaction: jest.fn(),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

const mockGetPendingDeposits = getPendingDeposits as jest.MockedFunction<typeof getPendingDeposits>
const mockProcessTransaction = processTransaction as jest.MockedFunction<typeof processTransaction>
const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>

function mockStorageClient(signedUrl = 'https://storage.test/proof.jpg') {
  mockCreateClient.mockResolvedValue({
    storage: {
      from: jest.fn(() => ({
        createSignedUrl: jest.fn(() => Promise.resolve({ data: { signedUrl } })),
      })),
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>)
}

describe('AdminDepositsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockStorageClient()
  })

  it('filtra por la referencia exacta y tolera una respuesta sin filas', async () => {
    mockGetPendingDeposits.mockResolvedValueOnce({} as Awaited<ReturnType<typeof getPendingDeposits>>)
    render(await AdminDepositsPage({ searchParams: Promise.resolve({ q: ' solicitud-1 ' }) }))
    expect(mockGetPendingDeposits).toHaveBeenCalledWith('solicitud-1')
    expect(screen.getByRole('heading', { name: 'Depósitos encontrados' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument()
  })

  it('distingue el fallo de firma de un comprobante ausente y no enlaza la propia página', async () => {
    mockStorageClient('')
    mockGetPendingDeposits.mockResolvedValueOnce({ deposits: [{
      id: 'dep-a', userName: 'ana', userBalance: 500000, amount: 150000,
      proof_url: 'proofs/dep.jpg', observations: '', created_at: '2026-05-25T10:00:00.000Z',
    }] })
    render(await AdminDepositsPage({}))
    expect(screen.queryByRole('link', { name: /ver original/i })).not.toBeInTheDocument()
    expect(screen.queryByAltText('Comprobante')).not.toBeInTheDocument()
    expect(screen.getByText('Comprobante no disponible')).toBeVisible()
    expect(screen.queryByText('Sin comprobante')).not.toBeInTheDocument()
  })

  it('lista depositos pendientes con comprobante, observaciones y URLs firmadas', async () => {
    mockGetPendingDeposits.mockResolvedValue({
      deposits: [
        { status: 'pending', id: 'dep-12345678', userName: 'ana', userBalance: 5000000, amount: 1500000, proof_url: 'proofs/dep.jpg', observations: 'Transferencia Bancolombia', created_at: '2026-05-25T10:00:00.000Z' },
        { status: 'pending', id: 'dep-empty', userName: 'beto', userBalance: 0, amount: 500000, proof_url: null, observations: '', created_at: '2026-05-25T11:00:00.000Z' },
      ],
    })

    render(await AdminDepositsPage({}))

    expect(screen.getByRole('heading', { name: /depósitos pendientes/i })).toBeInTheDocument()
    expect(screen.getByText('@ana')).toBeInTheDocument()
    expect(screen.getByText('@beto')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /ver original/i })).toHaveAttribute('href', 'https://storage.test/proof.jpg')
    expect(screen.getByAltText('Comprobante')).toHaveAttribute('src', 'https://storage.test/proof.jpg')
    expect(screen.getByText('"Transferencia Bancolombia"')).toBeInTheDocument()
    expect(screen.getByText('Sin comprobante')).toBeInTheDocument()
    expect(screen.getByText('Sin comentarios adicionales')).toBeInTheDocument()
  })

  it.each([
    ['completed', 'Aprobada'],
    ['failed', 'Rechazada'],
    ['desconocido', 'Estado sin confirmar'],
  ])('abre una solicitud %s por referencia sin proyectar ni repetir el movimiento', async (status, etiqueta) => {
    mockGetPendingDeposits.mockResolvedValue({
      deposits: [{
        id: 'solicitud', display_reference: 'DEP-9', status, userName: 'ana',
        userBalance: 50000, amount: 150000, proof_url: null, observations: null, created_at: '2026-05-25T10:00:00.000Z',
      }],
    })
    render(await AdminDepositsPage({ searchParams: Promise.resolve({ q: 'DEP-9' }) }))
    expect(mockGetPendingDeposits).toHaveBeenCalledWith('DEP-9')
    expect(screen.getByText('DEP-9')).toBeVisible()
    expect(screen.getByText(etiqueta)).toBeVisible()
    expect(screen.queryByText('Quedaría')).not.toBeInTheDocument()
    expect(screen.queryByText('Saldo insuficiente')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /aprobar|rechazar|procesar|anular/i })).not.toBeInTheDocument()
  })

  it('muestra empty state y no solicita URLs si no hay depositos', async () => {
    mockGetPendingDeposits.mockResolvedValue({ deposits: [] })

    render(await AdminDepositsPage({}))

    expect(screen.getByText('Bandeja de entrada limpia')).toBeInTheDocument()
    expect(screen.getByText(/No hay solicitudes de depósito pendientes/)).toBeInTheDocument()
  })

  it('muestra error de carga sin construir URLs firmadas', async () => {
    mockGetPendingDeposits.mockResolvedValue({ error: 'RPC caida' })

    render(await AdminDepositsPage({}))

    expect(screen.getByText('Error al cargar depósitos: RPC caida')).toBeInTheDocument()
  })
})

describe('DepositActions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    window.alert = jest.fn()
  })

  it('no envía una orden opuesta mientras se registra la primera y permite reintentar tras un fallo', async () => {
    render(<DepositActions depositId="solicitud-1" />)
    const accept = screen.getByRole('button', { name: 'Aprobar' })
    const reject = screen.getByRole('button', { name: 'Rechazar' })
    mockProcessTransaction.mockImplementationOnce(async () => {
      fireEvent.click(reject)
      return { error: 'Orden sin confirmar' }
    }).mockResolvedValue({ success: true })
    fireEvent.click(accept)
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Error: Orden sin confirmar'))
    expect(mockProcessTransaction).toHaveBeenCalledTimes(1)
    expect(mockProcessTransaction).toHaveBeenCalledWith('solicitud-1', 'completed')
    fireEvent.click(reject)
    await waitFor(() => expect(reject).toBeEnabled())
    expect(mockProcessTransaction).toHaveBeenNthCalledWith(2, 'solicitud-1', 'failed')
  })

  it('aprueba y rechaza una solicitud de deposito', async () => {
    mockProcessTransaction.mockResolvedValue({ success: true })

    render(<DepositActions depositId="dep-1" />)
    fireEvent.click(screen.getByRole('button', { name: /aprobar/i }))
    await waitFor(() => expect(mockProcessTransaction).toHaveBeenCalledWith('dep-1', 'completed'))

    fireEvent.click(screen.getByRole('button', { name: /rechazar/i }))
    await waitFor(() => expect(mockProcessTransaction).toHaveBeenCalledWith('dep-1', 'failed'))
  })

  it('informa de una operación sin confirmar si la red rechaza sin detalle', async () => {
    mockProcessTransaction.mockRejectedValueOnce(null)
    render(<DepositActions depositId="solicitud-1" />)
    const accept = screen.getByRole('button', { name: 'Aprobar' })
    fireEvent.click(accept)
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Error inesperado: Operación sin confirmar'))
    expect(accept).toBeEnabled()
  })

  it('muestra error de accion y error inesperado', async () => {
    mockProcessTransaction.mockResolvedValueOnce({ error: 'Sin permiso' }).mockRejectedValueOnce(new Error('network'))

    render(<DepositActions depositId="dep-1" />)
    fireEvent.click(screen.getByRole('button', { name: /aprobar/i }))
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Error: Sin permiso'))

    fireEvent.click(screen.getByRole('button', { name: /rechazar/i }))
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Error inesperado: network'))
  })
})
