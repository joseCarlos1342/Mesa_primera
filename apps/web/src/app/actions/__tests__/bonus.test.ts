import { getBonusStatus, claimBonus } from '../bonus'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

it('no calcula niveles ni permite reclamar bonos de actividad en la demo', async () => {
  await expect(getBonusStatus()).resolves.toBeNull()
  await expect(claimBonus(1)).resolves.toEqual({ error: expect.stringContaining('Beta 1') })
  expect(createClient).not.toHaveBeenCalled()
})
