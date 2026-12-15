'use client'

import { WifiOff } from 'lucide-react'
import { BugReport } from '@/components/player/bug-report'
import { playerButton } from '@/components/player/PlayerUI'

interface ReconnectOverlayProps {
  isVisible: boolean
  title?: string
  message?: string
  reference?: string
  playerId?: string
  checking?: boolean
  feedback?: string
  onCheck?: () => void
  onRetry?: () => void
  onExit?: () => void
}

export function ReconnectOverlay({
  isVisible, title = 'Conexión perdida', message = 'Intentando reconectar a la sala…',
  reference, playerId, checking, feedback, onCheck, onRetry, onExit,
}: ReconnectOverlayProps) {
  if (!isVisible) return null

  return (
    <main aria-labelledby="reconexion-titulo" className="fixed inset-0 z-[200] flex overflow-y-auto bg-surface-felt p-4 text-text-premium">
      <div className="m-auto flex w-full max-w-md flex-col items-center gap-4 rounded-card border border-border-gold bg-surface-wood p-6 text-center shadow-2xl landscape:gap-2 landscape:p-4">
        <WifiOff aria-hidden="true" className="size-10 text-brand-gold-light landscape:hidden" />
        <h1 id="reconexion-titulo" className="font-display text-3xl font-bold leading-tight">{title}</h1>
        <p role="status" className="text-lg leading-snug text-text-body-warm">{message}</p>
        {onCheck || onRetry ? (
          <>
            {reference && <p className="select-text break-all text-base text-brand-gold-light">Referencia de mesa · {reference}</p>}
            {feedback && <p role="status" className="text-base text-text-premium">{feedback}</p>}
            <button type="button" className={`${playerButton.primary} w-full`} onClick={onRetry ?? onCheck} disabled={checking}>
              {checking ? 'Consultando…' : onRetry ? 'Reintentar sincronización' : 'Consultar estado'}
            </button>
            <BugReport playerId={playerId} origin="Mesa" />
          </>
        ) : (
          <span className="text-lg font-semibold text-brand-gold-light motion-safe:animate-pulse">Restaurando sesión</span>
        )}
        {onExit && (
          <button type="button" className={`${playerButton.secondary} w-full`} onClick={onExit}>
            Volver a las mesas
          </button>
        )}
      </div>
    </main>
  )
}
