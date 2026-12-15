'use server'

// Las pestañas antiguas tampoco pueden crear solicitudes ni consultar datos bancarios.
export async function requestWithdrawal(_amount: number, _bankDetails: string) {
  return { error: 'Las fichas de Beta 1 no se pueden retirar.' }
}

export async function getPendingWithdrawals(_requestId?: string) {
  return { withdrawals: [] }
}
