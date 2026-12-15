const chips = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 })

export function formatChips(cents: number): string {
  return `${chips.format(cents / 100)} fichas`
}

export function insufficientChips(minimum: number): string {
  return `Necesitas ${formatChips(minimum)} para el pique mínimo. Sal de la mesa para consultar tu recarga en la billetera.`
}
