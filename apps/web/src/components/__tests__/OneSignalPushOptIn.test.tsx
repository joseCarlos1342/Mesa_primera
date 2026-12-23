import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { logoutOneSignalUser, OneSignalPushOptIn } from '../OneSignalPushOptIn'

type MockOneSignal = {
  init: jest.Mock<Promise<void>, [Record<string, unknown>]>
  login: jest.Mock<Promise<void>, [string]>
  logout: jest.Mock<Promise<void>, []>
  Notifications: {
    isPushSupported: jest.Mock<boolean, []>
    permissionNative: NotificationPermission
    requestPermission: jest.Mock<Promise<void>, []>
  }
  User: {
    PushSubscription: {
      optedIn: boolean
      id: string | null
      addEventListener: jest.Mock<void, ['change', () => void]>
      removeEventListener: jest.Mock<void, ['change', () => void]>
      optIn: jest.Mock<Promise<void>, []>
    }
  }
}

function createClient({ supported = true, permission = 'default' as NotificationPermission } = {}): MockOneSignal {
  return {
    init: jest.fn().mockResolvedValue(undefined),
    login: jest.fn().mockResolvedValue(undefined),
    logout: jest.fn().mockResolvedValue(undefined),
    Notifications: {
      isPushSupported: jest.fn().mockReturnValue(supported),
      permissionNative: permission,
      requestPermission: jest.fn().mockResolvedValue(undefined),
    },
    User: {
      PushSubscription: {
        optedIn: false,
        id: null,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        optIn: jest.fn().mockResolvedValue(undefined),
      },
    },
  }
}

function renderWithAppId(userId = 'player-1', compact = false) {
  process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = ' app-id-123 '
  return render(<OneSignalPushOptIn userId={userId} compact={compact} />)
}

async function initialize(client: MockOneSignal) {
  const callback = window.OneSignalDeferred?.at(-1)
  if (!callback) throw new Error('OneSignalDeferred no registró el inicializador')
  await act(async () => {
    await callback(client)
  })
}

describe('OneSignalPushOptIn', () => {
  const originalAppId = process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    delete window.OneSignalDeferred
    document.querySelectorAll('script[data-onesignal-sdk]').forEach((script) => script.remove())
  })

  afterEach(async () => {
    jest.useRealTimers()
    delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    await logoutOneSignalUser()
    if (originalAppId === undefined) delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    else process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = originalAppId
    delete window.OneSignalDeferred
    document.querySelectorAll('script[data-onesignal-sdk]').forEach((script) => script.remove())
  })

  it('conserva la clase del SDK al volver a entrar sin invocarla como función de React', async () => {
    const sdk = Object.assign(class OneSignal {}, createClient())
    const first = renderWithAppId()
    await initialize(sdk)
    expect(screen.getByRole('button', { name: /activar notificaciones/i })).toBeEnabled()
    first.unmount()
    await logoutOneSignalUser()

    renderWithAppId()
    await initialize(sdk)
    fireEvent.click(screen.getByRole('button', { name: /activar notificaciones/i }))
    await waitFor(() => expect(sdk.Notifications.requestPermission).toHaveBeenCalledTimes(1))
    expect(sdk.init).toHaveBeenCalledTimes(1)
    expect(sdk.login).toHaveBeenCalledTimes(2)
  })

  it('procesa el permiso recibido mientras carga el SDK', async () => {
    renderWithAppId()
    const client = createClient({ permission: 'granted' })
    act(() => { window.dispatchEvent(new CustomEvent('mesa:push-granted', { detail: 'player-1' })) })
    await initialize(client)
    await waitFor(() => expect(client.User.PushSubscription.optIn).toHaveBeenCalledTimes(1))
  })

  it('ignora el consentimiento de otra cuenta antes de completar el alta propia', async () => {
    renderWithAppId()
    const client = createClient({ permission: 'granted' })
    act(() => { window.dispatchEvent(new CustomEvent('mesa:push-granted', { detail: 'otra-cuenta' })) })
    await initialize(client)
    expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new CustomEvent('mesa:push-granted', { detail: 'player-1' })) })
    await waitFor(() => expect(client.User.PushSubscription.optIn).toHaveBeenCalledTimes(1))
    expect(client.Notifications.requestPermission).not.toHaveBeenCalled()
  })

  it('usa el ID configurado en ejecución y anuncia el error en el control administrativo', async () => {
    const client = createClient()
    const original = window.__MESA_PRIMERA_RUNTIME_ENV__
    try {
      window.__MESA_PRIMERA_RUNTIME_ENV__ = { ...original, NEXT_PUBLIC_ONESIGNAL_APP_ID: ' id-local ' }
      render(<OneSignalPushOptIn userId="moderador" appearance="admin" />)
      await initialize(client)
      expect(client.init).toHaveBeenCalledWith(expect.objectContaining({ appId: 'id-local' }))
      const button = screen.getByRole('button', { name: 'Activar notificaciones push' })
      expect(button).toHaveClass('text-adm-fg-muted')
      fireEvent.click(button)
      expect(await screen.findByRole('alert')).toHaveClass('sr-only')
      expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
    } finally {
      window.__MESA_PRIMERA_RUNTIME_ENV__ = original
    }
  })

  it('ignora tanto un SDK pendiente como un evento de suscripción tras desmontar', async () => {
    const client = createClient()
    const first = renderWithAppId()
    first.unmount()
    await initialize(client)
    expect(client.init).not.toHaveBeenCalled()
    const next = renderWithAppId()
    await initialize(client)
    const sub = client.User.PushSubscription
    const callback = sub.addEventListener.mock.calls[0][1]
    next.unmount()
    expect(sub.removeEventListener).toHaveBeenCalledWith('change', callback)
    const read = jest.spyOn(client.Notifications, 'isPushSupported')
    read.mockClear()
    Object.defineProperty(sub, 'optedIn', { get: () => { throw new Error('suscripción retirada') } })
    expect(callback).not.toThrow()
    expect(read).not.toHaveBeenCalled()
  })

  it('no registra un oyente si el login confirma después del desmontaje', async () => {
    const client = createClient()
    const pending = Promise.withResolvers<void>()
    client.login.mockReturnValueOnce(pending.promise)
    const view = renderWithAppId()
    const mounting = window.OneSignalDeferred!.at(-1)!(client)
    await waitFor(() => expect(client.login).toHaveBeenCalledWith('beta1:player-1'))
    view.unmount()
    pending.resolve()
    await mounting
    expect(client.User.PushSubscription.addEventListener).not.toHaveBeenCalled()
  })

  it.each(['resuelve', 'falla'])('descarta una activación de la cuenta anterior que %s tarde', async outcome => {
    const client = createClient({ permission: 'granted' })
    const pending = Promise.withResolvers<void>()
    client.User.PushSubscription.optIn.mockReturnValueOnce(pending.promise)
    const view = renderWithAppId()
    await initialize(client)
    fireEvent.click(screen.getByRole('button', { name: 'Activar notificaciones push' }))
    expect(client.User.PushSubscription.optIn).toHaveBeenCalledTimes(1)
    view.rerender(<OneSignalPushOptIn userId="otra" />)
    await initialize(client)
    await act(async () => {
      if (outcome === 'resuelve') pending.resolve()
      else pending.reject(new Error('red'))
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Activar notificaciones push' })).toBeEnabled()
  })

  it('no vuelve a pedir permisos desde un botón que queda montado al cerrar sesión', async () => {
    const client = createClient()
    renderWithAppId()
    await initialize(client)
    const button = screen.getByRole('button', { name: 'Activar notificaciones push' })
    await logoutOneSignalUser()
    fireEvent.click(button)
    expect(client.Notifications.requestPermission).not.toHaveBeenCalled()
  })

  it('no activa el permiso solicitado por una cuenta sustituida', async () => {
    const client = createClient()
    const permission = Promise.withResolvers<void>()
    client.Notifications.requestPermission.mockReturnValueOnce(permission.promise)
    const view = renderWithAppId()
    await initialize(client)
    fireEvent.click(screen.getByRole('button', { name: 'Activar notificaciones push' }))
    view.rerender(<OneSignalPushOptIn userId="otra" />)
    await initialize(client)
    client.Notifications.permissionNative = 'granted'
    await act(async () => permission.resolve())
    expect(client.login).toHaveBeenLastCalledWith('beta1:otra')
    expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
  })

  it('no inicializa OneSignal sin usuario o app id', () => {
    const { rerender } = render(<OneSignalPushOptIn userId="" />)
    expect(window.OneSignalDeferred).toBeUndefined()

    rerender(<OneSignalPushOptIn userId="player-1" />)
    expect(window.OneSignalDeferred).toBeUndefined()
  })

  it('registra el cliente, inicia sesión y añade el SDK una sola vez', async () => {
    const client = createClient({ supported: false })
    renderWithAppId()

    expect(window.OneSignalDeferred).toHaveLength(1)
    const script = document.querySelector('script[data-onesignal-sdk]')
    expect(script).toHaveAttribute('src', 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js')
    expect(client.init).not.toHaveBeenCalled()

    await initialize(client)

    expect(client.init).toHaveBeenCalledWith({
      appId: 'app-id-123',
      serviceWorkerPath: '/sw.js',
      serviceWorkerParam: { scope: '/' },
      promptOptions: { slidedown: { prompts: [{ type: 'push', autoPrompt: false }] } },
    })
    expect(client.login).toHaveBeenCalledWith('beta1:player-1')
    expect(screen.queryByRole('button', { name: /activar notificaciones/i })).not.toBeInTheDocument()
  })

  it('no duplica el script si el SDK ya está cargado', () => {
    const existingScript = document.createElement('script')
    existingScript.dataset.onesignalSdk = 'true'
    document.head.appendChild(existingScript)

    renderWithAppId()

    expect(document.querySelectorAll('script[data-onesignal-sdk]')).toHaveLength(1)
    expect(window.OneSignalDeferred).toHaveLength(1)
  })

  it('muestra el CTA compacto solo con push soportado y permiso pendiente', async () => {
    const client = createClient()
    renderWithAppId('player-1', true)
    await initialize(client)

    const button = await screen.findByRole('button', { name: 'Activar notificaciones push' })
    expect(button).toHaveClass('h-12')
    expect(button).not.toHaveTextContent('Activar avisos')
  })

  it('solicita permiso y activa la suscripción', async () => {
    const client = createClient()
    client.Notifications.requestPermission.mockImplementation(async () => {
      client.Notifications.permissionNative = 'granted'
    })
    client.User.PushSubscription.optIn.mockImplementation(async () => {
      client.User.PushSubscription.optedIn = true
      client.User.PushSubscription.id = 'subscription'
    })
    renderWithAppId()
    await initialize(client)

    fireEvent.click(await screen.findByRole('button', { name: 'Activar notificaciones push' }))

    await waitFor(() => expect(client.User.PushSubscription.optIn).toHaveBeenCalledTimes(1))
    expect(client.Notifications.requestPermission).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Activar notificaciones push' })).not.toBeInTheDocument()
  })

  it('con permiso concedido espera una suscripción real y escucha los cambios sin volver a pedir permiso', async () => {
    const client = createClient({ permission: 'granted' })
    const subscription = client.User.PushSubscription
    const { unmount } = renderWithAppId()
    await initialize(client)
    const button = screen.getByRole('button', { name: 'Activar notificaciones push' })
    expect(subscription.optIn).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(button).toBeEnabled())
    expect(subscription.optIn).toHaveBeenCalledTimes(1)
    expect(client.Notifications.requestPermission).not.toHaveBeenCalled()
    const change = subscription.addEventListener.mock.calls[0][1]
    subscription.optedIn = true
    act(change)
    expect(button).toBeInTheDocument()
    subscription.id = 'subscription'
    act(change)
    expect(button).not.toBeInTheDocument()
    subscription.optedIn = false
    act(change)
    expect(screen.getByRole('button', { name: 'Activar notificaciones push' })).toBeEnabled()
    unmount()
    expect(subscription.removeEventListener).toHaveBeenCalledWith('change', change)
  })

  it('no invoca optIn si el navegador resuelve la solicitud sin conceder permiso', async () => {
    const client = createClient()
    renderWithAppId()
    await initialize(client)
    fireEvent.click(screen.getByRole('button', { name: 'Activar notificaciones push' }))
    await screen.findByRole('alert')
    expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
  })

  it('mantiene el vínculo push al desmontar (navegar a mesa) y cambia de cuenta solo al cambiar userId', async () => {
    const client = createClient({ permission: 'granted' })
    const first = renderWithAppId('player-1')
    await initialize(client)
    first.unmount()
    expect(client.logout).not.toHaveBeenCalled()

    const sameUser = renderWithAppId('player-1')
    await initialize(client)
    expect(client.init).toHaveBeenCalledTimes(1)
    expect(client.login).toHaveBeenCalledTimes(1)
    sameUser.unmount()
    expect(client.logout).not.toHaveBeenCalled()

    const second = renderWithAppId('player-2')
    await initialize(client)
    expect(client.logout).toHaveBeenCalledTimes(1)
    expect(client.login).toHaveBeenLastCalledWith('beta1:player-2')
    second.unmount()
    expect(client.logout).toHaveBeenCalledTimes(1)
  })

  it('no bloquea el cierre de sesión cuando login() sigue pendiente y desvincula al resolverse', async () => {
    const client = createClient()
    let resolveLogin!: () => void
    client.login.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveLogin = resolve }))

    renderWithAppId('player-1')
    const initCallback = window.OneSignalDeferred?.at(-1)
    if (!initCallback) throw new Error('OneSignalDeferred no registró el inicializador')

    let initPromise!: Promise<void>
    act(() => {
      initPromise = Promise.resolve(initCallback(client))
    })
    await waitFor(() => expect(client.login).toHaveBeenCalledWith('beta1:player-1'))

    // El cierre de sesión resuelve inmediatamente sin esperar al login colgado.
    await expect(logoutOneSignalUser()).resolves.toBeUndefined()
    expect(client.logout).not.toHaveBeenCalled()

    // Cuando el login tardío finalmente resuelve, desvincula la cuenta para no dejar push ajeno.
    await act(async () => {
      resolveLogin()
      await initPromise
    })
    expect(client.logout).toHaveBeenCalledTimes(1)
  })

  it('desvincula el usuario actual al cerrar sesión', async () => {
    const client = createClient()
    renderWithAppId()
    await initialize(client)

    await logoutOneSignalUser()

    expect(client.logout).toHaveBeenCalledTimes(1)
  })

  it('no ofrece activar push por timeout y vuelve a cerrar un login que termina después del logout', async () => {
    jest.useFakeTimers()
    const client = createClient()
    const pending = Promise.withResolvers<void>()
    client.login.mockReturnValueOnce(pending.promise)
    renderWithAppId()
    await act(async () => {
      void window.OneSignalDeferred!.at(-1)!(client)
      await jest.advanceTimersByTimeAsync(10_001)
    })
    expect(screen.queryByRole('button')).toBeNull()
    expect(client.User.PushSubscription.addEventListener).not.toHaveBeenCalled()
    await logoutOneSignalUser()
    expect(client.logout).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve() })
    expect(client.logout).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each(['login', 'logout'] as const)('restaura la cuenta nueva tras un %s tardío', async operation => {
    jest.useFakeTimers()
    const client = createClient()
    const pending = Promise.withResolvers<void>()
    const view = renderWithAppId()
    client[operation].mockReturnValueOnce(pending.promise)
    await act(async () => {
      void window.OneSignalDeferred!.at(-1)!(client)
      await jest.advanceTimersByTimeAsync(0)
      if (operation === 'logout') void logoutOneSignalUser()
      await jest.advanceTimersByTimeAsync(10_001)
    })
    view.rerender(<OneSignalPushOptIn userId="player-2" />)
    await initialize(client)
    client.login.mockClear()
    await act(async () => { pending.resolve() })
    expect(client.login).toHaveBeenCalledWith('beta1:player-2')
  })

  it('tras recargar /play carga el SDK para desvincular sin login ni permisos aunque tarde', async () => {
    jest.useFakeTimers()
    process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = 'app-id-123'
    const client = createClient()
    const closing = logoutOneSignalUser()
    await jest.advanceTimersByTimeAsync(1_500)
    await closing
    expect(document.querySelector('script[data-onesignal-sdk]')).not.toBeNull()
    await initialize(client)
    expect(client.init).toHaveBeenCalledTimes(1)
    expect(client.logout).toHaveBeenCalledTimes(1)
    expect(client.login).not.toHaveBeenCalled()
    expect(client.Notifications.requestPermission).not.toHaveBeenCalled()
    expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
  })

  it('un cierre durante init impide que el montaje anterior vuelva a iniciar sesión', async () => {
    const client = createClient()
    const pending = Promise.withResolvers<void>()
    client.init.mockReturnValueOnce(pending.promise)
    renderWithAppId()
    const mounting = window.OneSignalDeferred!.at(-1)!(client)
    const closing = logoutOneSignalUser()
    pending.resolve()
    await act(async () => { await Promise.all([mounting, closing]) })
    expect(client.login).not.toHaveBeenCalled()
    expect(client.logout).toHaveBeenCalledTimes(1)
  })

  it('descarta un cierre de /play si el SDK llega después de entrar con otra cuenta', async () => {
    process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = 'app-id-123'
    const client = createClient()
    const closing = logoutOneSignalUser()
    const deferredClose = window.OneSignalDeferred!.at(-1)!
    renderWithAppId('player-2')
    await initialize(client)
    await deferredClose(client)
    await closing
    expect(client.logout).not.toHaveBeenCalled()
    expect(client.login).toHaveBeenCalledWith('beta1:player-2')
  })

  it('espera la confirmación real del login tardío si sigue siendo la cuenta deseada', async () => {
    jest.useFakeTimers()
    const client = createClient()
    const pending = Promise.withResolvers<void>()
    client.login.mockReturnValueOnce(pending.promise)
    renderWithAppId()
    await act(async () => {
      void window.OneSignalDeferred!.at(-1)!(client)
      await jest.advanceTimersByTimeAsync(10_001)
    })
    expect(screen.queryByRole('button')).toBeNull()
    await act(async () => { pending.resolve() })
    expect(screen.getByRole('button')).toBeEnabled()
    expect(client.login).toHaveBeenCalledTimes(1)
  })

  it('libera el estado ocupado aunque la activación falle', async () => {
    const client = createClient({ permission: 'granted' })
    client.User.PushSubscription.optIn.mockRejectedValue(new Error('push unavailable'))
    renderWithAppId()
    await initialize(client)

    const button = await screen.findByRole('button', { name: 'Activar notificaciones push' })
    fireEvent.click(button)

    await waitFor(() => expect(button).not.toBeDisabled())
    expect(screen.getByText('Activar avisos')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('No fue posible activar las notificaciones')

    client.User.PushSubscription.optIn.mockResolvedValueOnce(undefined)
    fireEvent.click(button)
    await waitFor(() => expect(client.User.PushSubscription.optIn).toHaveBeenCalledTimes(2))
    expect(client.Notifications.requestPermission).not.toHaveBeenCalled()
  })

  it('muestra el error y no intenta suscribirse si se rechaza el permiso', async () => {
    const client = createClient()
    client.Notifications.requestPermission.mockRejectedValue(new Error('permission denied'))
    renderWithAppId()
    await initialize(client)

    fireEvent.click(await screen.findByRole('button', { name: 'Activar notificaciones push' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No fue posible activar las notificaciones')
    expect(client.User.PushSubscription.optIn).not.toHaveBeenCalled()
  })

  it('ignora un fallo de inicialización sin renderizar un CTA falso', async () => {
    const client = createClient()
    client.init.mockRejectedValue(new Error('SDK unavailable'))
    renderWithAppId()

    await initialize(client)

    expect(screen.queryByRole('button', { name: /activar notificaciones/i })).not.toBeInTheDocument()
  })
})
