'use client'

import { Menu } from 'lucide-react'
import Link from 'next/link'
import { ADMIN_NAV, ADMIN_TABS, isTabActive, sumCounts, type AdminNavCounts } from '../admin-nav'
import { cn } from '@/lib/utils'

type AdminTabBarProps = {
  pathname: string
  counts: AdminNavCounts
  moreOpen: boolean
  onOpenMore: () => void
}

function tabCount(tab: (typeof ADMIN_TABS)[number], counts: AdminNavCounts) {
  if (tab.groupId) {
    const group = ADMIN_NAV.find((candidate) => candidate.id === tab.groupId)
    return sumCounts(counts, group?.items.map((item) => item.count) ?? [])
  }
  return tab.count ? counts[tab.count] ?? 0 : 0
}

const tabClass =
  'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors duration-150'

export function AdminTabBar({ pathname, counts, moreOpen, onOpenMore }: AdminTabBarProps) {
  const anyTabActive = ADMIN_TABS.some((tab) => isTabActive(tab, pathname))

  return (
    <nav
      aria-label="Navegación principal"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-adm-line bg-adm-canvas pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <ul className="mx-auto flex max-w-lg">
        {ADMIN_TABS.map((tab) => {
          const active = !moreOpen && isTabActive(tab, pathname)
          const Icon = tab.icon
          const count = tabCount(tab, counts)
          return (
            <li key={tab.href} className="flex min-w-0 flex-1">
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(tabClass, active ? 'text-adm-fg' : 'text-adm-fg-subtle active:text-adm-fg')}
              >
                {active ? <span aria-hidden className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-adm-fg" /> : null}
                <span className="relative">
                  <Icon className="size-5" strokeWidth={active ? 2 : 1.75} aria-hidden />
                  {count > 0 ? (
                    <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-adm-danger px-1 font-mono text-[10px] font-medium leading-none text-white">
                      {count > 99 ? '99+' : count}
                      <span className="sr-only"> pendientes</span>
                    </span>
                  ) : null}
                </span>
                <span className="truncate">{tab.label}</span>
              </Link>
            </li>
          )
        })}
        <li className="flex min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpenMore}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            className={cn(tabClass, moreOpen || !anyTabActive ? 'text-adm-fg' : 'text-adm-fg-subtle active:text-adm-fg')}
          >
            {moreOpen || !anyTabActive ? <span aria-hidden className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-adm-fg" /> : null}
            <Menu className="size-5" strokeWidth={moreOpen || !anyTabActive ? 2 : 1.75} aria-hidden />
            <span>Más</span>
          </button>
        </li>
      </ul>
    </nav>
  )
}
