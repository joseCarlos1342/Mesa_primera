'use client'

import { type ReactNode, useInsertionEffect, useState, useSyncExternalStore } from 'react'

const subscribe = () => () => undefined
const mounted = () => false
const server = () => true

// En una respuesta 404 Next puede reconstruir el documento en el navegador.
// React no ejecuta los scripts que monta en ese caso. Al hidratar, en cambio,
// debemos conservar el HTML inicial incluso después del primer render.
export function DocumentScripts({ children, config }: {
  children: ReactNode
  config: NonNullable<Window['__MESA_PRIMERA_RUNTIME_ENV__']>
}) {
  const hydrating = useSyncExternalStore(subscribe, mounted, server)
  const [hasServerMarkup] = useState(hydrating)
  useInsertionEffect(() => {
    if (!hasServerMarkup) window.__MESA_PRIMERA_RUNTIME_ENV__ = config
  }, [hasServerMarkup, config])

  return hasServerMarkup ? children : null
}
