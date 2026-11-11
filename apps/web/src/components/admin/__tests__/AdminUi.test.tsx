import { fireEvent, render, screen } from '@testing-library/react'
import { Badge, CountBadge, StatusDot } from '../ui/badge'
import { Button, ButtonLink, buttonClasses } from '../ui/button'
import { Card, CardBody, CardFooter, CardHeader } from '../ui/card'
import { AreaChart, Sparkline, toPoints } from '../ui/charts'
import { EmptyState, Skeleton } from '../ui/empty-state'
import { Field, Input, Select, Textarea } from '../ui/field'
import { AttentionRow, Delta, KpiTile, MetricRow } from '../ui/kpi'
import { PageHeader, SectionHeading } from '../ui/page-header'
import { SegmentedTabs } from '../ui/segmented-tabs'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

describe('Button', () => {
  it('renderiza variantes, tamaños y estado de carga', () => {
    const onClick = jest.fn()
    const { rerender } = render(<Button variant="primary" onClick={onClick}>Guardar</Button>)
    const button = screen.getByRole('button', { name: 'Guardar' })
    expect(button).toHaveAttribute('type', 'button')
    expect(button.className).toContain('bg-adm-inverse')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalled()

    rerender(<Button variant="danger" size="sm" loading>Rechazar</Button>)
    const loading = screen.getByRole('button', { name: 'Rechazar' })
    expect(loading).toBeDisabled()
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(loading.className).toContain('h-8')
  })

  it('genera clases por defecto y enlaces con aspecto de botón', () => {
    expect(buttonClasses()).toContain('border-adm-line-strong')
    expect(buttonClasses({ variant: 'ghost', size: 'icon' })).toContain('size-10')
    render(<ButtonLink href="/admin/broadcast" variant="primary" icon={<svg data-testid="icon" />}>Nuevo</ButtonLink>)
    expect(screen.getByRole('link', { name: 'Nuevo' })).toHaveAttribute('href', '/admin/broadcast')
    expect(screen.getByTestId('icon')).toBeInTheDocument()
  })
})

describe('Card', () => {
  it('compone cabecera, cuerpo y pie con pista y acciones', () => {
    render(
      <Card data-testid="card">
        <CardHeader title="Reglas" description="Ajustes de mesa" actions={<button>Editar</button>} />
        <CardBody>Contenido</CardBody>
        <CardFooter hint="Máximo 32 caracteres"><button>Guardar</button></CardFooter>
      </Card>,
    )
    expect(screen.getByRole('heading', { name: 'Reglas' })).toBeInTheDocument()
    expect(screen.getByText('Ajustes de mesa')).toBeInTheDocument()
    expect(screen.getByText('Máximo 32 caracteres')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeInTheDocument()
  })

  it('omite partes opcionales', () => {
    const { container } = render(<><CardHeader title="Solo título" /><CardFooter /></>)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(container.querySelector('[aria-hidden]')).toBeInTheDocument()
  })
})

describe('Badge y estados', () => {
  it('pinta tonos, punto y contador con tope', () => {
    render(
      <>
        <Badge tone="danger" dot>Crítico</Badge>
        <Badge>Neutro</Badge>
        <StatusDot tone="success" label="En línea" pulse />
        <CountBadge count={120} tone="warning" />
        <CountBadge count={3} />
      </>,
    )
    expect(screen.getByText('Crítico').parentElement?.className).toContain('text-adm-danger')
    expect(screen.getByRole('img', { name: 'En línea' })).toBeInTheDocument()
    expect(screen.getByText('99+')).toBeInTheDocument()
    expect(screen.getByText('3').className).toContain('bg-adm-hover')
  })

  it('no muestra contadores en cero', () => {
    const { container } = render(<CountBadge count={0} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('PageHeader y SectionHeading', () => {
  it('muestra título, descripción, acciones y contenido inferior', () => {
    render(
      <>
        <PageHeader title="Depósitos" description="Solicitudes" actions={<button>Exportar</button>}>
          <p>Filtros</p>
        </PageHeader>
        <SectionHeading id="s" title="Colas" description="Media" actions={<button>Ver</button>} />
      </>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Depósitos' })).toBeInTheDocument()
    expect(screen.getByText('Filtros')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Colas' })).toHaveAttribute('id', 's')
  })

  it('renderiza solo el título', () => {
    render(<><PageHeader title="Solo" /><SectionHeading title="Sección" /></>)
    expect(screen.getByRole('heading', { name: 'Solo' })).toBeInTheDocument()
  })
})

describe('EmptyState y Skeleton', () => {
  it('muestra icono por defecto o de peligro, ayuda y acción', () => {
    const { rerender } = render(<EmptyState title="Sin datos" />)
    expect(screen.getByText('Sin datos')).toBeInTheDocument()
    rerender(<EmptyState title="Error" tone="danger" description="Falló" action={<button>Reintentar</button>} icon={<svg />} />)
    expect(screen.getByText('Falló')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('el skeleton queda oculto para lectores de pantalla', () => {
    const { container } = render(<Skeleton className="h-4" />)
    expect(container.firstChild).toHaveAttribute('aria-hidden')
  })
})

describe('Campos', () => {
  it('enlaza etiqueta, pista y error', () => {
    const { rerender } = render(
      <Field label="Monto" hint="En pesos">
        {({ id, describedBy, invalid }) => <Input id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} />}
      </Field>,
    )
    const input = screen.getByLabelText('Monto')
    expect(input).toHaveAccessibleDescription('En pesos')
    rerender(
      <Field label="Monto" error="Obligatorio">
        {({ id, describedBy, invalid }) => <Input id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} />}
      </Field>,
    )
    expect(screen.getByLabelText('Monto')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Obligatorio').className).toContain('text-adm-danger')
  })

  it('renderiza variantes de control', () => {
    render(
      <>
        <Field>{() => <Input aria-label="buscar" leading={<svg />} />}</Field>
        <Textarea aria-label="nota" />
        <Select aria-label="estado"><option>Todos</option></Select>
      </>,
    )
    expect(screen.getByLabelText('buscar').className).toContain('pl-9')
    expect(screen.getByLabelText('nota').tagName).toBe('TEXTAREA')
    expect(screen.getByLabelText('estado').tagName).toBe('SELECT')
  })
})

describe('Gráficas', () => {
  it('calcula puntos para 0, 1 y N valores', () => {
    expect(toPoints([], 100, 10)).toEqual([])
    expect(toPoints([5], 100, 10)).toEqual([{ x: 50, y: 2 }])
    const points = toPoints([0, 10], 100, 10)
    expect(points[0].x).toBe(0)
    expect(points[1]).toEqual({ x: 100, y: 2 })
    expect(toPoints([0, 0], 100, 10)[0].y).toBe(8)
  })

  it('Sparkline maneja vacío, plano, un punto y serie', () => {
    const { container, rerender } = render(<Sparkline values={[]} label="Vacía" />)
    expect(container.querySelector('line')).toBeInTheDocument()
    rerender(<Sparkline values={[4]} label="Uno" tone="danger" />)
    expect(container.querySelector('circle')).toBeInTheDocument()
    rerender(<Sparkline values={[1, 3, 2]} label="Serie" tone="accent" />)
    expect(screen.getByRole('img', { name: 'Serie' })).toBeInTheDocument()
    expect(container.querySelectorAll('path')).toHaveLength(2)
  })

  it('AreaChart muestra estado vacío, un punto y lectura interactiva', () => {
    const { rerender, container } = render(<AreaChart data={[]} label="Rake" />)
    expect(screen.getByText('Sin datos para el periodo')).toBeInTheDocument()

    rerender(<AreaChart data={[{ label: '1 nov', value: 5 }]} label="Rake" format="number" />)
    expect(container.querySelector('circle')).toBeInTheDocument()

    rerender(
      <AreaChart
        data={[{ label: '1 nov', value: 100 }, { label: '2 nov', value: 300 }]}
        label="Rake"
        format="currency"
      />,
    )
    const svg = screen.getByRole('img', { name: /rake: 2 puntos/i })
    svg.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
    // jsdom no implementa PointerEvent: un MouseEvent con el mismo tipo aporta clientX.
    fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientX: 99 }))
    expect(screen.getByText(/2 nov ·/)).toBeInTheDocument()
    fireEvent(svg, new MouseEvent('pointerout', { bubbles: true }))
    fireEvent.pointerLeave(svg)
    expect(screen.queryByText(/2 nov ·/)).not.toBeInTheDocument()
  })
})

describe('KPIs', () => {
  it('Delta refleja subida, bajada, igual y sin base', () => {
    const { rerender } = render(<Delta value={12.4} />)
    expect(screen.getByText(/\+12%/).className).toContain('text-adm-success')
    rerender(<Delta value={-3} />)
    expect(screen.getByText(/-3%/).className).toContain('text-adm-danger')
    rerender(<Delta value={0} />)
    expect(screen.getByText(/0%/).className).toContain('text-adm-fg-subtle')
    rerender(<Delta value={null} />)
    expect(screen.getByText('Sin periodo previo')).toBeInTheDocument()
  })

  it('KpiTile con enlace y serie, o estático', () => {
    const { rerender } = render(<KpiTile label="Rake" value="$ 10" href="/admin/ganancias" delta={10} series={[1, 2]} hint="7 días" />)
    expect(screen.getByRole('link', { name: /rake/i })).toHaveAttribute('href', '/admin/ganancias')
    expect(screen.getByRole('img', { name: 'Tendencia de Rake' })).toBeInTheDocument()
    rerender(<KpiTile label="Mesas" value="3" />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('AttentionRow colorea solo cuando hay pendientes', () => {
    const { rerender } = render(<AttentionRow href="/admin/deposits" icon={<svg />} title="Depósitos" detail="hace 5 min" count={2} tone="danger" />)
    expect(screen.getByText('2').className).toContain('text-adm-danger')
    rerender(<AttentionRow href="/admin/deposits" icon={<svg />} title="Depósitos" count={0} />)
    expect(screen.getByText('Al día')).toBeInTheDocument()
  })

  it('MetricRow aplica tonos', () => {
    render(
      <>
        <MetricRow label="A" value="1" tone="danger" hint="h" />
        <MetricRow label="B" value="2" tone="warning" />
        <MetricRow label="C" value="3" tone="success" />
        <MetricRow label="D" value="4" />
      </>,
    )
    expect(screen.getByText('1').className).toContain('text-adm-danger')
    expect(screen.getByText('2').className).toContain('text-adm-warning')
    expect(screen.getByText('3').className).toContain('text-adm-success')
    expect(screen.getByText('4').className).toContain('text-adm-fg')
  })
})

describe('SegmentedTabs', () => {
  it('marca la pestaña activa y muestra contadores', () => {
    render(
      <SegmentedTabs
        label="Finanzas"
        tabs={[
          { href: '/admin/deposits', label: 'Depósitos', active: true, count: 2 },
          { href: '/admin/withdrawals', label: 'Retiros', active: false },
        ]}
      />,
    )
    expect(screen.getByRole('navigation', { name: 'Finanzas' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /depósitos/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Retiros' })).not.toHaveAttribute('aria-current')
  })
})
