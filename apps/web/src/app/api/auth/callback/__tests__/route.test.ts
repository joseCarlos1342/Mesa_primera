/**
 * @jest-environment node
 */
import { GET } from '../route'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({ createClient: jest.fn() }))

it('retira OAuth en la demo sin abrir sesiones ni reenviar parámetros', () => {
  const response = GET()
  expect(response.status).toBe(410)
  expect(response.headers.get('location')).toBeNull()
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(createClient).not.toHaveBeenCalled()
})
