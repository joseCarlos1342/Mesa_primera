import { renderHook } from '@testing-library/react'

import { useWakeLock } from '../useWakeLock'

describe('useWakeLock', () => {
  const originalWakeLock = (navigator as Navigator & { wakeLock?: unknown }).wakeLock
  const originalVisibilityState = document.visibilityState

  function visibility(value: DocumentVisibilityState) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  afterEach(() => {
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: originalWakeLock })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: originalVisibilityState })
    jest.restoreAllMocks()
  })

  it('sin soporte de pantalla omite la solicitud sin advertencias', () => {
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { unmount } = renderHook(() => useWakeLock())
    unmount()
    expect(warn).not.toHaveBeenCalled()
  })

  it('libera una solicitud que termina después de salir', async () => {
    const release = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockResolvedValue({ release })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    unmount()
    await Promise.resolve()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('evita solicitudes en segundo plano, duplicadas o con otra respuesta pendiente', async () => {
    const release = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockResolvedValue({ release, released: false })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    visibility('hidden')
    const { unmount } = renderHook(() => useWakeLock())
    expect(request).not.toHaveBeenCalled()
    visibility('visible')
    visibility('visible')
    await Promise.resolve()
    visibility('visible')
    expect(request).toHaveBeenCalledTimes(1)
    visibility('hidden')
    expect(release).toHaveBeenCalledTimes(1)
    unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('descarta la respuesta que llega cuando la mesa ya está oculta', async () => {
    const release = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockResolvedValue({ release })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    visibility('hidden')
    await Promise.resolve()
    expect(release).toHaveBeenCalledTimes(1)
    unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('si se deniega el permiso opcional, espera a volver a la mesa para intentarlo de nuevo', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const release = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockRejectedValueOnce(new DOMException('Denegado', 'NotAllowedError'))
      .mockResolvedValueOnce({ release })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    await Promise.resolve()
    visibility('visible')
    expect(request).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    visibility('hidden')
    visibility('visible')
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(2)
    unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('no intenta liberar de nuevo un bloqueo que ya retiró el navegador', async () => {
    const release = jest.fn()
    const request = jest.fn().mockResolvedValue({ release, released: true })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    await Promise.resolve()
    visibility('hidden')
    unmount()
    expect(release).not.toHaveBeenCalled()
  })

  it('libera cada bloqueo una sola vez al ocultar la mesa y salir', async () => {
    const first = jest.fn().mockResolvedValue(undefined)
    const second = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockResolvedValueOnce({ release: first }).mockResolvedValueOnce({ release: second })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    await Promise.resolve()
    visibility('hidden')
    expect(first).toHaveBeenCalledTimes(1)
    visibility('visible')
    await Promise.resolve()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    unmount()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('notifica un fallo de liberación sin repetir la operación', async () => {
    const error = new Error('no disponible')
    const release = jest.fn().mockRejectedValue(error)
    const request = jest.fn().mockResolvedValue({ release })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    await Promise.resolve()
    unmount()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith('Wake Lock release error:', error)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('conserva la solicitud más reciente si las respuestas llegan al revés', async () => {
    const previous = jest.fn().mockResolvedValue(undefined)
    const current = jest.fn().mockResolvedValue(undefined)
    let resolveFirst!: (lock: { release: typeof previous }) => void
    const pending = new Promise(resolve => { resolveFirst = resolve })
    const request = jest.fn().mockReturnValueOnce(pending).mockResolvedValueOnce({ release: current })
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } })
    const { unmount } = renderHook(() => useWakeLock())
    visibility('hidden')
    expect(request).toHaveBeenCalledTimes(1)
    visibility('visible')
    await Promise.resolve()
    resolveFirst({ release: previous })
    await pending
    expect(previous).toHaveBeenCalledTimes(1)
    expect(current).not.toHaveBeenCalled()
    unmount()
    expect(current).toHaveBeenCalledTimes(1)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('solicita wake lock al montar y al volver a visible', async () => {
    const release = jest.fn().mockResolvedValue(undefined)
    const request = jest.fn().mockResolvedValue({ release })
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    })

    const { unmount } = renderHook(() => useWakeLock())

    await Promise.resolve()
    expect(request).toHaveBeenCalledWith('screen')

    visibility('hidden')
    visibility('visible')
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(2)

    unmount()
    await Promise.resolve()
    expect(release).toHaveBeenCalled()
  })

  it('informa de errores inesperados al solicitar el bloqueo de pantalla', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: jest.fn().mockRejectedValue(new Error('blocked')) },
    })

    renderHook(() => useWakeLock())
    await Promise.resolve()

    expect(warnSpy).toHaveBeenCalled()
  })
})
