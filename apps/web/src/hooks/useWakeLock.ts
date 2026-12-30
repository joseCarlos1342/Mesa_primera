"use client"

import { useEffect } from 'react'

export function useWakeLock() {
  useEffect(() => {
    if (!navigator.wakeLock) return

    let active: WakeLockSentinel | undefined
    let revision = 0
    let visible = false

    async function release(lock: WakeLockSentinel) {
      if (lock.released) return
      try {
        await lock.release()
      } catch (error) {
        console.warn('Wake Lock release error:', error)
      }
    }

    function stop() {
      revision++
      visible = false
      if (active) void release(active)
      active = undefined
    }

    const syncVisibility = async () => {
      if (document.visibilityState !== 'visible') {
        stop()
        return
      }
      // Una sola petición por estancia en primer plano, incluso si está pendiente.
      if (visible) return
      visible = true
      const current = ++revision
      try {
        const lock = await navigator.wakeLock.request('screen')
        if (current !== revision) {
          void release(lock)
          return
        }
        active = lock
      } catch (error) {
        // El sistema puede denegar este permiso opcional por ahorro de batería.
        if (error instanceof DOMException && error.name === 'NotAllowedError') return
        console.warn('Wake Lock error:', error)
      }
    }

    void syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      stop()
    }
  }, [])
}
