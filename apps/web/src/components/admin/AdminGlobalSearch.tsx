'use client'

import { Search } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from 'react'
import { cn } from '@/lib/utils'

type AdminGlobalSearchProps = {
  /** Registra el atajo de teclado F o / para enfocar el campo (solo una instancia). */
  shortcut?: boolean
  autoFocus?: boolean
  onQueryChange?: (query: string) => void
  onSubmitted?: () => void
  className?: string
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/** Búsqueda global: envía a Consultas, que resuelve IDs, seeds y usuarios. */
export function AdminGlobalSearch({ shortcut = false, autoFocus = false, onQueryChange, onSubmitted, className }: AdminGlobalSearchProps) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [isPending, startTransition] = useTransition()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!shortcut) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return
      if (event.key === '/' || event.key.toLowerCase() === 'f') {
        event.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcut])

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault()
      const trimmed = query.trim()
      if (!trimmed) return
      startTransition(() => {
        router.push(`/admin/consultas?q=${encodeURIComponent(trimmed)}`)
      })
      onSubmitted?.()
    },
    [query, router, onSubmitted],
  )

  return (
    <form role="search" onSubmit={handleSubmit} className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-adm-fg-subtle" aria-hidden />
      <input
        ref={inputRef}
        type="search"
        value={query}
        autoFocus={autoFocus}
        onChange={(event) => {
          setQuery(event.target.value)
          onQueryChange?.(event.target.value)
        }}
        placeholder="Buscar ID, seed, usuario…"
        enterKeyHint="search"
        aria-label="Búsqueda global admin"
        aria-busy={isPending || undefined}
        className="h-10 w-full rounded-[6px] border border-adm-line-strong bg-adm-surface pl-8 pr-9 text-sm text-adm-fg placeholder:text-adm-fg-subtle transition-colors hover:border-adm-fg-subtle focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 lg:h-9 [&::-webkit-search-cancel-button]:hidden"
      />
      {shortcut ? (
        <kbd className="pointer-events-none absolute right-2 top-1/2 hidden h-5 min-w-5 -translate-y-1/2 items-center justify-center rounded border border-adm-line-strong bg-adm-surface-2 px-1 font-mono text-[11px] text-adm-fg-muted lg:inline-flex">
          F
        </kbd>
      ) : null}
      <button type="submit" className="sr-only" disabled={isPending || !query.trim()}>
        Buscar
      </button>
    </form>
  )
}
