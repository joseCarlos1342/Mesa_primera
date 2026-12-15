/** @jest-environment node */
import { getPendingWithdrawals, requestWithdrawal } from '@/app/actions/withdrawals'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

it('no acepta retiros ni recibe datos bancarios en Supabase durante la demo', async () => {
  await expect(requestWithdrawal(50_000, 'datos de prueba')).resolves.toEqual({ error: expect.stringContaining('Beta 1') })
  expect(createClient).not.toHaveBeenCalled()
})

it.each([undefined, 'anterior'])('no consulta datos de retiros ni perfiles para %s', async id => {
  await expect(getPendingWithdrawals(id)).resolves.toEqual({ withdrawals: [] })
  expect(createClient).not.toHaveBeenCalled()
})
