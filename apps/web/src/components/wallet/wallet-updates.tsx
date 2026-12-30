'use client'

import { useEffect, useEffectEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/client'
import { betaMovementTypes } from '@/lib/beta-credits'

type Balance = { updatedAt: string; cents: number }
type History = { movementId: string | null }
type Revision = { userId: string } & (Pick<Balance, 'updatedAt'> | History)
type Reader<T> = (userId: string, signal: AbortSignal) => Promise<T | null>

const readBalance: Reader<Balance> = async (userId, signal) => {
  const { data, error } = await createClient().from('wallets')
    .select('currency,balance_cents,updated_at').eq('user_id', userId).abortSignal(signal).maybeSingle()
  if (error || data?.currency !== 'DEMO' || !Number.isSafeInteger(data.balance_cents)
    || data.balance_cents < 0 || typeof data.updated_at !== 'string' || !data.updated_at) return null
  return { updatedAt: data.updated_at, cents: data.balance_cents }
}

// Historial sigue disponible después del cierre de campaña, sin activar la bienvenida.
const readLatest: Reader<History> = async (userId, signal) => {
  const { data, error } = await createClient().from('ledger').select('id').eq('user_id', userId)
    .in('type', betaMovementTypes).order('sequence', { ascending: false }).limit(1).abortSignal(signal).maybeSingle()
  if (error || (data !== null && typeof data?.id !== 'string')) return null
  return { movementId: data?.id ?? null }
}

function useConfirmedChanges<T>(userId: string | undefined, read: Reader<T>, receive: (value: T) => void) {
  const apply = useEffectEvent(receive)
  useEffect(() => {
    if (!userId) return
    const account = userId
    const db = createClient()
    let active = true
    let connected = false
    let pending = false
    let retry = false
    let request: AbortController | undefined

    // El aviso indica cuándo volver a leer. Nunca se aplican importes del evento.
    async function reconcile() {
      if (!active || document.hidden) return
      if (request) {
        pending = true
        return
      }
      request = new AbortController()
      const current = request
      const timeout = window.setTimeout(() => current.abort(), 6000)
      try {
        // El cliente puede tardar en rechazar la consulta tras cancelar la petición.
        const cancelled = new Promise<null>(resolve => {
          current.signal.addEventListener('abort', () => resolve(null), { once: true })
        })
        const value = await Promise.race([read(account, current.signal), cancelled])
        retry = value === null || current.signal.aborted
        if (active && !pending && !document.hidden && !current.signal.aborted && value !== null) apply(value)
      } catch {
        retry = true
      } finally {
        window.clearTimeout(timeout)
        request = undefined
        if (pending) {
          pending = false
          void reconcile()
        }
      }
    }

    const channel = db.channel(`beta-wallet-${userId}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'wallets', filter: `user_id=eq.${userId}`,
      }, () => void reconcile())
      .subscribe((status: string) => {
        connected = status === 'SUBSCRIBED'
        if (connected) void reconcile()
      })
    const timer = window.setInterval(() => {
      if ((!connected || retry) && !request) void reconcile()
    }, 8000)
    window.addEventListener('online', reconcile)
    document.addEventListener('visibilitychange', reconcile)
    function stop() {
      if (!active) return
      active = false
      request?.abort()
      window.clearInterval(timer)
      window.removeEventListener('online', reconcile)
      document.removeEventListener('visibilitychange', reconcile)
      void db.removeChannel(channel)
    }
    const { data: { subscription } } = db.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (event === 'SIGNED_OUT' || session?.user.id !== userId) stop()
    })
    return () => {
      stop()
      subscription.unsubscribe()
    }
  }, [userId, read])
}

export function useLobbyBalance(userId: string | undefined, update: (cents: number) => void) {
  useConfirmedChanges(userId, readBalance, wallet => update(wallet.cents))
}

/** Las páginas de servidor vuelven a cargar saldo, cupos y recibos como un conjunto. */
export function WalletUpdates({ sync, onBalanceChange }: { sync: Revision; onBalanceChange?: () => void }) {
  const router = useRouter()
  useConfirmedChanges<Balance | History>(sync.userId, 'movementId' in sync ? readLatest : readBalance, value => {
    if ('movementId' in sync && 'movementId' in value && sync.movementId !== value.movementId) router.refresh()
    if ('updatedAt' in sync && 'updatedAt' in value && sync.updatedAt !== value.updatedAt) {
      if (onBalanceChange) onBalanceChange()
      else router.refresh()
    }
  })
  return null
}
