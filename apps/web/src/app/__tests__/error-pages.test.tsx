import { fireEvent, render, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import NotFound from '../not-found'
import AppError from '../error'
import GlobalError from '../global-error'
import AdminError from '../(admin)/admin/error'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

const serverError = Object.assign(new Error('fallo interno con datos privados'), { digest: 'abc123' })

describe('páginas de error', () => {
  let consoleError: jest.SpyInstance
  beforeEach(() => { consoleError = jest.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => consoleError.mockRestore())

  it.each([
    ['app/error', AppError],
    ['admin/error', AdminError],
  ])('%s muestra un aviso, el código de referencia y permite reintentar', (_name, Component) => {
    const retry = jest.fn()
    render(<Component error={serverError} retry={retry} />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(/abc123/)).toBeInTheDocument()
    // Nunca se muestra el mensaje interno del error.
    expect(screen.queryByText(/datos privados/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /intentar de nuevo/i }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith(serverError)
  })

  it('app/error abre la portada pública en vez de redirigir al panel que falló', () => {
    render(<AppError error={serverError} retry={jest.fn()} />)
    expect(screen.getByRole('link', { name: /volver al inicio/i })).toHaveAttribute('href', '/?portada=1')
  })

  it('admin/error vuelve al panel', () => {
    render(<AdminError error={serverError} retry={jest.fn()} />)
    expect(screen.getByRole('link', { name: /volver al panel/i })).toHaveAttribute('href', '/admin')
  })

  it.each([
    ['un valor que no es Error', 'texto suelto'],
    ['un Error sin digest', new Error('sin código')],
  ])('sin código de referencia con %s', (_caso, value) => {
    render(<AppError error={value} retry={jest.fn()} />)
    expect(screen.queryByText(/Código de referencia/)).not.toBeInTheDocument()
    expect(screen.queryByText(/sin código|texto suelto/)).not.toBeInTheDocument()
  })

  it('global-error define su propio documento en español con el mismo aviso', () => {
    const html = renderToStaticMarkup(<GlobalError error={serverError} retry={jest.fn()} />)
    expect(html).toMatch(/^<html lang="es">/)
    expect(html).toContain('<title>Algo salió mal · Primera Riverada</title>')
    expect(html).toContain('role="alert"')
    expect(html).toContain('abc123')
    expect(html).not.toContain('datos privados')
  })
})

it('el 404 ofrece destinos públicos para volver, iniciar sesión y crear una cuenta', () => {
  render(<NotFound />)
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Página no encontrada')
  expect(screen.getByRole('link', { name: 'Ir al inicio' })).toHaveAttribute('href', '/')
  expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login/player')
  expect(screen.getByRole('link', { name: 'Crear cuenta' })).toHaveAttribute('href', '/register/player')
})
