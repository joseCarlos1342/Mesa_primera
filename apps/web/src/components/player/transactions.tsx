'use client'

import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Gamepad2,
  Gift,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trophy,
} from 'lucide-react'
import { ListRow, Money, StatusTag, normalizeStatus, type IconType } from './PlayerUI'

/** Movimiento normalizado por `getWalletData` / `getWalletHistory`. */
export interface PlayerTransaction {
  readonly id: string
  readonly display_reference?: string
  readonly type: string
  readonly amount_cents: number | null
  readonly direction?: 'credit' | 'debit' | (string & {}) | null
  readonly balance_after_cents?: number | null
  readonly status: string
  readonly created_at: string
  readonly description?: string | null
  readonly proof_url?: string | null
  readonly observations?: string | null
}

const CREDIT_TYPES = new Set(['demo_welcome', 'demo_recharge', 'deposit', 'refund', 'win', 'bonus'])

export function isCredit(tx: Pick<PlayerTransaction, 'type' | 'direction'>): boolean {
  if (tx.direction === 'credit') return true
  if (tx.direction === 'debit') return false
  return CREDIT_TYPES.has(tx.type)
}

export function transactionLabel(tx: Pick<PlayerTransaction, 'type' | 'direction'>): string {
  switch (tx.type) {
    case 'demo_welcome':
      return 'Bienvenida a Beta 1'
    case 'demo_recharge':
      return 'Recarga gratuita de Beta 1'
    case 'deposit':
      return 'Carga de saldo'
    case 'withdrawal':
      return 'Retiro'
    case 'refund':
      return 'Reembolso'
    case 'demo_transfer':
      return isCredit(tx) ? 'Fichas recibidas' : 'Fichas enviadas'
    case 'transfer':
      return isCredit(tx) ? 'Transferencia recibida' : 'Transferencia enviada'
    case 'adjustment':
    case 'admin_adjustment':
      return 'Ajuste de saldo'
    case 'bonus':
      return 'Bono'
    case 'win':
      return 'Ganancia en mesa'
    case 'bet':
      return 'Apuesta'
    case 'rake':
      return 'Comisión'
    default:
      return tx.type
  }
}

export function transactionIcon(type: string, credit: boolean): IconType {
  switch (type) {
    case 'demo_recharge':
    case 'deposit':
      return Plus
    case 'withdrawal':
      return ArrowUpRight
    case 'refund':
      return RotateCcw
    case 'demo_transfer':
    case 'transfer':
      return credit ? ArrowDownLeft : ArrowRightLeft
    case 'demo_welcome':
    case 'bonus':
      return Gift
    case 'win':
      return Trophy
    case 'bet':
    case 'rake':
      return Gamepad2
    default:
      return SlidersHorizontal
  }
}

const dateFormat = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'America/Bogota' })
const timeFormat = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Bogota' })

export function formatTxDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${dateFormat.format(date)} · ${timeFormat.format(date)}`
}

interface TransactionRowProps {
  readonly tx: PlayerTransaction
  readonly onSelect?: (tx: PlayerTransaction) => void
}

/** Fila de movimiento: tipo, fecha, monto con signo y estado si no está completado. */
export function TransactionRow({ tx, onSelect }: TransactionRowProps) {
  const credit = isCredit(tx)
  const status = normalizeStatus(tx.status)
  const label = transactionLabel(tx)
  return (
    <ListRow
      icon={transactionIcon(tx.type, credit)}
      iconTone={status === 'failed' ? 'danger' : credit ? 'credit' : 'debit'}
      title={label}
      className="max-[400px]:[&>span[aria-hidden]]:hidden"
      meta={<span className="block whitespace-normal tabular-nums [overflow-wrap:anywhere]">{formatTxDate(tx.created_at)}{tx.display_reference && <span className="block font-mono">{tx.display_reference}</span>}</span>}
      trailing={
        <>
          <Money cents={tx.amount_cents} direction={credit ? 'credit' : 'debit'} className="text-lg font-semibold" />
          {status !== 'completed' && <StatusTag status={tx.status} />}
        </>
      }
      onClick={onSelect ? () => onSelect(tx) : undefined}
    />
  )
}
