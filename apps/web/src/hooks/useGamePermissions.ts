"use client"

import { useEffect, useState, useCallback } from 'react'

export type PermissionStatus = 'pending' | 'granted' | 'denied' | 'unavailable'

export interface GamePermissions {
  notifications: PermissionStatus
  microphone: PermissionStatus
  isMobile: boolean
  allGranted: boolean
  requestAll: () => Promise<void>
}

function getIsMobile(): boolean {
  if (typeof window === 'undefined') return false
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    ('ontouchstart' in window && window.matchMedia?.('(max-width: 1024px)')?.matches === true)
}

export function useGamePermissions(): GamePermissions {
  const isMobile = typeof window !== 'undefined' ? getIsMobile() : false
  const [notifications, setNotifications] = useState<PermissionStatus>('pending')
  const [microphone, setMicrophone] = useState<PermissionStatus>('pending')

  useEffect(() => {
    let revision = 0
    let unsubscribe: (() => void) | undefined
    function refresh() {
      const current = ++revision
      unsubscribe?.()
      const permission = window.Notification?.permission
      setNotifications(permission === 'default' ? 'pending' : permission ?? 'unavailable')
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setMicrophone('unavailable')
        return
      }
      const recover = () => {
        if (current === revision) setMicrophone(state => state === 'denied' ? 'pending' : state)
      }
      if (!navigator.permissions?.query) return recover()
      navigator.permissions.query({ name: 'microphone' as PermissionName }).then(result => {
        if (current !== revision) return
        const sync = () => setMicrophone(result.state === 'prompt' ? 'pending' : result.state)
        sync()
        result.addEventListener('change', sync)
        unsubscribe = () => result.removeEventListener?.('change', sync)
      }).catch(recover)
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      revision++
      unsubscribe?.()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const requestAll = useCallback(async () => {
    // 1. Notification permission
    if ('Notification' in window) {
      try {
        const result = Notification.permission === 'default'
          ? await Notification.requestPermission()
          : Notification.permission
        setNotifications(result === 'default' ? 'pending' : result)
      } catch {
        setNotifications('denied')
      }
    }

    if (microphone !== 'pending') return
    // 2. Microphone permission — skip in insecure contexts
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setMicrophone('unavailable')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(t => t.stop())
      setMicrophone('granted')
    } catch {
      setMicrophone('denied')
    }
  }, [microphone])

  const allGranted =
    (notifications === 'granted' || notifications === 'denied' || notifications === 'unavailable') &&
    (microphone === 'granted' || microphone === 'denied' || microphone === 'unavailable')

  return { notifications, microphone, isMobile, allGranted, requestAll }
}
