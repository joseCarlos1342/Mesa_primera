'use client'

import { useState, useRef, useEffect } from 'react'
import { DollarSign, TrendingUp, TrendingDown, Loader2, CheckCircle2 } from 'lucide-react'
import { Button } from './ui/button'
import { Input, Textarea } from './ui/field'
import { AdminSheet } from './ui/sheet'
import { adjustUserBalance } from '@/app/actions/admin-users'
// Las vistas de escritorio y móvil se montan por separado. Conservar solo
// en esta pestaña las referencias todavía sin acuse entre montajes.
const pendingOperations = new Map<string, string>()

const pesos = new Intl.NumberFormat('es-CO', {
  style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2,
})
function formatCurrency(cents: number) {
  return pesos.format(cents / 100)
}

type AdjustResult = { type: 'success' | 'error'; message: string }

type UserBalanceControlProps = {
  userId: string
  userName: string
  currentBalance: number
  layout?: 'default' | 'mobile-split'
}

export function UserBalanceControl(props: UserBalanceControlProps) {
  return <BalanceForm key={props.userId} {...props} />
}

function BalanceForm({
  userId, userName, currentBalance, layout = 'default',
}: UserBalanceControlProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [result, setResult] = useState<AdjustResult | null>(null)
  const [isMounted, setIsMounted] = useState(false)
  const adjusting = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setIsMounted(true)
  }, [])

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [isOpen])

  const [whole, fraction = ''] = amount.split('.')
  const parsedAmount = /^\d+(?:\.\d{1,2})?$/.test(amount) ? Number(whole + fraction.padEnd(2, '0')) : Number.NaN

  const handleAdjust = async (isAdd: boolean) => {
    if (adjusting.current) return
    if (!Number.isSafeInteger(parsedAmount) || parsedAmount <= 0 || parsedAmount > 2_147_483_647) return setResult({ type: 'error', message: 'Ingresa un monto válido mayor a $0' })
    if (!reason.trim()) return setResult({ type: 'error', message: 'El motivo del ajuste es obligatorio' })

    adjusting.current = true
    setIsLoading(true)
    setResult(null)
    try {
      const delta = isAdd ? parsedAmount : -parsedAmount
      const key = JSON.stringify([userId, delta, reason.trim()])
      // Un error de red puede llegar después de que la base confirme el asiento.
      // Conservar cada referencia aunque se intente otro ajuste mientras tanto.
      const operationId = pendingOperations.get(key) ?? crypto.randomUUID()
      pendingOperations.set(key, operationId)
      await adjustUserBalance(userId, delta, reason.trim(), operationId)
      pendingOperations.delete(key)
      setResult({ type: 'success', message: `Ajuste de ${isAdd ? '+' : '-'}${formatCurrency(parsedAmount)} aplicado correctamente` })
      setTimeout(() => {
        setIsOpen(false)
        setAmount('')
        setReason('')
        setResult(null)
      }, 1500)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error desconocido'
      setResult({ type: 'error', message })
    } finally {
      adjusting.current = false
      setIsLoading(false)
    }
  }

  const handleClose = () => {
    if (isLoading || result?.type === 'success') return
    setIsOpen(false)
    setAmount('')
    setReason('')
    setResult(null)
  }

  return (
    <>
      {layout === 'mobile-split' ? (
        <Button onClick={() => setIsOpen(true)} title="Ajustar Saldo" icon={<DollarSign aria-hidden />} className="w-full">
          Saldo
        </Button>
      ) : (
        <Button size="icon" variant="ghost" onClick={() => setIsOpen(true)} title="Ajustar Saldo" aria-label="Ajustar saldo">
          <DollarSign aria-hidden />
        </Button>
      )}
      <AdminSheet
        open={isOpen && isMounted}
        onClose={handleClose}
        title="Ajustar Saldo"
        description={
          <>
            <span>{userName}</span> · saldo actual <span className="font-mono text-adm-fg">{formatCurrency(currentBalance)}</span>
          </>
        }
        footer={
          <div className="grid w-full grid-cols-2 gap-2 sm:w-auto">
            <Button disabled={isLoading || result?.type === 'success'} onClick={() => handleAdjust(false)} icon={isLoading ? <Loader2 className="animate-spin" aria-hidden /> : <TrendingDown aria-hidden />}>
              Restar
            </Button>
            <Button variant="primary" disabled={isLoading || result?.type === 'success'} onClick={() => handleAdjust(true)} icon={isLoading ? <Loader2 className="animate-spin" aria-hidden /> : <TrendingUp aria-hidden />}>
              Sumar
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={`balance-amount-${userId}`} className="block text-[13px] font-medium text-adm-fg">Monto ($)</label>
            <Input
              ref={inputRef}
              id={`balance-amount-${userId}`}
              leading={<span className="font-mono text-[13px]">$</span>}
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={amount}
              disabled={isLoading || result?.type === 'success'}
              onChange={(e) => { setAmount(e.target.value); setResult(null) }}
              placeholder="0"
              className="font-mono tabular-nums"
            />
            {parsedAmount > 0 && <p className="text-[12px] text-adm-fg-muted">= {formatCurrency(parsedAmount)} COP</p>}
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`balance-reason-${userId}`} className="block text-[13px] font-medium text-adm-fg">Motivo del ajuste</label>
            <Textarea
              id={`balance-reason-${userId}`}
              value={reason}
              disabled={isLoading || result?.type === 'success'}
              onChange={(e) => { setReason(e.target.value); setResult(null) }}
              placeholder="Ej: Corrección por error en mesa #42"
              rows={3}
              className="resize-none"
            />
            <p className="text-[12px] text-adm-fg-muted">Queda registrado en el ledger y en la auditoría.</p>
          </div>
          {result && (
            <div
              role={result.type === 'error' ? 'alert' : 'status'}
              className={`flex items-start gap-2 rounded-[6px] border px-3 py-2.5 text-[13px] text-adm-fg ${
                result.type === 'success' ? 'border-adm-success/30 bg-adm-success/10' : 'border-adm-danger/30 bg-adm-danger/10'
              }`}
            >
              {result.type === 'success' && <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-adm-success" />}
              <span>{result.message}</span>
            </div>
          )}
        </div>
      </AdminSheet>
    </>
  )
}
