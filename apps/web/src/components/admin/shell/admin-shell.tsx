'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { AdminTheme } from '@/lib/admin-theme'
import { findActive, isItemActive, type AdminNavCounts } from '../admin-nav'
import { SegmentedTabs } from '../ui/segmented-tabs'
import { AdminMoreSheet } from './more-sheet'
import { AdminSidebar } from './sidebar'
import { AdminTabBar } from './tab-bar'
import { AdminTopBar } from './top-bar'

type AdminShellProps = {
  children: ReactNode
  counts: AdminNavCounts
  email: string | null
  theme: AdminTheme
  /** Acciones globales de la barra superior (p. ej. avisos push). */
  topActions?: ReactNode
}

/** Subsecciones del grupo activo como pestañas en móvil (Finanzas, Operación...). */
function GroupTabs({ pathname, counts }: { pathname: string; counts: AdminNavCounts }) {
  const { group } = findActive(pathname)
  if (!group || group.items.length < 2) return null
  return (
    <div className="border-b border-adm-line bg-adm-canvas px-4 lg:hidden">
      <SegmentedTabs
        label={group.label}
        className="[&_ul]:border-b-0"
        tabs={group.items.map((item) => ({
          href: item.href,
          label: item.label,
          active: isItemActive(item, pathname),
          count: item.count ? counts[item.count] : undefined,
        }))}
      />
    </div>
  )
}

export function AdminShell({ children, counts, email, theme, topActions }: AdminShellProps) {
  const pathname = usePathname() ?? '/admin'
  const [moreOpen, setMoreOpen] = useState(false)
  const closeMore = useCallback(() => setMoreOpen(false), [])

  useEffect(() => {
    setMoreOpen(false)
  }, [pathname])

  return (
    <>
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-[6px] focus:bg-adm-inverse focus:px-3 focus:py-2 focus:text-[13px] focus:text-adm-inverse-fg"
      >
        Saltar al contenido
      </a>
      <AdminSidebar pathname={pathname} counts={counts} email={email} theme={theme} />
      <div className="flex min-h-dvh min-w-0 flex-col lg:pl-60">
        <AdminTopBar pathname={pathname} actions={topActions} />
        <GroupTabs pathname={pathname} counts={counts} />
        <main
          id="admin-main"
          className="mx-auto w-full min-w-0 max-w-[1200px] flex-1 px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-5 sm:px-6 lg:px-8 lg:pb-12 lg:pt-8"
        >
          {children}
        </main>
      </div>
      <AdminTabBar pathname={pathname} counts={counts} moreOpen={moreOpen} onOpenMore={() => setMoreOpen(true)} />
      <AdminMoreSheet open={moreOpen} onClose={closeMore} pathname={pathname} counts={counts} email={email} theme={theme} />
    </>
  )
}
