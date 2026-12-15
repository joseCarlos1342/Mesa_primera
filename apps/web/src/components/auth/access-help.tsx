'use client'

import { useState } from 'react'
import { authTextLink } from './AuthForm'

const email = 'soporte@primerariveradalos4ases.com'
const subject = 'Mesa Primera · Ayuda de acceso'
const body = 'Hola, necesito ayuda para entrar a Mesa Primera.\r\n\r\n¿Qué intentaba hacer?\r\n\r\n¿Qué ocurrió?'
const draft = `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`

/** Funciona sin sesión ni almacenamiento. El borrador no lee la ruta ni el formulario. */
export function AccessHelp() {
  const [status, setStatus] = useState('')

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(email)
      setStatus('Correo copiado.')
    } catch {
      setStatus('Selecciona y copia la dirección de arriba para escribirnos.')
    }
  }

  return (
    <aside aria-label="Ayuda para entrar" className="mt-6 border-t border-border-brass/50 pt-3 text-base leading-snug text-text-body-warm">
      <a href={draft} className={authTextLink}>Contar un problema por correo</a>
      <p>Se abrirá un borrador. Tú decides cuándo enviarlo. No incluyas tu PIN, códigos de verificación ni datos personales.</p>
      <p className="mt-3 select-all break-all font-semibold text-text-premium">{email}</p>
      <button type="button" className={authTextLink} onClick={copyEmail}>Copiar correo</button>
      {status && <p role="status">{status}</p>}
    </aside>
  )
}
