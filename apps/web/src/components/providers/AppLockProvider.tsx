'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { PwaLockScreen } from '@/components/pwa-lock-screen'
import {
  isSessionValidated,
  markSessionValidated,
  clearSessionValidated,
  consumeAuthBypass,
} from '@/lib/app-lock-session'

const APP_LOCK_KEY = 'mesa_primera_app_lock_enabled'
const CREDENTIAL_ID_KEY = 'mesa_primera_lock_credential_id'
const LAST_ACTIVE_KEY = 'mesa_primera_last_active'
const INACTIVITY_MS = 30 * 60 * 1000 // 30 minutes
const INTERACTION_EVENTS = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const

interface EnrollResult {
  ok: boolean
  error?: string
}

interface AppLockContextValue {
  isEnabled: boolean
  isLocked: boolean
  isSupported: boolean
  enroll: () => Promise<EnrollResult>
  disable: () => void
}

const AppLockContext = createContext<AppLockContextValue>({
  isEnabled: false,
  isLocked: false,
  isSupported: false,
  enroll: async () => ({ ok: false }),
  disable: () => {},
})

export const useAppLock = () => useContext(AppLockContext)

// ─── Helpers ────────────────────────────────────────────────────────────────

function bufferToBase64(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
}

async function isPlatformAuthenticatorAvailable(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !window.PublicKeyCredential ||
    typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function'
  ) {
    return false
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

/**
 * Enrollment: creates a new platform credential and returns its rawId (base64).
 * Only called once when enabling biometric lock.
 */
async function enrollCredential(): Promise<string | null> {
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: challenge.buffer as ArrayBuffer,
        rp: { name: 'Mesa Primera Lock', id: window.location.hostname },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'lock-check',
          displayName: 'Verificación',
        },
        pubKeyCredParams: [
          { alg: -7, type: 'public-key' },   // ES256
          { alg: -257, type: 'public-key' },  // RS256 (fallback for some Android devices)
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'discouraged',
        },
        timeout: 60000,
        excludeCredentials: [],
      },
    })) as PublicKeyCredential | null
    if (!credential) return null
    return bufferToBase64(credential.rawId)
  } catch {
    return null
  }
}

// Desbloqueo local de una sesión existente. La autenticación sigue a cargo de Supabase.
async function requestDeviceVerification(key: string): Promise<boolean> {
  try {
    const stored = localStorage.getItem(key)
    if (!stored) return false
    const id = Uint8Array.from(atob(stored), c => c.charCodeAt(0))
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: window.location.hostname,
        userVerification: 'required',
        allowCredentials: [{ type: 'public-key', id, transports: ['internal'] }],
        timeout: 60000,
      },
    }) as PublicKeyCredential | null
    return !!credential && bufferToBase64(credential.rawId) === stored
  } catch {
    return false
  }
}

function stampActivity() {
  localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()))
}

// ─── Provider ───────────────────────────────────────────────────────────────

export function AppLockProvider({
  userId,
  children,
}: {
  userId: string
  children: ReactNode
}) {
  const enabledKey = APP_LOCK_KEY + ':' + userId
  const credentialKey = CREDENTIAL_ID_KEY + ':' + userId
  const [isSupported, setIsSupported] = useState(false)
  const [isEnabled, setIsEnabled] = useState(false)
  const [isLocked, setIsLocked] = useState(false)
  const [ready, setReady] = useState(false)
  const inactivityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // El dispositivo solo puede tramitar una verificación biométrica a la vez.
  const isBiometricPromptActive = useRef(false)

  // ── Init: check support, lock only on cold open (no session marker) ──
  useEffect(() => {
    let cancelled = false
    isPlatformAuthenticatorAvailable().then((supported) => {
      if (cancelled) return
      let stored = false
      try {
        // Migrar el bloqueo anterior una sola vez en este navegador.
        if (userId && localStorage.getItem(APP_LOCK_KEY) === 'true') {
          const previous = localStorage.getItem(CREDENTIAL_ID_KEY)
          if (previous) localStorage.setItem(credentialKey, previous)
          localStorage.setItem(enabledKey, 'true')
          localStorage.removeItem(APP_LOCK_KEY)
          localStorage.removeItem(CREDENTIAL_ID_KEY)
        }
        stored = localStorage.getItem(enabledKey) === 'true'
      } catch {
        // Sin almacenamiento no se puede registrar una credencial persistente.
        setIsSupported(false)
        setReady(true)
        return
      }
      setIsSupported(supported)
      setIsEnabled(stored)

      const justSignedIn = consumeAuthBypass()
      if (stored && supported) {
        // Check for one-time auth bypass (set by login/register flows)
        if (justSignedIn) {
          // Just logged in — skip lock and mark session as validated
          markSessionValidated(userId)
          setIsLocked(false)
        } else if (isSessionValidated(userId)) {
          // Same session (reload / navigation) — already validated, don't lock
          setIsLocked(false)
        } else {
          // Cold open (new tab / app reopened after full close) — lock
          setIsLocked(true)
        }
      }
      setReady(true)
    })
    return () => { cancelled = true }
  }, [userId, credentialKey, enabledKey])

  // ── Visibility: stamp activity when going to background (no lock on return) ──
  useEffect(() => {
    if (!isEnabled) return

    function handleVisibility() {
      if (document.hidden) {
        stampActivity()
      }
      // Returning from background does NOT lock — only inactivity timer does
    }

    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [isEnabled])

  // ── Inactivity timer: lock after 30 min without interaction ──
  useEffect(() => {
    if (!isEnabled || isLocked) return

    function resetTimer() {
      stampActivity()
      if (inactivityTimer.current) clearTimeout(inactivityTimer.current)
      inactivityTimer.current = setTimeout(() => {
        clearSessionValidated()
        setIsLocked(true)
      }, INACTIVITY_MS)
    }

    // Start initial timer
    resetTimer()

    // Reset on any user interaction
    for (const evt of INTERACTION_EVENTS) {
      document.addEventListener(evt, resetTimer, { passive: true })
    }

    return () => {
      if (inactivityTimer.current) clearTimeout(inactivityTimer.current)
      for (const evt of INTERACTION_EVENTS) {
        document.removeEventListener(evt, resetTimer)
      }
    }
  }, [isEnabled, isLocked])

  // ── Enroll ──
  // IMPORTANT: Call navigator.credentials.create() IMMEDIATELY on user gesture.
  // Any async server call before it will consume the transient activation on mobile,
  // causing NotAllowedError.
  const enroll = useCallback(async (): Promise<EnrollResult> => {
    if (isBiometricPromptActive.current) return { ok: false, error: 'Ya hay una verificación en curso.' }
    let result: EnrollResult
    isBiometricPromptActive.current = true
    try {
      // Local biometric enrollment (preserves user gesture / transient activation)
      const credentialId = await enrollCredential()
      if (!credentialId) {
        return { ok: false, error: 'Tu dispositivo no completó la verificación biométrica.' }
      }

      // Activate lock immediately
      localStorage.setItem(credentialKey, credentialId)
      localStorage.setItem(enabledKey, 'true')
      stampActivity()
      markSessionValidated(userId)
      setIsEnabled(true)

      result = { ok: true }
    } catch (e) {
      console.error('[AppLock] Unexpected enroll error:', e)
      result = { ok: false, error: 'No se pudo guardar la preferencia de acceso.' }
    } finally {
      isBiometricPromptActive.current = false
    }
    return result
  }, [credentialKey, enabledKey, userId])

  // ── Disable ──
  const disable = useCallback(() => {
    localStorage.removeItem(enabledKey)
    localStorage.removeItem(credentialKey)
    localStorage.removeItem(LAST_ACTIVE_KEY)
    clearSessionValidated()
    if (inactivityTimer.current) clearTimeout(inactivityTimer.current)
    setIsEnabled(false)
    setIsLocked(false)
  }, [credentialKey, enabledKey])

  // ── Unlock ──
  const handleUnlock = useCallback(async () => {
    isBiometricPromptActive.current = true
    try {
      const ok = await requestDeviceVerification(credentialKey)
      if (ok) {
        stampActivity()
        markSessionValidated(userId)
        setIsLocked(false)
      }
      return ok
    } finally {
      isBiometricPromptActive.current = false
    }
  }, [credentialKey, userId])

  if (!ready) return null

  return (
    <AppLockContext.Provider value={{ isEnabled, isLocked, isSupported, enroll, disable }}>
      {isLocked && <PwaLockScreen onUnlock={handleUnlock} />}
      <div inert={isLocked} className="contents">{children}</div>
    </AppLockContext.Provider>
  )
}
