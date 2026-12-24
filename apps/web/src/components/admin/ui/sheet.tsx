'use client'

import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

type AdminSheetProps = {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  /** Acciones fijas al pie (botón principal, cancelar...). */
  footer?: ReactNode
  size?: 'md' | 'lg'
  className?: string
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not(:disabled):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Panel modal del admin: hoja inferior en móvil, diálogo centrado desde 640px.
 * Se monta dentro de `.admin-layout` para heredar los tokens del tema activo.
 */
export function AdminSheet({ open, onClose, title, description, children, footer, size = 'md', className }: AdminSheetProps) {
  const titleId = useId()
  const descriptionId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setHost(document.querySelector<HTMLElement>('.admin-layout') ?? document.body)
  }, [])

  useEffect(() => {
    if (!open || !host) return
    const returnFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const first = panelRef.current?.querySelector<HTMLElement>('input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled)') ?? panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !panelRef.current) return
      const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (nodes.length === 0) return
      const firstNode = nodes[0]
      const lastNode = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === firstNode) {
        event.preventDefault()
        lastNode.focus()
      } else if (!event.shiftKey && document.activeElement === lastNode) {
        event.preventDefault()
        firstNode.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      returnFocus?.focus?.()
    }
  }, [open, host, onClose])

  if (!open || !host) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <button type="button" tabIndex={-1} aria-label="Cerrar" onClick={onClose} className="absolute inset-0 bg-black/50 animate-adm-fade" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className={cn(
          'relative flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-adm-line-strong bg-adm-surface shadow-[0_8px_30px_rgb(0_0_0/0.18)] animate-adm-sheet sm:max-h-[85dvh] sm:rounded-xl sm:animate-adm-pop',
          size === 'lg' ? 'sm:max-w-2xl' : 'sm:max-w-md',
          className,
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-adm-line px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[15px] font-semibold text-adm-fg">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-0.5 text-[13px] text-adm-fg-muted">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="-mr-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-[6px] text-adm-fg-muted hover:bg-adm-hover hover:text-adm-fg"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">{children}</div>
        {footer ? (
          <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-adm-line bg-adm-surface-2 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:px-5 sm:pb-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    host,
  )
}
