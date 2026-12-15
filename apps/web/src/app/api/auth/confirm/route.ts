import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'

const destinations = new Set(['/login/admin', '/login/admin/password', '/admin', '/admin/security'])

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const tokenHash = params.get('token_hash')
  const type = params.get('type')
  const next = params.get('next') ?? ''
  const target = request.nextUrl.clone()
  target.search = ''

  if (tokenHash && (type === 'recovery' || type === 'email_change')) {
    const supabase = await createClient()
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    if (!error) {
      target.pathname = destinations.has(next) ? next : '/login/admin'
      return NextResponse.redirect(target)
    }
  }

  target.pathname = '/login/admin/recovery'
  target.searchParams.set('error', 'invalid_or_expired_link')
  return NextResponse.redirect(target)
}
