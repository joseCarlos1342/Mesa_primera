'use client'

import { useEffect, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

export function usePinVisibility(id: string, label: string, disabled = false) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!visible) return
    const hide = () => setVisible(false)
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', hide)
    document.addEventListener('submit', hide, true)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('submit', hide, true)
    }
  }, [visible])

  const Icon = visible ? EyeOff : Eye
  const action = visible ? 'Ocultar' : 'Mostrar'
  const toggle = (
    <button
      type="button"
      aria-label={`${action} ${label}`}
      aria-controls={id}
      disabled={disabled}
      onClick={() => setVisible(current => !current)}
      className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-base font-semibold text-brand-gold-light hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-gold disabled:opacity-60"
    >
      <Icon className="size-5" aria-hidden="true" />
      {action}
    </button>
  )
  return { type: visible ? 'text' : 'password', toggle, hide: () => setVisible(false) }
}
