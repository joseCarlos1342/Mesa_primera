/**
 * AppLockProvider — Reduced-sensitivity biometric lock policy tests.
 *
 * New policy:
 *  - Do NOT lock on page reload if session was already validated.
 *  - Do NOT lock on visibilitychange (background → foreground).
 *  - DO lock on cold open (new browser session, no sessionStorage marker).
 *  - DO lock after 30 min inactivity in foreground.
 *  - Clearing / disabling cleans up all state.
 *  - After successful auth redirect, do NOT prompt immediately.
 */

import { render, screen, act } from '@testing-library/react'

// ─── Mocks ──────────────────────────────────────────────────────────────────

// Mock PwaLockScreen so we can detect when it renders
jest.mock('@/components/pwa-lock-screen', () => ({
  PwaLockScreen: ({ onUnlock }: { onUnlock: () => Promise<boolean> }) => (
    <div data-testid="lock-screen">
      <button data-testid="unlock-btn" onClick={() => onUnlock()}>
        Unlock
      </button>
    </div>
  ),
}))

// ─── Helpers ────────────────────────────────────────────────────────────────

// We need to control what isPlatformAuthenticatorAvailable returns
let platformAuthAvailable = true

beforeAll(() => {
  // Stub PublicKeyCredential
  Object.defineProperty(window, 'PublicKeyCredential', {
    value: {
      isUserVerifyingPlatformAuthenticatorAvailable: () =>
        Promise.resolve(platformAuthAvailable),
    },
    writable: true,
    configurable: true,
  })
})

beforeEach(() => {
  jest.useFakeTimers()
  localStorage.clear()
  sessionStorage.clear()
  platformAuthAvailable = true
  Object.defineProperty(window, 'PublicKeyCredential', {
    value: {
      isUserVerifyingPlatformAuthenticatorAvailable: () =>
        Promise.resolve(platformAuthAvailable),
    },
    writable: true,
    configurable: true,
  })
  // Reset document visibility
  Object.defineProperty(document, 'hidden', { value: false, writable: true, configurable: true })
  Object.defineProperty(document, 'visibilityState', {
    value: 'visible',
    writable: true,
    configurable: true,
  })
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

// Import AFTER mocks are set up
import { AppLockProvider, useAppLock } from '../AppLockProvider'

// A helper consumer to inspect the context
function LockStatus() {
  const { isEnabled, isLocked, isSupported } = useAppLock()
  return (
    <div>
      <span data-testid="enabled">{String(isEnabled)}</span>
      <span data-testid="locked">{String(isLocked)}</span>
      <span data-testid="supported">{String(isSupported)}</span>
    </div>
  )
}

function renderProvider() {
  return render(
    <AppLockProvider userId="test-user">
      <LockStatus />
    </AppLockProvider>,
  )
}

function ControlConsumer() {
  const { enroll } = useAppLock()
  return <button data-testid="enroll-btn" onClick={() => void enroll()}>Enroll</button>
}

function DefaultControlConsumer() {
  const { isEnabled, isLocked, isSupported, enroll, disable } = useAppLock()
  return (
    <div>
      <span data-testid="default-enabled">{String(isEnabled)}</span>
      <span data-testid="default-locked">{String(isLocked)}</span>
      <span data-testid="default-supported">{String(isSupported)}</span>
      <button data-testid="default-enroll" onClick={() => void enroll()}>Default enroll</button>
      <button data-testid="default-disable" onClick={disable}>Default disable</button>
    </div>
  )
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('AppLockProvider — new reduced-sensitivity policy', () => {
  it('expone valores y callbacks default fuera del provider', async () => {
    render(<DefaultControlConsumer />)

    expect(screen.getByTestId('default-enabled').textContent).toBe('false')
    expect(screen.getByTestId('default-locked').textContent).toBe('false')
    expect(screen.getByTestId('default-supported').textContent).toBe('false')

    await act(async () => {
      screen.getByTestId('default-enroll').click()
      screen.getByTestId('default-disable').click()
    })

    expect(screen.getByTestId('default-enabled').textContent).toBe('false')
  })

  describe('Cold open (new session)', () => {
    it('should lock on cold open when biometric lock is enabled and no session marker exists', async () => {
      // Simulate: lock enabled in localStorage, but sessionStorage is empty (new session)
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')

      await act(async () => {
        renderProvider()
      })

      // Should show the lock screen
      expect(screen.getByTestId('lock-screen')).toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('true')
    })

    it('should NOT lock on cold open when biometric lock is disabled', async () => {
      // localStorage has no lock enabled
      await act(async () => {
        renderProvider()
      })

      expect(screen.queryByTestId('lock-screen')).not.toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('false')
    })

    it('marks provider as unsupported when platform authenticator is unavailable', async () => {
      platformAuthAvailable = false

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('supported').textContent).toBe('false')
    })
  })

  describe('Page reload (same session)', () => {
    it('should NOT lock on reload if session was already validated', async () => {
      // Simulate: lock enabled AND session already validated
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'test-user')

      await act(async () => {
        renderProvider()
      })

      // Should NOT show the lock screen after reload
      expect(screen.queryByTestId('lock-screen')).not.toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('false')
    })
  })

  describe('Visibility change (background → foreground)', () => {
    it('should NOT lock when returning from background', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'test-user')

      await act(async () => {
        renderProvider()
      })

      // Simulate going to background
      await act(async () => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true })
        Object.defineProperty(document, 'visibilityState', {
          value: 'hidden',
          configurable: true,
        })
        document.dispatchEvent(new Event('visibilitychange'))
      })

      // Simulate coming back to foreground
      await act(async () => {
        Object.defineProperty(document, 'hidden', { value: false, configurable: true })
        Object.defineProperty(document, 'visibilityState', {
          value: 'visible',
          configurable: true,
        })
        document.dispatchEvent(new Event('visibilitychange'))
      })

      // Should NOT be locked
      expect(screen.queryByTestId('lock-screen')).not.toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('false')
    })
  })

  describe('Inactivity (30 min in foreground)', () => {
    it('should lock after 30 minutes of inactivity', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'test-user')

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('locked').textContent).toBe('false')

      // Fast-forward 30 minutes
      await act(async () => {
        jest.advanceTimersByTime(30 * 60 * 1000)
      })

      expect(screen.getByTestId('locked').textContent).toBe('true')
      expect(screen.getByTestId('lock-screen')).toBeInTheDocument()
    })

    it('should NOT lock if user interacts within the 30-minute window', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'test-user')

      await act(async () => {
        renderProvider()
      })

      // Wait 20 minutes, then interact
      await act(async () => {
        jest.advanceTimersByTime(20 * 60 * 1000)
      })

      await act(async () => {
        document.dispatchEvent(new Event('pointerdown'))
      })

      // Wait another 20 minutes (total 40 but only 20 since last interaction)
      await act(async () => {
        jest.advanceTimersByTime(20 * 60 * 1000)
      })

      expect(screen.getByTestId('locked').textContent).toBe('false')

      // Wait the remaining 10 minutes to hit 30 min from last interaction
      await act(async () => {
        jest.advanceTimersByTime(10 * 60 * 1000)
      })

      expect(screen.getByTestId('locked').textContent).toBe('true')
    })
  })

  describe('Auth bypass', () => {
    it('should NOT lock immediately after auth redirect (bypass cookie consumed)', async () => {
      // Simulate: lock is enabled AND there's a fresh auth bypass marker
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      // No session_validated yet, but there IS a bypass cookie
      // The provider should detect the cookie/marker from auth, consume it, and skip the lock
      sessionStorage.setItem('mesa_primera_auth_bypass', 'true')

      await act(async () => {
        renderProvider()
      })

      // Should NOT show lock even though it's a "cold" sessionStorage scenario
      expect(screen.queryByTestId('lock-screen')).not.toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('false')

      // The bypass should have been consumed (one-time use)
      expect(sessionStorage.getItem('mesa_primera_auth_bypass')).toBeNull()
    })
  })

  describe('Disable', () => {
    it('should clear all lock state including session marker when disabled', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'test-user')

      let disableFn: (() => void) | null = null

      function DisableConsumer() {
        const { disable } = useAppLock()
        disableFn = disable
        return null
      }

      await act(async () => {
        render(
          <AppLockProvider userId="test-user">
            <LockStatus />
            <DisableConsumer />
          </AppLockProvider>,
        )
      })

      // Disable lock
      await act(async () => {
        disableFn!()
      })

      expect(screen.getByTestId('enabled').textContent).toBe('false')
      expect(screen.getByTestId('locked').textContent).toBe('false')
      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBeNull()
      expect(sessionStorage.getItem('mesa_primera_session_validated')).toBeNull()
    })
  })

  describe('Enroll and unlock', () => {
    beforeEach(() => {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: {
          getRandomValues: (array: Uint8Array) => array.fill(1),
          randomUUID: () => 'uuid-123',
        },
      })
    })

    it('persiste únicamente la credencial de bloqueo local', async () => {
      const rawId = Uint8Array.from([1, 2, 3]).buffer
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          create: jest.fn().mockResolvedValue({ rawId }),
        },
      })

      await act(async () => {
        render(
          <AppLockProvider userId="test-user">
            <LockStatus />
            <ControlConsumer />
          </AppLockProvider>,
        )
      })

      await act(async () => {
        screen.getByTestId('enroll-btn').click()
      })

      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBe('true')
      expect(localStorage.getItem('mesa_primera_lock_credential_id:test-user')).toBe('AQID')
      expect(screen.getByTestId('enabled').textContent).toBe('true')
    })

    it('no habilita el lock si la verificación local falla', async () => {
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          create: jest.fn().mockResolvedValue(null),
        },
      })

      await act(async () => {
        render(
          <AppLockProvider userId="test-user">
            <LockStatus />
            <ControlConsumer />
          </AppLockProvider>,
        )
      })

      await act(async () => {
        screen.getByTestId('enroll-btn').click()
      })

      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBeNull()
      expect(screen.getByTestId('enabled').textContent).toBe('false')
    })

    it('desbloquea la app cuando requestDeviceVerification devuelve credencial', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      localStorage.setItem('mesa_primera_lock_credential_id', 'CQ==')
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          get: jest.fn().mockResolvedValue({ rawId: Uint8Array.from([9]).buffer }),
        },
      })

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('lock-screen')).toBeInTheDocument()

      await act(async () => {
        screen.getByTestId('unlock-btn').click()
      })

      expect(navigator.credentials.get).toHaveBeenCalledWith({
        publicKey: expect.objectContaining({
          userVerification: 'required',
          allowCredentials: [{ type: 'public-key', id: new Uint8Array([9]), transports: ['internal'] }],
        }),
      })
      expect(screen.queryByTestId('lock-screen')).not.toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('false')
    })

    it('marca provider como no soportado cuando PublicKeyCredential no existe', async () => {
      const originalPKC = window.PublicKeyCredential
      Object.defineProperty(window, 'PublicKeyCredential', {
        value: undefined,
        writable: true,
        configurable: true,
      })

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('supported').textContent).toBe('false')

      Object.defineProperty(window, 'PublicKeyCredential', {
        value: originalPKC,
        writable: true,
        configurable: true,
      })
    })

    it('marca provider como no soportado cuando isUserVerifyingPlatformAuthenticatorAvailable lanza error', async () => {
      Object.defineProperty(window, 'PublicKeyCredential', {
        value: {
          isUserVerifyingPlatformAuthenticatorAvailable: () =>
            Promise.reject(new Error('not supported')),
        },
        writable: true,
        configurable: true,
      })

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('supported').textContent).toBe('false')
    })

    it('enroll falla cuando navigator.credentials.create lanza error', async () => {
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          create: jest.fn().mockRejectedValue(new Error('NotAllowedError')),
        },
      })

      await act(async () => {
        render(
          <AppLockProvider userId="test-user">
            <LockStatus />
            <ControlConsumer />
          </AppLockProvider>,
        )
      })

      await act(async () => {
        screen.getByTestId('enroll-btn').click()
      })

      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBeNull()
      expect(screen.getByTestId('enabled').textContent).toBe('false')
    })

    it('desbloqueo falla cuando requestDeviceVerification lanza error', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      localStorage.setItem('mesa_primera_lock_credential_id', 'CQ==')
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          get: jest.fn().mockRejectedValue(new Error('UserCancelled')),
        },
      })

      await act(async () => {
        renderProvider()
      })

      expect(screen.getByTestId('lock-screen')).toBeInTheDocument()

      await act(async () => {
        screen.getByTestId('unlock-btn').click()
      })

      expect(screen.getByTestId('lock-screen')).toBeInTheDocument()
      expect(screen.getByTestId('locked').textContent).toBe('true')
    })

    it('permite entrar sin ofrecer credenciales si el navegador bloquea el almacenamiento', async () => {
      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError') })
      await act(async () => { renderProvider() })
      expect(screen.getByTestId('supported')).toHaveTextContent('false')
      expect(screen.getByTestId('enabled')).toHaveTextContent('false')
    })

    it('no reutiliza el desbloqueo de otra cuenta en la misma pestaña', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled:test-user', 'true')
      sessionStorage.setItem('mesa_primera_session_validated', 'otro-jugador')
      await act(async () => { renderProvider() })
      expect(screen.getByTestId('locked')).toHaveTextContent('true')
    })

    it('no pide desbloqueo al navegador si se perdió la credencial local', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled:test-user', 'true')
      const get = jest.fn()
      Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get } })
      await act(async () => { renderProvider() })
      await act(async () => { screen.getByTestId('unlock-btn').click() })
      expect(get).not.toHaveBeenCalled()
      expect(screen.getByTestId('locked')).toHaveTextContent('true')
    })

    it('no migra la preferencia de una cuenta desmontada durante la consulta del dispositivo', async () => {
      const supported = Promise.withResolvers<boolean>()
      jest.spyOn(PublicKeyCredential, 'isUserVerifyingPlatformAuthenticatorAvailable').mockReturnValue(supported.promise)
      localStorage.setItem('mesa_primera_app_lock_enabled', 'true')
      const view = renderProvider()
      view.unmount()
      await act(async () => supported.resolve(true))
      expect(localStorage.getItem('mesa_primera_app_lock_enabled')).toBe('true')
      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBeNull()
    })

    it('rechaza una credencial diferente a la inscrita', async () => {
      localStorage.setItem('mesa_primera_app_lock_enabled:test-user', 'true')
      localStorage.setItem('mesa_primera_lock_credential_id:test-user', 'CQ==')
      Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
        get: jest.fn().mockResolvedValue({ rawId: Uint8Array.from([7]).buffer }),
      } })
      await act(async () => { renderProvider() })
      await act(async () => { screen.getByTestId('unlock-btn').click() })
      expect(screen.getByTestId('locked')).toHaveTextContent('true')
    })

    it('evita dos altas biométricas simultáneas y libera el bloqueo al cancelar', async () => {
      const pending = Promise.withResolvers<null>()
      const create = jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(null)
      Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create } })
      await act(async () => { render(<AppLockProvider userId="test-user"><ControlConsumer /></AppLockProvider>) })
      const button = screen.getByTestId('enroll-btn')
      await act(async () => { button.click(); button.click() })
      expect(create).toHaveBeenCalledTimes(1)
      await act(async () => pending.resolve(null))
      await act(async () => button.click())
      expect(create).toHaveBeenCalledTimes(2)
    })

    it('enroll retorna error cuando falla la persistencia local inesperadamente', async () => {
      const unexpectedError = new Error('Unexpected error')
      const rawId = Uint8Array.from([1, 2, 3]).buffer
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          create: jest.fn().mockResolvedValue({ rawId }),
        },
      })

      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      const originalSetItem = Storage.prototype.setItem
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(this: Storage, key, value) {
        if (key === 'mesa_primera_app_lock_enabled:test-user') throw unexpectedError
        return originalSetItem.call(this, key, value)
      })

      await act(async () => {
        render(
          <AppLockProvider userId="test-user">
            <LockStatus />
            <ControlConsumer />
          </AppLockProvider>,
        )
      })

      await act(async () => {
        screen.getByTestId('enroll-btn').click()
      })

      expect(localStorage.getItem('mesa_primera_app_lock_enabled:test-user')).toBeNull()
      expect(screen.getByTestId('enabled').textContent).toBe('false')
      expect(consoleSpy).toHaveBeenCalledWith(
        '[AppLock] Unexpected enroll error:',
        unexpectedError,
      )

      consoleSpy.mockRestore()
    })
  })
})
