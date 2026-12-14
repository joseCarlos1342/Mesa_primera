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
    await logoutOneSignalUser()
    if (originalAppId === undefined) delete process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID
    else process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID = originalAppId
    delete window.OneSignalDeferred
    document.querySelectorAll('script[data-onesignal-sdk]').forEach((script) => script.remove())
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
    })
    expect(client.login).toHaveBeenCalledWith('player-1')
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
    expect(client.login).toHaveBeenLastCalledWith('player-2')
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
    await waitFor(() => expect(client.login).toHaveBeenCalledWith('player-1'))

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
