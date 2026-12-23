/** Formatos de presentación del panel admin. */

export function adminDemoBalance(wallet: { currency: string; balance_cents: number } | null | undefined) {
  return wallet?.currency === 'DEMO' && Number.isSafeInteger(wallet.balance_cents)
    ? wallet.balance_cents
    : null
}

export function formatAdminChips(cents: number | null | undefined) {
  if (cents == null || !Number.isSafeInteger(cents)) return '—'
  const amount = (cents / 100).toLocaleString('es-CO', { maximumFractionDigits: 2 })
  return amount + (Math.abs(cents) === 100 ? ' ficha' : ' fichas')
}

export function formatCompactChips(cents: number) {
  if (Math.abs(cents) < 10_000_000) return formatAdminChips(cents)
  return (cents / 100).toLocaleString('es-CO', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }) + ' fichas'
}

export function formatNumber(value: number) {
  return new Intl.NumberFormat('es-CO').format(value)
}

/** "hace 5 min", "hace 3 h", "hace 2 d" desde una fecha ISO. */
export function formatAge(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return null
  const elapsed = now - new Date(iso).getTime()
  if (!Number.isFinite(elapsed)) return null
  const minutes = Math.max(0, Math.floor(elapsed / 60_000))
  if (minutes < 1) return 'hace un momento'
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `hace ${hours} h`
  return `hace ${Math.floor(hours / 24)} d`
}

/** Minutos a "45 min", "3 h 10 min", "2 d 4 h". */
export function formatDuration(minutes: number | null | undefined) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—'
  const total = Math.round(minutes)
  if (total < 60) return `${total} min`
  const hours = Math.floor(total / 60)
  if (hours < 24) return total % 60 ? `${hours} h ${total % 60} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`
}

/** Variación porcentual entre periodos; null si no hay base comparable. */
export function percentChange(current: number, previous: number) {
  if (previous === 0) return current === 0 ? 0 : null
  return ((current - previous) / Math.abs(previous)) * 100
}

/** Edad en horas para colorear colas: >24 h crítico, >4 h alerta. */
export function ageTone(iso: string | null | undefined, now = Date.now()): 'neutral' | 'warning' | 'danger' {
  if (!iso) return 'neutral'
  const hours = (now - new Date(iso).getTime()) / 3_600_000
  if (hours > 24) return 'danger'
  if (hours > 4) return 'warning'
  return 'neutral'
}

export function formatDayLabel(isoDay: string) {
  const [year, month, day] = isoDay.split('-').map(Number)
  return new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)))
}
