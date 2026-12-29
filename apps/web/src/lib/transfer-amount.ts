export const MIN_TRANSFER_CENTS = 100_000
export const MAX_TRANSFER_CENTS = 50_000_000

// El campo acepta pesos completos. El servidor y la base vuelven a validar en centavos.
export function transferAmountError(cents: number) {
  if (!cents) return null
  if (cents < MIN_TRANSFER_CENTS) return 'Monto mínimo: $1.000'
  if (cents > MAX_TRANSFER_CENTS) return 'Máximo por envío: $500.000'
  if (cents % MIN_TRANSFER_CENTS !== 0) return 'Usa múltiplos de $1.000'
  return null
}
