'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { CountBadge } from './badge'

export type SegmentedTab = { href: string; label: string; active: boolean; count?: number }

type SegmentedTabsProps = { tabs: SegmentedTab[]; label: string; className?: string }

/** Pestañas tipo enlace con scroll horizontal; la activa se mantiene a la vista. */
export function SegmentedTabs({ tabs, label, className }: SegmentedTabsProps) {
  const activeRef = useRef<HTMLAnchorElement>(null)

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [tabs])

  return (
    <nav aria-label={label} className={cn('-mx-4 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}>
      <ul className="flex w-max min-w-full gap-1 border-b border-adm-line">
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              ref={tab.active ? activeRef : undefined}
              href={tab.href}
              aria-current={tab.active ? 'page' : undefined}
              className={cn(
                'relative flex h-10 items-center gap-1.5 whitespace-nowrap px-2.5 text-[13px] font-medium transition-colors duration-150',
                tab.active ? 'text-adm-fg' : 'text-adm-fg-muted hover:text-adm-fg',
              )}
            >
              {tab.label}
              {tab.count ? <CountBadge count={tab.count} /> : null}
              {tab.active ? <span aria-hidden className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-adm-fg" /> : null}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
