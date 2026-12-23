'use client'

import { useEffect, useState } from 'react'
import { uploadIssueTicketImage } from '@/app/actions/admin-issues'

export function IssueAttachmentComposer({ ticketId, onUploaded, tone = 'player' }: { ticketId: string; onUploaded: () => void; tone?: 'player' | 'admin' }) {
  const [selection, setSelection] = useState<{ file: File; preview: string } | null>(null)
  const [description, setDescription] = useState('')
  const preview = selection?.preview
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const isAdmin = tone === 'admin'
  const border = isAdmin ? 'border-adm-line-strong text-adm-fg' : 'border-[#8b6b2e]/70 text-text-premium'
  const send = isAdmin ? 'bg-adm-inverse text-adm-inverse-fg hover:bg-adm-inverse/85' : 'bg-brand-gold text-[#0a0a0a] hover:bg-brand-gold-light'
  const text = isAdmin ? 'text-[13px] font-medium' : 'text-base font-semibold'
  const control = isAdmin ? 'inline-flex h-9 items-center px-3' : 'inline-flex min-h-12 items-center px-4'
  if (!selection) return <label className={`inline-flex cursor-pointer rounded-xl border focus-within:ring-2 ${isAdmin ? 'focus-within:ring-adm-accent/30 hover:bg-adm-hover rounded-[6px]' : 'focus-within:ring-brand-gold-light'} ${control} ${text} ${border}`}>Adjuntar imagen<input aria-label="Seleccionar imagen" type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(event) => { const selected = event.target.files?.[0]; if (!selected) return; setSelection({ file: selected, preview: URL.createObjectURL(selected) }); event.target.value = '' }} /></label>

  const { file } = selection
  function clear() {
    setSelection(null)
    setDescription('')
    setError(null)
  }
  async function upload() {
    setSending(true)
    setError(null)
    const data = new FormData()
    data.append('file', file)
    data.append('description', description.trim())
    try {
      const result = await uploadIssueTicketImage(ticketId, data)
      if (result.error) {
        setError(result.error)
        return
      }
    } catch {
      setError('No se pudo enviar la imagen. Inténtalo de nuevo.')
      return
    } finally {
      setSending(false)
    }
    clear()
    onUploaded()
  }

  return <div className={`space-y-3 rounded-xl border p-3 ${isAdmin ? 'bg-adm-surface-2' : 'bg-black/10'} ${border}`}>
    <div className="flex items-center gap-3"><img src={selection.preview} alt={`Vista previa de ${file.name}`} className="h-16 w-16 rounded-lg object-cover" /><p className="min-w-0 truncate text-xs font-medium">{file.name}</p></div>
    <label className={`block ${text}`}>Describe qué muestra esta imagen<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} required className={`mt-1 w-full rounded-lg border border-current/20 p-2 ${isAdmin ? 'bg-adm-surface text-[13px]' : 'bg-black/20 text-lg font-normal normal-case tracking-normal'}`} /></label>
    {error ? <p role="alert" className={isAdmin ? 'text-[13px] text-adm-danger' : 'text-base font-semibold text-[#f08a7e]'}>{error}</p> : null}
    <div className="flex flex-wrap gap-2"><button type="button" disabled={sending} onClick={clear} className={`rounded-lg border ${control} ${text} ${border}`}>Cancelar</button><button type="button" disabled={sending || !description.trim()} onClick={upload} className={`min-w-32 rounded-lg disabled:opacity-50 ${control} ${text} ${send}`}>{sending ? 'Subiendo…' : 'Enviar imagen'}</button></div>
  </div>
}
