import { renderHook } from '@testing-library/react'

import { useNotificationSocket } from '../useNotificationSocket'
import { io } from 'socket.io-client'
import { createClient } from '@/utils/supabase/client'

jest.mock('@/utils/supabase/client', () => ({ createClient: jest.fn() }))

jest.mock('socket.io-client', () => ({
  io: jest.fn(),
}))

const onMock = jest.fn()
const emitMock = jest.fn()
const disconnectMock = jest.fn()
const unsubscribe = jest.fn()
const onAuthStateChange = jest.fn()
function session(userId: string, access_token = 'token-a') {
  return { user: { id: userId }, access_token }
}
function authChange(event: string, value: ReturnType<typeof session> | null) {
  onAuthStateChange.mock.calls[0][0](event, value)
}
const mockIo = io as jest.MockedFunction<typeof io>

describe('useNotificationSocket', () => {
  const originalUrl = process.env.NEXT_PUBLIC_SOCKET_URL
  afterEach(() => {
    Reflect.deleteProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__')
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SOCKET_URL
    else process.env.NEXT_PUBLIC_SOCKET_URL = originalUrl
  })
  beforeEach(() => {
    jest.clearAllMocks()
    onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe } } })
    ;(createClient as jest.Mock).mockReturnValue({ auth: { onAuthStateChange } })
    mockIo.mockReturnValue({
      on: onMock,
      emit: emitMock,
      disconnect: disconnectMock,
      removeAllListeners: jest.fn(),
    } as never)
  })

  it.each(['url inválida', 'https://usuario@socket.test', 'https://socket.test/?q=1', 'https://socket.test/#sala'])(
    'descarta el destino %s antes de suscribirse a la sesión',
    url => {
      Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
        configurable: true, value: { NEXT_PUBLIC_SOCKET_URL: url },
      })
      renderHook(() => useNotificationSocket('usuario'))
      expect(onAuthStateChange).not.toHaveBeenCalled()
      expect(mockIo).not.toHaveBeenCalled()
    },
  )

  it('ignora una sesión tardía después de salir', () => {
    Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
      configurable: true, value: { NEXT_PUBLIC_SOCKET_URL: 'https://socket.test' },
    })
    const { unmount } = renderHook(() => useNotificationSocket('usuario'))
    unmount()
    authChange('INITIAL_SESSION', session('usuario'))
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(mockIo).not.toHaveBeenCalled()
  })

  it('recorta el destino configurado al compilar y conserva la ruta', () => {
    process.env.NEXT_PUBLIC_SOCKET_URL = '  https://sala.test/eventos/  '
    renderHook(() => useNotificationSocket('usuario'))
    authChange('SIGNED_IN', session('usuario'))
    expect(mockIo).toHaveBeenCalledWith('https://sala.test/eventos/notifications',
      expect.objectContaining({ auth: { accessToken: 'token-a' } }))
  })

  it('no conecta si userId es undefined', () => {
    renderHook(() => useNotificationSocket(undefined))
    expect(mockIo).not.toHaveBeenCalled()
  })

  it('conecta al namespace notifications, registra el usuario y despacha eventos', () => {
    Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
      configurable: true,
      value: { NEXT_PUBLIC_SOCKET_URL: 'https://socket.test' },
    })
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent')
    const handlers: Record<string, (...args: any[]) => void> = {}
    onMock.mockImplementation((event: string, handler: (...args: any[]) => void) => {
      handlers[event] = handler
    })

    const { unmount } = renderHook(() => useNotificationSocket('user-1'))
    expect(mockIo).not.toHaveBeenCalled()
    authChange('INITIAL_SESSION', session('user-1'))
    expect(mockIo).toHaveBeenCalledWith('https://socket.test/notifications', expect.objectContaining({
      reconnection: true, auth: { accessToken: 'token-a' },
    }))

    handlers.connect?.()
    expect(emitMock).toHaveBeenCalledWith('register')

    handlers.notification?.({ broadcastId: 'b1', title: 'Hola' })
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'socket-notification' }))

    handlers.connect()
    expect(emitMock).toHaveBeenCalledTimes(2)

    unmount()
    expect(disconnectMock).toHaveBeenCalledTimes(1)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    dispatchSpy.mockRestore()
  })

  it('deriva URL local y reemplaza la conexión solo cuando cambia el token', () => {
    delete process.env.NEXT_PUBLIC_SOCKET_URL
    Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
      configurable: true,
      value: undefined,
    })
    renderHook(() => useNotificationSocket('user-2'))
    authChange('INITIAL_SESSION', null)
    authChange('SIGNED_IN', session('otro'))
    authChange('SIGNED_IN', session('user-2', ''))
    expect(mockIo).not.toHaveBeenCalled()
    authChange('SIGNED_IN', session('user-2'))
    authChange('SIGNED_IN', session('user-2'))
    expect(mockIo).toHaveBeenCalledTimes(1)

    expect(mockIo).toHaveBeenCalledWith('http://localhost:2568/notifications', expect.objectContaining({
      transports: ['websocket', 'polling'],
      withCredentials: true,
    }))

    authChange('TOKEN_REFRESHED', session('user-2', 'token-b'))
    expect(disconnectMock).toHaveBeenCalledTimes(1)
    expect(mockIo).toHaveBeenLastCalledWith('http://localhost:2568/notifications',
      expect.objectContaining({ auth: { accessToken: 'token-b' } }))
    authChange('SIGNED_OUT', null)
    expect(disconnectMock).toHaveBeenCalledTimes(2)
  })

  it('no envía credenciales por HTTP a hosts remotos', () => {
    Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
      configurable: true, value: { NEXT_PUBLIC_SOCKET_URL: 'http://socket.test' },
    })
    renderHook(() => useNotificationSocket('user-2'))
    expect(mockIo).not.toHaveBeenCalled()
    expect(onAuthStateChange).not.toHaveBeenCalled()
  })
})
