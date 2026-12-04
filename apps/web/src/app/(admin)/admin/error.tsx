'use client'

import Link from 'next/link'
import { useEffect } from 'react'
import { AlertTriangle } from 'lucide-react'
import { buttonClasses } from '@/components/admin/ui/button'
import { errorReference } from '@/lib/error-reference'

/** Error dentro del panel admin, con los tokens adm-* (DESIGN-admin). */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])
  const reference = errorReference(error)

  return (
    <div role="alert" className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center text-center">
      <span className="mb-4 flex size-10 items-center justify-center rounded-full border border-adm-danger/30 text-adm-danger">
        <AlertTriangle className="size-5" aria-hidden="true" />
      </span>
      <h1 className="text-sm font-semibold text-adm-fg">No se pudo cargar esta sección</h1>
      <p className="mt-1 text-sm text-adm-fg-muted">Reintenta. Si el problema continúa, revisa el log del servidor.</p>
      {reference && (
        <p className="mt-2 text-xs text-adm-fg-muted">
          Código de referencia: <span className="font-mono text-adm-fg">{reference}</span>
        </p>
      )}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={() => retry()} className={buttonClasses({ variant: 'primary' })}>
          Intentar de nuevo
        </button>
        <Link href="/admin" className={buttonClasses()}>
          Volver al panel
        </Link>
      </div>
    </div>
  )
}
