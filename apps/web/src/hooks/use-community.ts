'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { io, type Socket } from 'socket.io-client'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/client'
import { playerSocketEndpoint } from './useNotificationSocket'

export type Member = { key: string; name: string; avatar: string | null }
export type Message = Member & { id: string; text: string; time: number }
export type Invitation = {
  id: string; roomId: string; table: string; from: string; entry: number; pique: number; expires: number
}
type Presence = {
  me: string; searching: boolean; searchKey?: string; blocked: boolean
  online: number; seated: number; available: Member[]
}
export type PublicPlayer = { id: string; name: string; avatar: string | null; online: boolean }
export type DirectoryPage = { players: PublicPlayer[]; more: boolean }
type Filter = { page: number; query: string } | { roomId: string; seat: string }
export type VoiceGrant = { token: string; url: string }
export type Destination = { roomId: string; entry: number }

export function recentChat(previous: Message[], incoming: Message[], now: number) {
  const messages = new Map<string, Message>()
  for (const item of [...previous, ...incoming]) {
    if (item.time > now - 900_000) messages.set(item.id, item)
  }
  return [...messages.values()].sort((a, b) => a.time - b.time).slice(-50)
}

export function useCommunity(userId: string, waiting: boolean, navigate?: (value: Destination) => void) {
  const [presence, setPresence] = useState<Presence | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [muted, setMuted] = useState<Map<string, string>>(new Map())
  const mutedRef = useRef(muted)
  function toggle(key: string, name: string) {
    const next = new Map(mutedRef.current)
    if (next.has(key)) next.delete(key)
    else next.set(key, name)
    mutedRef.current = next
    setMuted(next)
  }
  const [unread, setUnread] = useState(0)
  const [notice, setNotice] = useState('')
  const [invite, setInvite] = useState<Invitation | null>(null)
  const [voice, setVoice] = useState<VoiceGrant | null>(null)
  const [open, setOpen] = useState(false)
  const [offline, setOffline] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const socket = useRef<Socket | null>(null)
  const reading = useRef(false)
  const listening = useRef(false)
  const navigateRef = useRef(navigate)
  useEffect(() => { navigateRef.current = navigate }, [navigate])

  const send = useCallback((event: string, payload?: unknown) => {
    if (!socket.current?.connected) return
    socket.current.emit(event, payload)
  }, [])
  const directory = useCallback(async (filter: Filter): Promise<DirectoryPage | null> => {
    const client = socket.current
    if (!client?.connected) return null
    try {
      const page = await client.timeout(8000).emitWithAck('directory', filter)
      return client === socket.current && client.connected ? page : null
    } catch { return null }
  }, [])
  const leaveVoice = useCallback(() => {
    if (listening.current) send('voice:leave')
    listening.current = false
    setVoice(null)
  }, [send])
  const close = useCallback(() => {
    leaveVoice()
    reading.current = false
    setOpen(false)
  }, [leaveVoice])

  const resetSession = useCallback(() => {
    close()
    setPresence(null)
    setMessages([])
    setInvite(null)
    setUnread(0)
    setNotice('')
    mutedRef.current = new Map()
    setMuted(mutedRef.current)
  }, [close])

  // La suscripción inicial puede no traer aún una sesión para el nuevo titular.
  useEffect(() => { resetSession() }, [userId, resetSession])

  useEffect(() => {
    const endpoint = playerSocketEndpoint('community')
    if (!endpoint || !userId) { setOffline(true); return }
    let disposed = false
    let token: string | undefined
    function reset() {
      close()
      setPresence(null)
      setMessages([])
      setInvite(null)
      setUnread(0)
    }
    function disconnect() {
      socket.current?.removeAllListeners()
      socket.current?.disconnect()
      socket.current = null
    }

    const { data: { subscription } } = createClient().auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (disposed) return
      const next = event !== 'SIGNED_OUT' && session?.user.id === userId ? session.access_token : undefined
      if (next === token) return
      token = next
      reset()
      disconnect()
      if (!token) { resetSession(); return }
      const client = io(endpoint, { auth: { accessToken: token, waiting },
        withCredentials: true, transports: ['websocket', 'polling'], reconnectionDelayMax: 10_000 })
      socket.current = client
      let outside = false
      function lost() {
        outside = false
        reset()
        setOffline(true)
      }
      client.on('disconnect', lost)
      client.on('connect_error', lost)
      client.on('presence', (state: Presence) => {
        setOffline(false)
        outside = !waiting && !state.blocked
        if (!outside) reset()
        if (!state.searching) setInvite(null)
        setPresence(state)
      })
      client.on('notice', (text: string) => setNotice(text))
      client.on('history', (items: Message[]) => {
        if (outside) setMessages(old => recentChat(old, items, Date.now()))
      })
      client.on('message', (item: Message) => {
        if (!outside) return
        setMessages(old => recentChat(old, [item], Date.now()))
        if (!reading.current && !mutedRef.current.has(item.key)) setUnread(n => Math.min(n + 1, 50))
      })
      client.on('invitation', (value: Invitation) => { if (outside) setInvite(value) })
      client.on('answered', (id: string) => setInvite(old => old?.id === id ? null : old))
      client.on('join', (value: Destination) => {
        if (!outside) return
        close()
        navigateRef.current?.(value)
      })
      client.on('voice:ready', (value: VoiceGrant) => {
        if (outside && reading.current && listening.current) setVoice(value)
        else client.emit('voice:leave')
      })
    })
    return () => {
      disposed = true
      subscription.unsubscribe()
      disconnect()
    }
  }, [userId, waiting, attempt, close, resetSession])

  useEffect(() => {
    if (!invite) return
    const timer = setTimeout(() => { setInvite(null); setNotice('La invitación venció.') }, Math.max(0, invite.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [invite])
  useEffect(() => {
    if (!messages.length) return
    const timer = setTimeout(() => setMessages(old => recentChat(old, [], Date.now())),
      Math.max(1, messages[0].time + 900_000 - Date.now()))
    return () => clearTimeout(timer)
  }, [messages])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  return { directory, presence, muted, toggle, offline, retry: () => { setOffline(false); setAttempt(n => n + 1) },
    send, notice, setNotice, messages, invite, unread, voice, leaveVoice, open, close,
    joinVoice: () => { listening.current = true; send('voice:join') },
    show: () => { reading.current = true; setUnread(0); setOpen(true) } }
}

export type Community = ReturnType<typeof useCommunity>
