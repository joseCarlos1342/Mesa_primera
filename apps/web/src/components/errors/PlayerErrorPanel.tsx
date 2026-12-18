'use client'

import { useEffect } from 'react'
import { AlertCircle, RotateCcw } from 'lucide-react'
import { errorReference } from '@/lib/error-reference'

/** Aviso de error con la identidad visual del jugador (DESIGN-player). */
export function PlayerErrorPanel({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])
  const reference = errorReference(error)

  return (
    <main className="flex min-h-screen w-full items-center justify-center p-6" style={{ backgroundColor: '#120806' }}>
      <div
        role="alert"
        className="flex w-full max-w-md flex-col items-center rounded-xl border border-[#8b6b2e] bg-[#120806]/95 p-8 text-center shadow-[0_24px_60px_-16px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(240,170,105,0.28)]"
      >
        <span aria-hidden="true" className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[#e74c3c]/60 bg-[#2a0f0c] text-[#f08a7e]">
          <AlertCircle className="h-7 w-7" />
        </span>
        <h1 className="font-display text-[1.75rem] font-bold text-text-premium">Algo salió mal</h1>
        <p className="mt-2 text-lg leading-relaxed text-[#d9d3bf]">
          No pudimos mostrar esta pantalla. Tu saldo y tus partidas no se ven afectados.
        </p>
        {reference && (
          <p className="mt-3 text-sm text-[#bdb7a6]">
            Código de referencia: <span className="font-mono">{reference}</span>
          </p>
        )}
        <button
          type="button"
          onClick={() => retry()}
          className="mt-7 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-brand-gold px-6 text-lg font-bold text-[#0a0a0a] transition-colors hover:bg-brand-gold-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
        >
          <RotateCcw className="h-5 w-5" aria-hidden="true" />
          Intentar de nuevo
        </button>
        {/* Una navegación completa permite salir incluso si falló el enrutador de la app. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          href="/?portada=1"
          className="mt-3 inline-flex min-h-14 w-full items-center justify-center rounded-lg border border-brand-gold/40 px-6 text-lg font-bold text-brand-gold transition-colors hover:bg-brand-gold/10"
        >
          Volver al inicio
        </a>
      </div>
    </main>
  )
}
