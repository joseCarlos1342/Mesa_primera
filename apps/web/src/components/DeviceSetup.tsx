'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Bell, Mic, Fingerprint } from 'lucide-react'
import { useAppLock } from '@/components/providers/AppLockProvider'
import { PlayerSheet } from '@/components/player/PlayerSheet'
import { playerButton } from '@/components/player/PlayerUI'
import { useGamePermissions } from '@/hooks/useGamePermissions'

const status = {
  granted: 'Permitido',
  pending: 'Sin activar',
  denied: 'Bloqueado',
  unavailable: 'No disponible',
}

export function DeviceSetup({ userId }: { userId: string }) {
  const path = usePathname()
  const dashboard = path === '/dashboard'
  const { isLocked } = useAppLock()
  const [android, setAndroid] = useState(false)
  const [installedApp, setInstalledApp] = useState(false)
  const [openedOn, setOpenedOn] = useState<string | null>(null)
  const open = openedOn !== null && openedOn === path
  const key = 'mesa.device-setup.v1.' + userId

  useEffect(() => {
    if (isLocked) return
    const native = /Android/i.test(navigator.userAgent)
    setAndroid(native)
    const show = () => {
      setOpenedOn(path)
      if (native) window.scrollTo({ top: 0, behavior: 'instant' })
    }
    const firstLaunch = () => {
      setInstalledApp(true)
      if (native) return
      try { if (localStorage.getItem(key)) return } catch { /* modo privado */ }
      show()
    }
    const installed = window.matchMedia?.('(display-mode: standalone)')?.matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone
    if (dashboard && installed) firstLaunch()
    window.addEventListener('appinstalled', firstLaunch)
    window.addEventListener('mesa:device-setup', show)
    return () => {
      window.removeEventListener('appinstalled', firstLaunch)
      window.removeEventListener('mesa:device-setup', show)
    }
  }, [key, dashboard, isLocked, path])

  function close() {
    try { localStorage.setItem(key, '1') } catch { /* permite continuar */ }
    setOpenedOn(null)
  }

  if (isLocked || (!open && !(dashboard && (android || installedApp)))) return null
  return <DeviceActions userId={userId} android={android} open={open} show={() => setOpenedOn(path)} close={close} />
}

function DeviceActions({ close, show, userId, android, open }: {
  close: () => void
  show: () => void
  userId: string
  android: boolean
  open: boolean
}) {
  const { notifications, microphone, requestAll } = useGamePermissions()
  const { isSupported, isEnabled, enroll } = useAppLock()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const askFor = [notifications === 'pending' && 'avisos', microphone === 'pending' && 'micrófono']
    .filter(Boolean).join(' y ')

  async function allow() {
    setBusy(true)
    try {
      await requestAll()
      if (notifications === 'pending' && window.Notification?.permission === 'granted') {
        window.dispatchEvent(new CustomEvent('mesa:push-granted', { detail: userId }))
      }
    } finally { setBusy(false) }
  }

  async function activateLock() {
    setBusy(true)
    setError('')
    try {
      const result = await enroll()
      if (!result.ok) setError(result.error || 'No se pudo activar el desbloqueo.')
    } finally { setBusy(false) }
  }

  const blocked = [notifications === 'denied' && 'Avisos', microphone === 'denied' && 'Micrófono']
    .filter(Boolean).join(' · ')
  if (android) {
    const offerLock = isSupported && !isEnabled
    if (!askFor && !blocked && !offerLock && !open) return null
    return (
      <section aria-label="Permisos del juego" className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-brass/60 pb-4">
        {askFor && <button type="button" className={playerButton.secondary} disabled={busy} onClick={allow}>
          {notifications === 'pending' ? <Bell aria-hidden size={19} /> : <Mic aria-hidden size={19} />}
          Activar {askFor}
        </button>}
        {offerLock && <button type="button" className="inline-flex min-h-12 items-center gap-2 font-semibold text-brand-gold-light"
          disabled={busy} onClick={activateLock}><Fingerprint aria-hidden size={19} />Activar huella</button>}
        {blocked && <p className="w-full text-base text-text-body-warm">{blocked}. Para permitir el acceso, abre los ajustes del sitio en el navegador y revisa Permisos.</p>}
        {open && !askFor && !blocked && <p role="status">Avisos · {status[notifications]}. Micrófono · {status[microphone]}.</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    )
  }
  if (!open) {
    return askFor || blocked ? (
      <button type="button" className="mb-4 min-h-12 font-semibold text-brand-gold-light underline" onClick={show}>
        Revisar permisos pendientes
      </button>
    ) : null
  }

  return (
    <PlayerSheet open onClose={close} title="Prepara tu dispositivo"
      description="Puedes cambiar estas opciones desde tu perfil."
      footer={<button type="button" className={playerButton.primary + ' w-full'} onClick={close}>Continuar al juego</button>}>
      <div className="space-y-4 text-base text-text-premium">
        <div aria-live="polite" className="space-y-4">
          <p><Bell aria-hidden className="mr-2 inline size-5 text-brand-gold-light" />
            Avisos de la mesa · <strong>{status[notifications]}</strong></p>
          <p><Mic aria-hidden className="mr-2 inline size-5 text-brand-gold-light" />
            Micrófono · <strong>{status[microphone]}</strong></p>
        </div>
        <p className="text-text-body-warm">El micrófono sirve para hablar y enviar reportes de voz. Al dar permiso queda apagado.</p>
        {(notifications === 'denied' || microphone === 'denied') &&
          <p>Para recuperar un permiso bloqueado, abre los ajustes del sitio en tu dispositivo.</p>}
        {askFor && <button type="button" className={playerButton.secondary + ' w-full'} disabled={busy} onClick={allow}>
          Activar {askFor}
        </button>}
        {isSupported && (
          <div className="space-y-3 border-t border-border-brass pt-4">
            <p>Al volver con tu sesión abierta, puedes desbloquear el juego con tu rostro, huella o el PIN del dispositivo.</p>
            {isEnabled ? <p role="status" className="text-brand-gold-light">Desbloqueo activado</p> : (
              <button type="button" className={playerButton.secondary + ' w-full'} disabled={busy} onClick={activateLock}>
                <Fingerprint aria-hidden className="size-5" /> Activar huella o Face ID
              </button>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        )}
      </div>
    </PlayerSheet>
  )
}
