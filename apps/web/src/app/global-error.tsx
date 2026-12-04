'use client'

// Reemplaza al layout raíz cuando este falla: debe traer su propio documento y estilos.
import './globals.css'
import { PlayerErrorPanel } from '@/components/errors/PlayerErrorPanel'

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="es">
      <body className="antialiased">
        <title>Algo salió mal · Primera Riverada</title>
        <PlayerErrorPanel error={error} retry={retry} />
      </body>
    </html>
  )
}
