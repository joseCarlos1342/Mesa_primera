'use client'

import { LogOut } from 'lucide-react'
import { useState } from 'react'
import { signOut } from '@/app/(auth)/auth-actions'
import { logoutOneSignalUser } from '@/components/OneSignalPushOptIn'
import { clearSessionValidated } from '@/lib/app-lock-session'
import { cn } from '@/lib/utils'

/** Misma salida que SignOutButton (OneSignal, bloqueo de app, server action) con estilo admin. */
export function AdminSignOutButton({ className }: { className?: string }) {
  const [busy, setBusy] = useState(false)

  const handleClick = async () => {
    if (!window.confirm('¿Seguro que deseas cerrar sesión?')) return
    setBusy(true)
    await logoutOneSignalUser()
    clearSessionValidated()
    await signOut('/login/admin')
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={busy}
      className={cn(
        'flex h-10 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] font-medium text-adm-fg-muted transition-colors hover:bg-adm-hover hover:text-adm-danger disabled:opacity-50 lg:h-9',
        className,
      )}
    >
      <LogOut className="size-4" aria-hidden />
      {busy ? 'Cerrando sesión…' : 'Cerrar sesión'}
    </button>
  )
}
