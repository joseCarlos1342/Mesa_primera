'use server'

// Las versiones antiguas de la interfaz tampoco pueden tramitar pagos en la demo.
export async function processTransaction(_requestId: string, _status: 'completed' | 'failed') {
  return { error: 'Los pagos están deshabilitados en Beta 1.' }
}

export async function getPendingDeposits(_requestId?: string) {
  return { deposits: [] }
}
