import { act, renderHook, waitFor } from '@testing-library/react'

import { useRequirementCheck } from '../useRequirementCheck'

describe('useRequirementCheck', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
  })

  it('detecta el entorno tras montar y bloquea sin https ni micrófono', async () => {
    const { result } = renderHook(() => useRequirementCheck())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.blocked).toBe(true)
    expect(result.current.items.find((i) => i.id === 'https')?.state).toBe('fail')
    expect(result.current.items.find((i) => i.id === 'microphone')?.state).toBe('fail')
  })

  it('lee el estado inicial de notificaciones del navegador', async () => {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'denied', requestPermission: jest.fn() },
    })
    const { result } = renderHook(() => useRequirementCheck())
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.items.find((i) => i.id === 'notifications')?.state).toBe('fail')
  })

  it('requestPermissions concede micrófono y notificaciones', async () => {
    const requestPermission = jest.fn().mockResolvedValue('granted')
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'default', requestPermission },
    })
    const stop = jest.fn()
    const getUserMedia = jest.fn().mockResolvedValue({ getTracks: () => [{ stop }] })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })

    const { result } = renderHook(() => useRequirementCheck())
    await waitFor(() => expect(result.current.ready).toBe(true))

    await act(async () => {
      await result.current.requestPermissions()
    })

    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(result.current.items.find((i) => i.id === 'microphone')?.state).toBe('pass')
    expect(result.current.items.find((i) => i.id === 'notifications')?.state).toBe('pass')
  })

  it('si el usuario niega el micrófono queda denegado', async () => {
    const getUserMedia = jest.fn().mockRejectedValue(new Error('NotAllowedError'))
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })

    const { result } = renderHook(() => useRequirementCheck())
    await waitFor(() => expect(result.current.ready).toBe(true))

    await act(async () => {
      await result.current.requestPermissions()
    })
    expect(result.current.items.find((i) => i.id === 'microphone')?.state).toBe('fail')
  })
})

describe('useRequirementCheck (casos de borde)', () => {
	afterEach(() => {
		Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined })
		Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
		Object.defineProperty(window, 'Notification', { configurable: true, value: undefined })
		jest.restoreAllMocks()
	})

	it('mantiene notificaciones ya concedidas sin abrir otro diálogo', async () => {
		const requestPermission = jest.fn()
		Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted', requestPermission } })
		const { result } = renderHook(() => useRequirementCheck())
		await act(async () => result.current.requestPermissions())
		expect(result.current.items.find(i => i.id === 'notifications')?.state).toBe('pass')
		expect(requestPermission).not.toHaveBeenCalled()
	})

	it('retira el observador exacto del micrófono al salir', async () => {
		const permission = { state: 'prompt', addEventListener: jest.fn(), removeEventListener: jest.fn() }
		const query = jest.fn().mockResolvedValue(permission)
		Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } })
		const { unmount } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(permission.addEventListener).toHaveBeenCalledTimes(1))
		unmount()
		expect(permission.removeEventListener).toHaveBeenCalledWith('change', permission.addEventListener.mock.calls[0][1])
	})

	it('no instala observadores si el permiso se resuelve después del desmontaje', async () => {
		const permission = { state: 'granted', addEventListener: jest.fn() }
		const query = jest.fn().mockResolvedValue(permission)
		Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } })
		const { unmount } = renderHook(() => useRequirementCheck())
		unmount()
		await Promise.resolve()
		expect(query).toHaveBeenCalledWith({ name: 'microphone' })
		expect(permission.addEventListener).not.toHaveBeenCalled()
	})

	it('refleja el cambio de permiso que emite navigator.permissions', async () => {
		let listener: (() => void) | undefined
		const result = {
			state: 'prompt' as PermissionState,
			addEventListener: jest.fn((_event: string, cb: () => void) => { listener = cb }),
		}
		Object.defineProperty(navigator, 'permissions', {
			configurable: true,
			value: { query: jest.fn().mockResolvedValue(result) },
		})
		const { result: hook } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(hook.current.ready).toBe(true))
		await waitFor(() => expect(result.addEventListener).toHaveBeenCalled())

		result.state = 'granted'
		await act(async () => {
			listener?.()
		})
		expect(hook.current.items.find((i) => i.id === 'microphone')?.state).toBe('pass')

		result.state = 'denied'
		await act(async () => {
			listener?.()
		})
		expect(hook.current.items.find((i) => i.id === 'microphone')?.state).toBe('fail')
	})

	it('usa el estado granted/denied de navigator.permissions.query', async () => {
		const query = jest.fn().mockResolvedValue({ state: 'granted' })
		Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } })
		const { result } = renderHook(() => useRequirementCheck())
		await waitFor(() =>
			expect(result.current.items.find((i) => i.id === 'microphone')?.state).toBe('pass')
		)
	})

	it('si permissions.query falla deja el micrófono pendiente', async () => {
		Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: jest.fn() } })
		Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
		Object.defineProperty(navigator, 'permissions', {
			configurable: true,
			value: { query: jest.fn().mockRejectedValue(new Error('no soportado')) },
		})
		const { result } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(result.current.ready).toBe(true))
		expect(result.current.items.find((i) => i.id === 'microphone')?.state).toBe('pending')
	})

	it('si el usuario rechaza las notificaciones quedan denegadas', async () => {
		Object.defineProperty(window, 'Notification', {
			configurable: true,
			value: { permission: 'default', requestPermission: jest.fn().mockResolvedValue('denied') },
		})
		const { result } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(result.current.ready).toBe(true))
		await act(async () => {
			await result.current.requestPermissions()
		})
		expect(result.current.items.find((i) => i.id === 'notifications')?.state).toBe('fail')
	})

	it('si requestPermission lanza, quedan denegadas', async () => {
		Object.defineProperty(window, 'Notification', {
			configurable: true,
			value: { permission: 'default', requestPermission: jest.fn().mockRejectedValue(new Error('x')) },
		})
		const { result } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(result.current.ready).toBe(true))
		await act(async () => {
			await result.current.requestPermissions()
		})
		expect(result.current.items.find((i) => i.id === 'notifications')?.state).toBe('fail')
	})

	it('sin https al pedir permisos el micrófono queda no disponible', async () => {
		Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
		const { result } = renderHook(() => useRequirementCheck())
		await waitFor(() => expect(result.current.ready).toBe(true))
		await act(async () => {
			await result.current.requestPermissions()
		})
		expect(result.current.items.find((i) => i.id === 'microphone')?.hint).toMatch(/https/)
		Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
	})
})
