'use client'

import { X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { AdminTheme } from '@/lib/admin-theme'
import type { AdminNavCounts } from '../admin-nav'
import { AdminGlobalSearch } from '../AdminGlobalSearch'
import { AdminNavList } from './nav-list'
import { AdminUserMenuContent } from './user-menu'

type AdminMoreSheetProps = {
  open: boolean
  onClose: () => void
  pathname: string
  counts: AdminNavCounts
  email: string | null
  theme: AdminTheme
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
const DISMISS_DISTANCE = 96

export function AdminMoreSheet({ open, onClose, pathname, counts, email, theme }: AdminMoreSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const dragStartRef = useRef<number | null>(null)
  const [filter, setFilter] = useState('')
  const [dragOffset, setDragOffset] = useState(0)

  useEffect(() => {
    if (!open) return
    returnFocusRef.current = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sheetRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !sheetRef.current) return
      const nodes = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      returnFocusRef.current?.focus?.()
      setFilter('')
      setDragOffset(0)
    }
  }, [open, onClose])

  if (!open) return null

  const onHandleDown = (event: ReactPointerEvent) => {
    dragStartRef.current = event.clientY
    ;(event.target as Element).setPointerCapture?.(event.pointerId)
  }
  const onHandleMove = (event: ReactPointerEvent) => {
    if (dragStartRef.current === null) return
    setDragOffset(Math.max(0, event.clientY - dragStartRef.current))
  }
  const onHandleUp = () => {
    if (dragOffset > DISMISS_DISTANCE) onClose()
    else setDragOffset(0)
    dragStartRef.current = null
  }

  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <button
        type="button"
        aria-label="Cerrar menú"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-black/50 animate-adm-fade"
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Todas las secciones"
        style={dragOffset ? { transform: `translateY(${dragOffset}px)` } : undefined}
        className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-2xl border-t border-adm-line-strong bg-adm-surface pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_30px_rgb(0_0_0/0.18)] animate-adm-sheet"
      >
        <div
          className="flex shrink-0 touch-none justify-center pb-1 pt-2.5"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
          data-testid="admin-more-handle"
        >
          <span aria-hidden className="h-1 w-9 rounded-full bg-adm-line-strong" />
        </div>
        <div className="flex shrink-0 items-center justify-between px-4 pb-3">
          <p className="text-[15px] font-semibold text-adm-fg">Todas las secciones</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            data-autofocus
            className="inline-flex size-10 items-center justify-center rounded-[6px] text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="shrink-0 px-4 pb-3">
          <AdminGlobalSearch onQueryChange={setFilter} onSubmitted={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          <AdminNavList pathname={pathname} counts={counts} filter={filter} size="touch" onNavigate={onClose} />
          <div className="mt-4 rounded-xl border border-adm-line p-1.5">
            <AdminUserMenuContent email={email} theme={theme} />
          </div>
        </div>
      </div>
    </div>
  )
}
