import Page from '../page'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))


jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND') } }))

it('bloquea la URL administrativa de withdrawals en Beta 1', async () => {
  await expect(Page({ searchParams: Promise.resolve({ q: 'antigua' }) })).rejects.toThrow('NOT_FOUND')
  expect(createClient).not.toHaveBeenCalled()
})
