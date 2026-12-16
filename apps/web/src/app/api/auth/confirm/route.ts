import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'

const destinations = new Set(['/login/admin', '/login/admin/password', '/admin', '/admin/security'])

// La cookie se emitió para el host del navegador. Next puede normalizar la IP a localhost.
function redirectWithinOrigin(location: string) {
  return new NextResponse(null, { status: 307, headers: { Location: location } })
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const tokenHash = params.get('token_hash')
  const type = params.get('type')
  const next = params.get('next') ?? ''

  if (tokenHash && (type === 'recovery' || type === 'email_change')) {
    const supabase = await createClient()
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    if (!error) {
      return redirectWithinOrigin(destinations.has(next) ? next : '/login/admin')
    }
  }

  return redirectWithinOrigin('/login/admin/recovery?error=invalid_or_expired_link')
}
