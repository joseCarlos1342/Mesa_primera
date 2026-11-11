'use client'

import { useState } from 'react'
import { CheckCircle2, XCircle } from 'lucide-react'
import { processTransaction } from '@/app/actions/admin-wallet'
import { Button } from '@/components/admin/ui/button'

export function WithdrawalActions({ withdrawalId }: { withdrawalId: string }) {
  const [isPending, setIsPending] = useState(false)

  const handleAction = async (status: 'completed' | 'failed') => {
    if (isPending) return
    setIsPending(true)
    try {
      const res = await processTransaction(withdrawalId, status)
      if (res?.error) {
        alert('Error: ' + res.error)
      }
    } catch (e: any) {
      alert('Error inesperado: ' + e.message)
    } finally {
      setIsPending(false)
    }
  }

  return (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
      <Button variant="secondary" onClick={() => handleAction('failed')} disabled={isPending} icon={<XCircle aria-hidden />} className="hover:text-adm-danger">
        {isPending ? 'Procesando...' : 'Anular'}
      </Button>
      <Button variant="primary" onClick={() => handleAction('completed')} disabled={isPending} icon={<CheckCircle2 aria-hidden />}>
        {isPending ? 'Procesando...' : 'Procesar'}
      </Button>
    </div>
  )
}
