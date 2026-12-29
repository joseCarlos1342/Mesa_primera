/** El motor puede estar bajo una ruta. Solo se publican direcciones sin credenciales ni parámetros. */
export function selectGameServerUrl(...candidates: (string | undefined)[]): string {
  for (const candidate of candidates) {
    const value = candidate?.trim()
    if (!value) continue
    try {
      const url = new URL(value)
      if (!['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol) || url.hostname.includes('*')) continue
      if (url.username || url.password || url.search || url.hash) continue
      return value
    } catch {
      // Probar la siguiente dirección configurada sin registrar el valor.
    }
  }
  return ''
}

/** El HTML inicial, la CSP y el cliente de servidor deben resolver el mismo destino. */
export function configuredGameServerUrl(): string {
  return selectGameServerUrl(
    process.env.GAME_SERVER_URL,
    // Next sustituye el acceso literal al compilar. Leer antes el valor disponible al arrancar.
    Reflect.get(process.env, 'NEXT_PUBLIC_GAME_SERVER_URL'),
    process.env.NEXT_PUBLIC_GAME_SERVER_URL,
  )
}
