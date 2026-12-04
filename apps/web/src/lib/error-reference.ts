/**
 * Código que Next.js asigna a los errores del servidor para encontrarlos en
 * los logs. Nunca se muestra el mensaje del error: en producción puede
 * contener detalles internos.
 */
export function errorReference(error: unknown): string | null {
  if (!(error instanceof Error)) return null
  const digest = (error as Error & { digest?: unknown }).digest
  return typeof digest === 'string' && digest.length > 0 ? digest : null
}
