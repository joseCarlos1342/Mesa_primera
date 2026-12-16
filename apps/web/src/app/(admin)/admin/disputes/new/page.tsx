'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { buttonClasses } from '@/components/admin/ui/button'
import { controlClasses } from '@/components/admin/ui/field'
import { PageHeader } from '@/components/admin/ui/page-header'
import { createDispute } from '@/app/actions/admin-disputes'
import type { DisputePriority, InvestigationType } from '@/types/admin-search'

export default function NewDisputePage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState(
    searchParams.get('q') ? `Investigación originada desde consulta: ${searchParams.get('q')}` : ''
  )
  const [investigationType, setInvestigationType] = useState<InvestigationType>('game_integrity')
  const [priority, setPriority] = useState<DisputePriority>('medium')
  const [subjectUserIds, setSubjectUserIds] = useState('')
  const [gameId, setGameId] = useState('')
  const [roomId, setRoomId] = useState('')
  const sourceQuery = searchParams.get('q')?.trim() || undefined

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    startTransition(async () => {
      const result = await createDispute({
        title: title.trim(),
        description: description.trim(),
        investigation_type: investigationType,
        priority,
        source: sourceQuery ? 'global_search' : 'manual',
        source_query: sourceQuery,
        subject_user_ids: subjectUserIds.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean),
        game_id: gameId.trim() || undefined,
        room_id: roomId.trim() || undefined,
      })

      if (result.error) {
        setError(result.error)
        return
      }

      if (result.auditPending) window.alert('Expediente creado. Falta confirmar la auditoría. No repitas la operación.')
      router.push(`/admin/disputes/${result.data!.id}`)
    })
  }

  return (
    <div className="max-w-2xl">
      <PageHeader title="Nueva investigación" description="Abre un expediente con jugadores, partida y evidencia vinculada." />

      <form onSubmit={handleSubmit} className="space-y-5 rounded-xl border border-adm-line bg-adm-surface p-4 lg:p-5">
        {error && (
          <div role="alert" className="rounded-[6px] border border-adm-danger/30 bg-adm-danger/10 px-3 py-2.5 text-[13px] text-adm-fg">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="title" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
            Título *
          </label>
          <input
            id="title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            className={`${controlClasses} h-10 px-3`}
            placeholder="Ej: Sospecha de colusión mesa #3"
          />
        </div>

        <div>
          <label htmlFor="description" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
            Descripción
          </label>
          <textarea
            id="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={4}
            className={`${controlClasses} min-h-24 px-3 py-2 resize-y`}
            placeholder="Detalle de la situación observada…"
          />
        </div>

        <div>
          <label htmlFor="investigationType" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
            Tipo de investigación
          </label>
          <select
            id="investigationType"
            value={investigationType}
            onChange={(event) => setInvestigationType(event.target.value as InvestigationType)}
            className={`${controlClasses} h-10 px-3`}
          >
            <option value="game_integrity">Integridad del juego</option>
            <option value="collusion">Colusión</option>
            <option value="fraud">Fraude</option>
            <option value="bonus_abuse">Abuso de bonos</option>
            <option value="conduct">Conducta</option>
          </select>
        </div>

        <div>
          <label htmlFor="priority" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
            Prioridad
          </label>
          <select
            id="priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value as DisputePriority)}
            className={`${controlClasses} h-10 px-3`}
          >
            <option value="low">Baja</option>
            <option value="medium">Media</option>
            <option value="high">Alta</option>
            <option value="critical">Crítica</option>
          </select>
        </div>

        <div>
          <label htmlFor="subjectUserIds" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
            Jugadores relacionados (UUID separados por coma)
          </label>
          <input
            id="subjectUserIds"
            type="text"
            value={subjectUserIds}
            onChange={(event) => setSubjectUserIds(event.target.value)}
            className={`${controlClasses} h-10 px-3`}
            placeholder="UUID del sospechoso o afectado"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="gameId" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
              ID de partida terminada (opcional)
            </label>
            <input id="gameId" value={gameId} onChange={(event) => setGameId(event.target.value)} className={`${controlClasses} h-10 px-3`} />
          </div>
          <div>
            <label htmlFor="roomId" className="mb-1.5 block text-[13px] font-medium text-adm-fg">
              Sala (opcional)
            </label>
            <input id="roomId" value={roomId} onChange={(event) => setRoomId(event.target.value)} className={`${controlClasses} h-10 px-3`} />
          </div>
        </div>

        {sourceQuery && (
          <p className="rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-2.5 text-[13px] text-adm-fg-muted">
            La evidencia se resolverá de nuevo en el servidor desde la consulta <code>{sourceQuery}</code>; no se confiará en datos serializados por URL.
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 border-t border-adm-line pt-4 sm:flex-row sm:justify-end">
          <button
            type="submit"
            disabled={isPending}
            className={buttonClasses({ variant: 'primary', size: 'sm' })}
          >
            {isPending ? 'Creando…' : 'Crear investigación'}
          </button>
          <button
            type="button"
            onClick={() => router.back()}
            className={buttonClasses({ variant: 'secondary', size: 'sm' })}
          >
            Cancelar
          </button>
        </div>
      </form>
    </div>
  )
}
