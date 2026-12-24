"use client"

import { useEffect } from 'react'

export function useWakeLock() {
  useEffect(() => {
    let active: WakeLockSentinel | undefined
    let revision = 0

    async function release(lock: WakeLockSentinel) {
      try {
        await lock.release()
      } catch (error) {
        console.warn('Wake Lock release error:', error)
      }
    }

    const requestWakeLock = async () => {
      if (!navigator.wakeLock) return
      const current = ++revision
      try {
        const lock = await navigator.wakeLock.request('screen')
        if (current !== revision) {
          void release(lock)
          return
        }
        if (active) void release(active)
        active = lock
      } catch (error) {
        console.warn('Wake Lock error:', error)
      }
    }

    void requestWakeLock()
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void requestWakeLock()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      revision++
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (active) void release(active)
    }
  }, [])
}
