'use client'

import Link from 'next/link'
import { ADMIN_HOME, ADMIN_NAV, isItemActive, type AdminNavCounts, type AdminNavItem } from '../admin-nav'
import { CountBadge } from '../ui/badge'
import { cn } from '@/lib/utils'

function normalize(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

type NavListProps = {
  pathname: string
  counts: AdminNavCounts
  /** Filtra elementos por nombre (panel "Más"). */
  filter?: string
  size?: 'compact' | 'touch'
  onNavigate?: () => void
}

function NavLink({ item, pathname, counts, size, onNavigate }: { item: AdminNavItem } & Omit<NavListProps, 'filter'>) {
  const active = isItemActive(item, pathname)
  const Icon = item.icon
  const count = item.count ? counts[item.count] ?? 0 : 0
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group flex items-center gap-2.5 rounded-[6px] px-2 font-medium transition-colors duration-150',
        size === 'touch' ? 'h-11 text-[15px]' : 'h-8 text-[13px]',
        active ? 'bg-adm-hover text-adm-fg' : 'text-adm-fg-muted hover:bg-adm-hover/70 hover:text-adm-fg',
      )}
    >
      <Icon className={cn('size-4 shrink-0', active ? 'text-adm-fg' : 'text-adm-fg-subtle group-hover:text-adm-fg')} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      <CountBadge count={count} tone={item.count === 'alerts' ? 'danger' : 'neutral'} />
    </Link>
  )
}

export function AdminNavList({ pathname, counts, filter = '', size = 'compact', onNavigate }: NavListProps) {
  const term = normalize(filter.trim())
  const matches = (item: AdminNavItem) => !term || normalize(item.label).includes(term)
  const groups = ADMIN_NAV.map((group) => ({ ...group, items: group.items.filter(matches) })).filter(
    (group) => group.items.length > 0,
  )
  const showHome = matches(ADMIN_HOME)

  if (!showHome && groups.length === 0) {
    return <p className="px-2 py-6 text-center text-[13px] text-adm-fg-muted">Ninguna sección coincide con “{filter.trim()}”.</p>
  }

  return (
    <nav aria-label="Secciones del panel" className="space-y-1">
      {showHome ? (
        <ul>
          <li>
            <NavLink item={ADMIN_HOME} pathname={pathname} counts={counts} size={size} onNavigate={onNavigate} />
          </li>
        </ul>
      ) : null}
      {groups.map((group) => (
        <div key={group.id} className="border-t border-adm-line pt-3 first:border-t-0 first:pt-0 [&:not(:first-child)]:mt-3">
          <p className="mb-1 px-2 text-[12px] font-medium text-adm-fg-subtle">{group.label}</p>
          <ul className="space-y-px">
            {group.items.map((item) => (
              <li key={item.href}>
                <NavLink item={item} pathname={pathname} counts={counts} size={size} onNavigate={onNavigate} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}
