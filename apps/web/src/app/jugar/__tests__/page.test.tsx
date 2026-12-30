import { render, screen } from '@testing-library/react'
import Jugar from '../page'

it('permite pedir acceso por correo sin anunciar que el registro está abierto', () => {
  render(<Jugar />)
  const solicitud = screen.getByRole('link', { name: /pedir acceso por correo/i })
  const url = new URL(solicitud.getAttribute('href')!)
  expect(url.protocol).toBe('mailto:')
  expect(url.pathname).toBe('soporte@primerariveradalos4ases.com')
  expect(url.searchParams.get('subject')).toMatch(/beta/i)
  expect(screen.getByText(/registro aún no está abierto/i)).toBeInTheDocument()
  expect(document.querySelector('a[href*="/register"]')).toBeNull()
})
