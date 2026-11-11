'use client'

import { ChevronsUpDown } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { AdminTheme } from '@/lib/admin-theme'
import { AdminSignOutButton } from './sign-out-button'
import { ThemeSwitcher } from './theme-switcher'

type AdminUserMenuProps = { email: string | null; theme: AdminTheme }

function initials(email: string | null) {
  return (email ?? 'A').slice(0, 2).toUpperCase()
}

export function AdminAvatar({ email }: { email: string | null }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-adm-line-strong bg-adm-surface-2 text-[10px] font-semibold text-adm-fg-muted"
    >
      {initials(email)}
    </span>
  )
}

/** Contenido común del menú (también usado en el panel "Más" del móvil). */
export function AdminUserMenuContent({ email, theme }: AdminUserMenuProps) {
  return (
    <div className="space-y-1">
      <div className="px-2 pb-2 pt-1">
        <p className="text-[13px] font-medium text-adm-fg">Administrador</p>
        <p className="truncate text-[12px] text-adm-fg-muted">{email ?? 'Sesión admin'}</p>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-adm-line px-2 py-2">
        <span className="text-[13px] text-adm-fg-muted">Tema</span>
        <ThemeSwitcher initialTheme={theme} />
      </div>
      <div className="border-t border-adm-line pt-1">
        <AdminSignOutButton />
      </div>
    </div>
  )
}

export function AdminUserMenu({ email, theme }: AdminUserMenuProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      {open ? (
        <div
          id={menuId}
          role="dialog"
          aria-label="Cuenta"
          className="absolute bottom-full left-0 right-0 mb-2 rounded-xl border border-adm-line-strong bg-adm-surface p-1.5 shadow-[0_8px_30px_rgb(0_0_0/0.12)] animate-adm-pop"
        >
          <AdminUserMenuContent email={email} theme={theme} />
        </div>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        className="flex h-10 w-full items-center gap-2.5 rounded-[6px] px-2 text-left text-[13px] font-medium text-adm-fg transition-colors hover:bg-adm-hover"
      >
        <AdminAvatar email={email} />
        <span className="min-w-0 flex-1 truncate">{email ?? 'Administrador'}</span>
        <ChevronsUpDown className="size-4 shrink-0 text-adm-fg-subtle" aria-hidden />
      </button>
    </div>
  )
}
