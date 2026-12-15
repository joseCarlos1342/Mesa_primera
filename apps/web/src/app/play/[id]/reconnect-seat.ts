import { ErrorCode, type Room } from '@colyseus/sdk'
import { client } from '@/lib/colyseus'

export const SEAT_RELEASED_CLOSE_CODE = 4403
const GRACE_MS = 60_000

// La gracia del servidor comienza al perder la conexión. Recargar la página
// no debe abrir otra ventana local de reintentos para el mismo asiento.
export function reconnectDeadline(roomId: string) {
  const key = `reconnectUntil_${roomId}`
  const deadline = Date.now() + GRACE_MS
  const saved = Number(sessionStorage.getItem(key))
  if (saved > 0 && saved <= deadline) return saved
  sessionStorage.setItem(key, String(deadline))
  return deadline
}

type ReconnectResult = Room | 'expired' | 'released' | 'timeout' | 'cancelled'

function classifyRejection(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === SEAT_RELEASED_CLOSE_CODE) return 'released'
  if (code === ErrorCode.MATCHMAKE_INVALID_ROOM_ID || code === ErrorCode.MATCHMAKE_EXPIRED) return 'expired'
  if (error instanceof Error && /^(?:(?:expired|invalid)$|invalid reconnection token format\b|reconnection token invalid or expired\b)/i.test(error.message)) {
    return 'expired'
  }
  return null
}

/** Un intento a la vez. El SDK no permite abortar una petición ya enviada. */
export function reconnectSeat(token: string, deadline: number, signal: AbortSignal): Promise<ReconnectResult> {
  return new Promise(resolve => {
    let settled = false
    let pending = false
    let delay = 1_000
    let retry: number
    const timeout = window.setTimeout(() => finish('timeout'), Math.max(0, deadline - Date.now()))
    function cancel() { finish('cancelled') }

    function finish(result: ReconnectResult) {
      settled = true
      window.clearTimeout(timeout)
      window.clearTimeout(retry)
      signal.removeEventListener('abort', cancel)
      window.removeEventListener('online', attempt)
      resolve(result)
    }

    async function attempt() {
      if (settled || pending) return
      if (Date.now() >= deadline) return finish('timeout')
      window.clearTimeout(retry)
      pending = true
      try {
        const room = await client.reconnect(token)
        if (settled) {
          room.reconnection.enabled = false
          void room.leave(false)
          return
        }
        finish(room)
      } catch (error) {
        if (settled) return
        const definitive = classifyRejection(error)
        if (definitive) return finish(definitive)
        pending = false
        retry = window.setTimeout(attempt, delay)
        delay = Math.min(delay * 2, 5_000)
      }
    }

    signal.addEventListener('abort', cancel)
    window.addEventListener('online', attempt)
    void attempt()
  })
}
