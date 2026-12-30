import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getWalletData, claimBetaRecharge } from '@/app/actions/wallet'
import RechargePage from '../recharge/page'

jest.mock('@/lib/security/beta-campaign', () => ({ betaCampaignClock: async () => ({ phase: 'open', nextMs: 30 }) }))
jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

jest.mock('@/app/actions/wallet', () => ({ getWalletData: jest.fn(), claimBetaRecharge: jest.fn() }))
const claim = jest.mocked(claimBetaRecharge)
const receipt = { id: 'a342e298-589a-4fef-b8e4-b81e797cc59d', balanceAfter: 2_700_000_075 }
const wallet = { currency: 'DEMO', balance_cents: 1_100_000_000 }
const sync = { userId: 'player', updatedAt: '2026-12-14T12:00:00Z' }
jest.mock('@/components/wallet/wallet-updates', () => ({ WalletUpdates: () => <span data-testid="sync" /> }))
const confirmButton = () => screen.getByRole('button', { name: /confirmar recarga/i })
beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getWalletData).mockResolvedValue({ wallet, transactions: [], sync })
})

it('exige confirmación, ignora doble toque y muestra únicamente el saldo confirmado', async () => {
  let finish!: () => void
  claim.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ receipt }) }))
  render(await RechargePage())
  expect(screen.getByText('16.000.000')).toBeInTheDocument()
  expect(screen.getByTestId('sync')).toBeInTheDocument()
  expect(screen.getByText(/una sola vez/i)).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(claim).not.toHaveBeenCalled()
  const button = confirmButton()
  fireEvent.click(button)
  fireEvent.click(button)
  expect(button).toBeDisabled()
  expect(screen.queryByText(/27.000.000/)).not.toBeInTheDocument()
  expect(claim).toHaveBeenCalledTimes(1)
  finish()
  expect(await screen.findByText(receipt.id)).toBeInTheDocument()
  expect(screen.getByText(/27.000.000,75/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /confirmar/i })).toBeNull()
})

it('tras un acuse perdido y un rechazo conserva la referencia y ofrece el historial', async () => {
  claim.mockRejectedValueOnce(new Error('interno')).mockResolvedValueOnce({ error: 'Sal de la mesa.' })
    .mockResolvedValueOnce({ receipt })
  render(await RechargePage())
  fireEvent.click(confirmButton())
  expect(await screen.findByRole('alert')).not.toHaveTextContent('interno')
  fireEvent.click(confirmButton())
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Sal de la mesa.'))
  expect(screen.getByRole('link', { name: /historial/i })).toHaveAttribute('href', '/wallet/history')
  fireEvent.click(confirmButton())
  expect(await screen.findByText(receipt.id)).toBeInTheDocument()
  expect(claim.mock.calls[0]).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/)])
  expect(claim.mock.calls[1]).toEqual(claim.mock.calls[0])
  expect(claim.mock.calls[2]).toEqual(claim.mock.calls[0])
})

it('al volver al enlace muestra el recibo anterior sin consumir otro cupo', async () => {
  jest.mocked(getWalletData).mockResolvedValueOnce({ wallet, sync, transactions: [{
    id: receipt.id, type: 'demo_recharge', amount_cents: 1_600_000_000, status: 'completed',
    direction: 'credit', created_at: '2026-12-14T12:00:00Z', balance_after_cents: receipt.balanceAfter,
  }] })
  render(await RechargePage())
  expect(screen.getByText(receipt.id)).toBeInTheDocument()
  expect(screen.queryByTestId('sync')).toBeNull()
  expect(screen.getByText(/ya utilizaste/i)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /confirmar/i })).toBeNull()
  expect(claim).not.toHaveBeenCalled()
})

it('no muestra confirmación si falta autorización o no se conoce el saldo', async () => {
  jest.mocked(getWalletData).mockResolvedValueOnce({ error: 'Beta en pausa' })
  render(await RechargePage())
  expect(screen.getByRole('alert')).toHaveTextContent('Beta en pausa')
  expect(screen.queryByRole('button')).toBeNull()
})

it('bloquea la recarga sin datos de movimientos aunque falte el mensaje de error', async () => {
  jest.mocked(getWalletData).mockResolvedValueOnce({ error: '' })
  render(await RechargePage())
  expect(screen.getByRole('alert')).toHaveTextContent('No pudimos confirmar tus movimientos.')
  expect(screen.queryByRole('button', { name: /confirmar recarga/i })).toBeNull()
  expect(claim).not.toHaveBeenCalled()
})

it('ignora una segunda confirmación antes de actualizar la pantalla', async () => {
  render(await RechargePage())
  const button = confirmButton()
  claim.mockImplementationOnce(async () => {
    fireEvent.click(button)
    return { receipt }
  })
  fireEvent.click(button)
  expect(await screen.findByText(receipt.id)).toBeVisible()
  expect(claim).toHaveBeenCalledTimes(1)
})
