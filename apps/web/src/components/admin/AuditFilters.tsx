'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Download, Filter, X } from 'lucide-react'
import { exportAuditLog } from '@/app/actions/admin-audit-export'
import { Button } from './ui/button'
import { Input, Select } from './ui/field'

const CONTEXTS = [
  { value: '', label: 'Todos' },
  { value: 'security', label: 'Seguridad' },
  { value: 'wallet', label: 'Financiero' },
  { value: 'tables', label: 'Mesas' },
  { value: 'communications', label: 'Comunicaciones' },
  { value: 'settings', label: 'Configuración' },
  { value: 'support', label: 'Soporte' },
  { value: 'alerts', label: 'Alertas' },
  { value: 'integrity', label: 'Integridad' },
  { value: 'game-room-moderation', label: 'Moderación Sala' },
]

export function AuditFilters() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()
  const [failed, setFailed] = useState(false)
  const [isExporting, setIsExporting] = useState(false)

  const currentAction = searchParams.get('action') ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const currentContext = searchParams.get('context') ?? ''
  const currentDateFrom = searchParams.get('dateFrom') ?? ''
  const currentDateTo = searchParams.get('dateTo') ?? ''

  const hasFilters = currentAction || currentContext || currentDateFrom || currentDateTo

  function applyFilters(updates: Record<string, string>) {
    const params = new URLSearchParams(searchParams.toString())
    for (const [key, value] of Object.entries(updates)) {
      if (value) {
        params.set(key, value)
      } else {
        params.delete(key)
      }
    }
    startTransition(() => {
      router.push(`?${params.toString()}`)
    })
  }

  function clearFilters() {
    setDraft(null)
    startTransition(() => {
      router.push('?')
    })
  }

  async function handleExport(format: 'csv' | 'json') {
    setFailed(false)
    setIsExporting(true)
    try {
      const filters: Record<string, string | number> = { limit: 5000 }
      if (currentAction) filters.action = currentAction
      if (currentContext) filters.context = currentContext
      if (currentDateFrom) filters.dateFrom = currentDateFrom
      if (currentDateTo) filters.dateTo = currentDateTo

      const content = await exportAuditLog(filters, format)
      const blob = new Blob([content], {
        type: format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/json',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.${format}`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setFailed(true)
    } finally {
      setIsExporting(false)
    }
  }

  const label = 'mb-1 block text-[12px] font-medium text-adm-fg-muted'

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-adm-line bg-adm-surface p-3">
      {failed && <p role="alert" className="text-adm-danger">No se pudo exportar el registro.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-[13px] font-medium text-adm-fg">
          <Filter className="size-4 text-adm-fg-muted" aria-hidden />
          Filtros
        </span>
        <div className="flex items-center gap-1.5">
          {hasFilters && (
            <Button size="sm" variant="ghost" onClick={clearFilters} icon={<X aria-hidden />}>
              Limpiar
            </Button>
          )}
          <Button size="sm" onClick={() => handleExport('csv')} disabled={isExporting} icon={<Download aria-hidden />}>
            CSV
          </Button>
          <Button size="sm" onClick={() => handleExport('json')} disabled={isExporting} icon={<Download aria-hidden />}>
            JSON
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="audit-action" className={label}>Acción</label>
          <Input id="audit-action" type="text" placeholder="ej: broadcast_sent" value={draft ?? currentAction}
            onChange={(e) => { setDraft(e.target.value); applyFilters({ action: e.target.value }) }}
            onBlur={() => setDraft(null)} className="font-mono" />
        </div>
        <div>
          <label htmlFor="audit-context" className={label}>Contexto</label>
          <Select id="audit-context" value={currentContext} onChange={(e) => applyFilters({ context: e.target.value })}>
            {CONTEXTS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="audit-from" className={label}>Desde</label>
          <Input id="audit-from" type="date" value={currentDateFrom.slice(0, 10)} onChange={(e) => applyFilters({ dateFrom: e.target.value })} />
        </div>
        <div>
          <label htmlFor="audit-to" className={label}>Hasta</label>
          <Input id="audit-to" type="date" value={currentDateTo.slice(0, 10)} onChange={(e) => applyFilters({ dateTo: e.target.value })} />
        </div>
      </div>

      {isPending && <p role="status" className="text-center text-[12px] text-adm-fg-muted">Filtrando...</p>}
    </div>
  )
}
