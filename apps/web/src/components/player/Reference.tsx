'use client'

import { Copy } from 'lucide-react'
import { useState } from 'react'

export function Reference({ code }: { code: string }) {
  return <CopyReference key={code} code={code} />
}

function CopyReference({ code }: { code: string }) {
  const [message, setMessage] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setMessage('Copiado')
    } catch {
      setMessage('Selecciona el código para copiarlo')
    }
  }
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-2">
      <span className="select-text break-all font-mono tabular-nums">{code}</span>
      <button type="button" aria-label={`Copiar ${code}`} className="inline-grid size-11 place-items-center rounded-lg border border-current" onClick={copy}>
        <Copy className="size-5" aria-hidden="true" />
      </button>
      <span aria-live="polite" className="text-base">{message}</span>
    </span>
  )
}
