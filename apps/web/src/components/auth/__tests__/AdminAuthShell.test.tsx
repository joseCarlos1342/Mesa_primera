import { render, screen } from '@testing-library/react'
import { ShieldCheck } from 'lucide-react'
import { AdminAlert, AdminAuthShell, AdminButton, AdminField, adminInputClass } from '../AdminAuthShell'

describe('AdminAuthShell', () => {
  it('usa los tokens del admin con el tema del dispositivo y sin rastro del mundo player', () => {
    const { container } = render(
      <AdminAuthShell icon={ShieldCheck} title="Admin" description="Acceso del personal">
        <p>contenido</p>
      </AdminAuthShell>,
    )

    expect(screen.getByRole('heading', { level: 1, name: 'Admin' })).toBeInTheDocument()
    expect(screen.getByText('Acceso del personal')).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveTextContent('contenido')
    const html = container.innerHTML
    expect(html).toContain('data-theme="system"')
    expect(html).not.toMatch(/brand-gold|#0a2c20|#8b6b2e|data-card/)
  })

  it('renderiza sin descripción', () => {
    render(
      <AdminAuthShell icon={ShieldCheck} title="Solo título">
        <p>x</p>
      </AdminAuthShell>,
    )
    expect(screen.getByRole('heading', { name: 'Solo título' })).toBeInTheDocument()
  })
})

describe('Admin auth primitives', () => {
  it('AdminField asocia label, error y estado válido', () => {
    const { rerender } = render(<AdminField label="Correo" name="email" error="Correo inválido" />)
    const input = screen.getByLabelText('Correo')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Correo inválido')
    expect(input.className).toContain('border-adm-danger')

    rerender(<AdminField id="mail" label="Correo" name="email" valid className="font-mono" />)
    const valid = screen.getByLabelText('Correo')
    expect(valid).toHaveAttribute('id', 'mail')
    expect(valid.className).toContain('border-adm-success/70')
    expect(valid.className).toContain('font-mono')
    expect(screen.getByTestId('field-valid')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('adminInputClass usa indigo en foco por defecto', () => {
    expect(adminInputClass()).toContain('focus:border-adm-accent')
  })

  it('AdminButton primario, secundario y pendiente', () => {
    const { rerender } = render(<AdminButton>Acceder</AdminButton>)
    const button = screen.getByRole('button', { name: 'Acceder' })
    expect(button).toHaveAttribute('type', 'button')
    expect(button.className).toContain('bg-adm-inverse')

    rerender(
      <AdminButton type="submit" variant="secondary" pending>
        Validando
      </AdminButton>,
    )
    const pending = screen.getByRole('button', { name: 'Validando' })
    expect(pending).toBeDisabled()
    expect(pending).toHaveAttribute('aria-busy', 'true')
    expect(pending.className).toContain('border-adm-line-strong')
  })

  it('AdminAlert distingue error y éxito', () => {
    render(
      <>
        <AdminAlert>Error</AdminAlert>
        <AdminAlert tone="success">Hecho</AdminAlert>
      </>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Error')
    expect(screen.getByRole('status')).toHaveTextContent('Hecho')
  })
})

it('actualiza el fondo con el tema del sistema y restaura ambos colores al salir', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const html = document.documentElement
  const initial = [html.style.backgroundColor, document.body.style.backgroundColor]
  const addEventListener = jest.fn()
  const removeEventListener = jest.fn()
  const matchMedia = jest.fn(() => ({ addEventListener, removeEventListener }))
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia })
  try {
    html.style.backgroundColor = 'red'
    document.body.style.backgroundColor = 'blue'
    const { container, unmount } = render(<AdminAuthShell icon={ShieldCheck} title="Admin">Acceso</AdminAuthShell>)
    expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: dark)')
    const paint = addEventListener.mock.calls[0][1]
    const root = container.firstElementChild as HTMLElement
    root.style.backgroundColor = 'rgb(10, 20, 30)'
    paint()
    expect(html.style.backgroundColor).toBe('rgb(10, 20, 30)')
    expect(document.body.style.backgroundColor).toBe('rgb(10, 20, 30)')
    unmount()
    expect(removeEventListener).toHaveBeenCalledWith('change', paint)
    expect(html.style.backgroundColor).toBe('red')
    expect(document.body.style.backgroundColor).toBe('blue')
  } finally {
    if (original) Object.defineProperty(window, 'matchMedia', original)
    else Reflect.deleteProperty(window, 'matchMedia')
    html.style.backgroundColor = initial[0]
    document.body.style.backgroundColor = initial[1]
  }
})
