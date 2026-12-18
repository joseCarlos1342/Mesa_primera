'use client'

import { useEffect, useRef, useState } from 'react'
import { AVATARS } from '@/utils/avatars'
import { clearPhoto, preparePhoto } from './registration-photo'
import { Camera, ChevronDown, ChevronUp } from 'lucide-react'

interface AvatarSelectorProps {
  onSelect: (id: string) => void
  selectedId?: string
  onBusy?: (busy: boolean) => void
}

export function AvatarSelector({ onSelect, selectedId, onBusy }: AvatarSelectorProps) {
  const [photo, setPhoto] = useState<{ id: string; data: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const preparing = useRef<AbortController | null>(null)
  useEffect(() => () => preparing.current?.abort(), [])

  async function pick(file: File) {
    preparing.current?.abort()
    const task = new AbortController()
    preparing.current = task
    setBusy(true)
    onBusy?.(true)
    setError('')
    try {
      const prepared = await preparePhoto(file, task.signal)
      if (task.signal.aborted) return
      setPhoto(prepared)
      onSelect('as-oros')
    } catch (e) {
      if (task.signal.aborted) return
      setError(e instanceof Error ? e.message : 'Prueba otra foto.')
    } finally {
      if (!task.signal.aborted) {
        preparing.current = null
        setBusy(false)
        onBusy?.(false)
      }
    }
  }
  const [hovered, setHovered] = useState<string | null>(null)
  const [isExpanded, setIsExpanded] = useState(false)

  const displayedAvatars = isExpanded ? AVATARS : AVATARS.slice(0, 4)

  return (
    <fieldset className="m-0 min-w-0 space-y-4 border-0 p-0">
      <legend className="flex w-full flex-wrap items-baseline justify-between gap-3 p-0">
        <span className="text-base font-semibold text-text-premium">Identidad en la mesa</span>
        <span className="text-sm text-[#bdb7a6]">Requerido</span>
      </legend>

      <label className="flex min-h-16 cursor-pointer items-center gap-4 rounded-lg border border-border-brass bg-surface-wood px-4 py-3 text-brand-gold-light focus-within:ring-2">
        {photo ? (
          <img src={photo.data} alt="Vista previa de tu foto" className="size-16 rounded-full object-cover ring-2 ring-brand-gold" />
        ) : <Camera aria-hidden className="size-7" />}
        <span className="font-semibold">{busy ? 'Preparando foto…' : photo ? 'Cambiar mi foto' : 'Usar mi foto'}</span>
        <input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" disabled={busy}
          aria-label="Usar mi foto" aria-describedby="photo-hint" onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void pick(file)
          }} />
      </label>
      <p id="photo-hint" className="text-sm text-text-body-warm">JPG, PNG o WebP de hasta 10 MB. Tu foto será pública al completar el registro. También puedes elegir una identidad.</p>
      {photo && <input type="hidden" name="photoRef" value={photo.id} />}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {displayedAvatars.map((avatar) => {
          const selected = !photo && selectedId === avatar.id
          return (
            <button
              key={avatar.id}
              type="button"
              aria-pressed={selected}
              disabled={busy}
              onClick={() => { clearPhoto(); setPhoto(undefined); setError(''); onSelect(avatar.id) }}
              onMouseEnter={() => setHovered(avatar.id)}
              onMouseLeave={() => setHovered(null)}
              className={`group relative flex min-w-0 flex-col items-center rounded-lg border p-3 transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light ${
                selected
                  ? 'border-brand-gold bg-[#0a2c20] shadow-[0_8px_18px_-8px_rgba(0,0,0,0.7)]'
                  : 'border-[#8b6b2e]/60 bg-[#120806] hover:border-[#c5a059]'
              }`}
            >
              <div className="mb-2 h-20 w-20 transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none sm:h-[4.5rem] sm:w-[4.5rem]">
                {avatar.artwork}
              </div>
              <span
                className={`text-center text-sm leading-tight ${
                  selected ? 'font-semibold text-brand-gold-light' : 'text-[#d9d3bf] group-hover:text-text-premium'
                }`}
              >
                {avatar.name}
              </span>

              {/* Descripción al pasar el cursor */}
              <div
                className={`pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-max max-w-full -translate-x-1/2 whitespace-normal break-words group-focus-visible:opacity-100 rounded-lg border border-[#8b6b2e]/70 bg-[#120806] px-3 py-2 text-sm text-text-premium shadow-[0_10px_24px_-8px_rgba(0,0,0,0.8)] transition-opacity duration-200 ${
                  hovered === avatar.id ? 'opacity-100' : 'opacity-0'
                }`}
              >
                {avatar.description}
              </div>
            </button>
          )
        })}
      </div>

      <div className="flex justify-center">
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded(!isExpanded)}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg px-4 text-base font-semibold text-brand-gold-light underline decoration-brand-gold/50 underline-offset-4 transition-colors hover:decoration-brand-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold-light"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="h-4 w-4" aria-hidden="true" /> Ver menos
            </>
          ) : (
            <>
              <ChevronDown className="h-4 w-4" aria-hidden="true" /> Ver más identidades
            </>
          )}
        </button>
      </div>
    </fieldset>
  )
}
