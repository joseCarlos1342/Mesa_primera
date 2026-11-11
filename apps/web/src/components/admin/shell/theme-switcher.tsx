'use client'

import { Monitor, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { ADMIN_THEMES, serializeAdminThemeCookie, type AdminTheme } from '@/lib/admin-theme'
import { cn } from '@/lib/utils'

const OPTIONS: Record<AdminTheme, { label: string; icon: typeof Sun }> = {
  system: { label: 'Sistema', icon: Monitor },
  light: { label: 'Claro', icon: Sun },
  dark: { label: 'Oscuro', icon: Moon },
}

export function applyAdminTheme(theme: AdminTheme) {
  document.cookie = serializeAdminThemeCookie(theme)
  document.querySelectorAll<HTMLElement>('.admin-layout').forEach((node) => {
    node.dataset.theme = theme
  })
}

export function ThemeSwitcher({ initialTheme, className }: { initialTheme: AdminTheme; className?: string }) {
  const [theme, setTheme] = useState<AdminTheme>(initialTheme)

  return (
    <div role="radiogroup" aria-label="Tema" className={cn('inline-flex rounded-full border border-adm-line p-0.5', className)}>
      {ADMIN_THEMES.map((value) => {
        const { label, icon: Icon } = OPTIONS[value]
        const checked = theme === value
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={label}
            title={label}
            onClick={() => {
              setTheme(value)
              applyAdminTheme(value)
            }}
            className={cn(
              'inline-flex size-8 items-center justify-center rounded-full transition-colors duration-150 lg:size-7',
              checked ? 'bg-adm-hover text-adm-fg' : 'text-adm-fg-subtle hover:text-adm-fg',
            )}
          >
            <Icon className="size-3.5" aria-hidden />
          </button>
        )
      })}
    </div>
  )
}
