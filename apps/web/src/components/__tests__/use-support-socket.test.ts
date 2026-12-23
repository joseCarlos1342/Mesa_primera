import { renderHook } from '@testing-library/react'
import { io } from 'socket.io-client'
import { createClient } from '@/utils/supabase/client'
import { useSupportSocket } from '../use-support-socket'

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('@/utils/supabase/client', () => ({ createClient: jest.fn() }))

type Session = { user: { id: string }; access_token: string }
type Notify = (event: string, session: Session | null) => void

function fakeClient() {
  let notify: Notify
  const unsubscribe = jest.fn()
  const auth = {
    onAuthStateChange(callback: Notify) {
      notify = callback
      return { data: { subscription: { unsubscribe } } }
    },
  }
  ;(createClient as jest.Mock).mockReturnValue({ auth })
  return { unsubscribe, notify: (event: string, session: Session | null) => notify(event, session) }
}

function fakeSocket() {
  const socket = { connected: true, emit: jest.fn(), on: jest.fn(), removeAllListeners: jest.fn(), disconnect: jest.fn() }
  ;(io as jest.Mock).mockReturnValueOnce(socket)
  return socket
}

describe('sesión del canal de soporte', () => {
  const ana = { user: { id: 'ana' }, access_token: 'primero' }
  const bob = { user: { id: 'bob' }, access_token: 'segundo' }

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('entrega la cola una sola vez y desvincula el ticket antes de cambiarlo', () => {
    const auth = fakeClient()
    const socket = fakeSocket()
    const clean = jest.fn()
    const listen = jest.fn(() => clean)
    const { result, rerender, unmount } = renderHook(ticket => useSupportSocket('ana', listen, ticket), { initialProps: 'a' })
    result.current('mensaje', '1')
    result.current('mensaje', '2')
    expect(io).not.toHaveBeenCalled()
    auth.notify('INITIAL_SESSION', ana)
    auth.notify('SIGNED_IN', ana)
    expect(io).toHaveBeenCalledTimes(1)
    expect(socket.emit.mock.calls).toEqual([['support:join', 'a'], ['mensaje', '1'], ['mensaje', '2']])
    rerender('b')
    result.current('mensaje', '3')
    expect(socket.emit.mock.calls.slice(3)).toEqual([['support:leave', 'a'], ['support:join', 'b'], ['mensaje', '3']])
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(clean).toHaveBeenCalledTimes(1)
    unmount()
    expect(auth.unsubscribe).toHaveBeenCalledTimes(1)
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    auth.notify('TOKEN_REFRESHED', { ...ana, access_token: 'tardío' })
    expect(io).toHaveBeenCalledTimes(1)
  })

  it('descarta mensajes pendientes de otra cuenta y deja de emitir al cerrar la sesión', () => {
    const auth = fakeClient()
    const socket = fakeSocket()
    const { result } = renderHook(() => useSupportSocket('ana', jest.fn(), 'privado'))
    result.current('mensaje', 'descartado')
    auth.notify('INITIAL_SESSION', bob)
    expect(io).not.toHaveBeenCalled()
    auth.notify('SIGNED_IN', ana)
    auth.notify('SIGNED_OUT', null)
    result.current('mensaje', 'tardío')
    expect(socket.emit.mock.calls).toEqual([['support:join', 'privado'], ['support:leave', 'privado']])
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
  })

  it('renueva la conexión con el nuevo token y el puerto local si no se configuró URL', () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, NEXT_PUBLIC_SOCKET_URL: '' })
    try {
      const auth = fakeClient()
      const first = fakeSocket()
      const second = fakeSocket()
      const { result } = renderHook(() => useSupportSocket('ana', jest.fn()))
      auth.notify('INITIAL_SESSION', ana)
      auth.notify('TOKEN_REFRESHED', { ...ana, access_token: 'nuevo' })
      expect(first.disconnect).toHaveBeenCalledTimes(1)
      expect(io).toHaveBeenLastCalledWith('http://localhost:2568/support', {
        auth: { accessToken: 'nuevo' }, withCredentials: true,
      })
      result.current('mensaje', 'nuevo')
      expect(first.emit).not.toHaveBeenCalled()
      expect(second.emit).toHaveBeenCalledWith('mensaje', 'nuevo')
    } finally {
      env.restore()
    }
  })

  it('usa la dirección de ejecución incluso si existe otra dirección de compilación', () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, NEXT_PUBLIC_SOCKET_URL: 'https://build.test' })
    const previous = Object.getOwnPropertyDescriptor(window, '__MESA_PRIMERA_RUNTIME_ENV__')
    Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
      value: { NEXT_PUBLIC_SOCKET_URL: 'https://runtime.test' }, configurable: true,
    })
    try {
      const auth = fakeClient()
      fakeSocket()
      renderHook(() => useSupportSocket('ana', jest.fn()))
      auth.notify('INITIAL_SESSION', ana)
      expect(io).toHaveBeenCalledWith('https://runtime.test/support', {
        auth: { accessToken: 'primero' }, withCredentials: true,
      })
    } finally {
      if (previous) Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', previous)
      else Reflect.deleteProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__')
      env.restore()
    }
  })
})
