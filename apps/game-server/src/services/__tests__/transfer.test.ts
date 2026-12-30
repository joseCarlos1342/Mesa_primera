import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const originalAnonKey = process.env.SUPABASE_ANON_KEY
const originalPublicAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const { rpcMock } = vi.hoisted(() => {
  return { rpcMock: vi.fn().mockResolvedValue({ data: null, error: null }) }
})

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    from: vi.fn(() => ({
      insert: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: rpcMock,
  })),
}))

describe('SupabaseService.transferFromTable sin configuración', () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = ''
    process.env.SUPABASE_ANON_KEY = ''
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ''
    vi.resetModules()
  })

  afterEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey ?? ''
    process.env.SUPABASE_ANON_KEY = originalAnonKey ?? ''
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalPublicAnonKey ?? ''
  })

  it('no llama a la base cuando no hay clave de Supabase', async () => {
    const { SupabaseService } = await import('../../services/SupabaseService')
    const result = await SupabaseService.transferFromTable({
      operationId: 'op', senderId: 'a', roomId: 'r', recipientId: 'b', amountCents: 100000,
    })
    expect(result).toEqual({ success: false, error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true })
    expect(rpcMock).not.toHaveBeenCalled()
  })
})
