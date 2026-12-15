/** @jest-environment node */
import { getPendingDeposits, processTransaction } from '@/app/actions/admin-wallet'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

describe('Billetera administrativa de Beta 1', () => {
  it.each(['completed', 'failed'] as const)('deniega la decisión %s antes de abrir la base', async status => {
    await expect(processTransaction('request', status)).resolves.toEqual({ error: expect.stringContaining('Beta 1') })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('no consulta comprobantes ni solicitudes antiguas por id', async () => {
    await expect(getPendingDeposits('request')).resolves.toEqual({ deposits: [] })
    expect(createClient).not.toHaveBeenCalled()
  })
})
