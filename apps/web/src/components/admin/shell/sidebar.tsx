'use client'

import Link from 'next/link'
import type { AdminTheme } from '@/lib/admin-theme'
import type { AdminNavCounts } from '../admin-nav'
import { AdminGlobalSearch } from '../AdminGlobalSearch'
import { AdminNavList } from './nav-list'
import { AdminUserMenu } from './user-menu'

type AdminSidebarProps = { pathname: string; counts: AdminNavCounts; email: string | null; theme: AdminTheme }

export function AdminBrand() {
  return (
    <Link href="/admin" className="flex min-w-0 items-center gap-2 rounded-[6px] text-[14px] font-semibold text-adm-fg">
      <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-adm-inverse font-mono text-[11px] font-semibold text-adm-inverse-fg">
        4A
      </span>
      <span className="truncate">Mesa Primera</span>
      <span className="rounded-full border border-adm-line-strong px-1.5 py-px text-[11px] font-medium text-adm-fg-muted">Admin</span>
    </Link>
  )
}

export function AdminSidebar({ pathname, counts, email, theme }: AdminSidebarProps) {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-adm-line bg-adm-surface lg:flex">
      <div className="flex h-14 shrink-0 items-center px-4">
        <AdminBrand />
      </div>
      <div className="px-3 pb-3">
        <AdminGlobalSearch shortcut />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        <AdminNavList pathname={pathname} counts={counts} />
      </div>
      <div className="border-t border-adm-line p-3">
        <AdminUserMenu email={email} theme={theme} />
      </div>
    </aside>
  )
}
