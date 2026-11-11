'use client'

import { ChevronLeft, ChevronRight, Megaphone } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { getBreadcrumbs } from '../admin-nav'
import { ButtonLink } from '../ui/button'
import { AdminBrand } from './sidebar'

type AdminTopBarProps = { pathname: string; actions?: ReactNode }

export function AdminTopBar({ pathname, actions }: AdminTopBarProps) {
  const { crumbs, title, backHref } = getBreadcrumbs(pathname)
  const showBroadcast = !pathname.startsWith('/admin/broadcast')

  return (
    <header className="sticky top-0 z-20 border-b border-adm-line bg-adm-canvas pt-[env(safe-area-inset-top)]">
      {/* Móvil: volver · título centrado · acciones */}
      <div className="grid h-[52px] grid-cols-[3rem_1fr_auto] items-center px-2 lg:hidden">
        <div className="flex">
          {backHref ? (
            <Link
              href={backHref}
              aria-label="Volver"
              className="inline-flex size-10 items-center justify-center rounded-[6px] text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg"
            >
              <ChevronLeft className="size-5" aria-hidden />
            </Link>
          ) : null}
        </div>
        <p className="truncate text-center text-[15px] font-semibold text-adm-fg">
          {pathname === '/admin' ? <span className="inline-flex justify-center"><AdminBrand /></span> : title}
        </p>
        <div className="flex min-w-[3rem] items-center justify-end">{actions}</div>
      </div>

      {/* Escritorio: migas · acciones */}
      <div className="hidden h-14 items-center justify-between gap-4 px-6 lg:flex">
        <nav aria-label="Migas de pan" className="min-w-0">
          <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <li>
              <Link href="/admin" className="text-adm-fg-muted hover:text-adm-fg">
                Inicio
              </Link>
            </li>
            {crumbs.map((crumb, index) => (
              <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1.5">
                <ChevronRight className="size-3.5 shrink-0 text-adm-fg-subtle" aria-hidden />
                {crumb.href ? (
                  <Link href={crumb.href} className="truncate text-adm-fg-muted hover:text-adm-fg">
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    aria-current={index === crumbs.length - 1 ? 'page' : undefined}
                    className={index === crumbs.length - 1 ? 'truncate font-medium text-adm-fg' : 'truncate text-adm-fg-muted'}
                  >
                    {crumb.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
        <div className="flex items-center gap-1.5">
          {actions}
          {showBroadcast ? (
            <ButtonLink href="/admin/broadcast" size="sm" variant="secondary" icon={<Megaphone aria-hidden />}>
              Broadcast
            </ButtonLink>
          ) : null}
        </div>
      </div>
    </header>
  )
}
