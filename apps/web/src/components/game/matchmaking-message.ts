// Las excepciones de transporte también pueden contener URLs y credenciales.
// Solo reproducimos mensajes públicos, sin interpolar la respuesta del SDK.
const publicMessages = new Set([
  'Capacidad completa. Ya hay cinco mesas abiertas. Únete a una mesa disponible.',
  'Esta mesa ya está abierta. Actualiza el lobby.',
  'Mesa no disponible. Actualiza el lobby.',
  'Mesa no disponible',
  'Acceso denegado a la mesa de Beta 1.',
  'No pudimos confirmar tu acceso a Beta 1. Vuelve al lobby e inténtalo de nuevo.',
  'No pudimos reservar el asiento de Beta 1. Comprueba tu saldo y si ya estás en otra mesa.',
])

export function matchmakingMessage(error: unknown, fallback = 'Revisa tu conexión y vuelve a intentarlo desde las mesas.') {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (publicMessages.has(message)) return message
  if (/^acceso denegado|suspend|sanci/i.test(message)) return 'Acceso denegado. Consulta con soporte si necesitas ayuda.'
  if (/saldo|fondos/i.test(message)) return 'No pudimos confirmar tu saldo. Revisa tu billetera antes de volver.'
  if (/revisión financiera/i.test(message)) return 'La mesa está en revisión. Puedes consultar el caso con soporte.'
  return fallback
}
