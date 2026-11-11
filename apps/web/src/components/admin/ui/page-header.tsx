import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

type PageHeaderProps = {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  /** Contenido bajo el título: pestañas de subsección, filtros, etc. */
  children?: ReactNode
  className?: string
}

/**
 * Cabecera de página. Las migas y el botón de volver los pinta la barra superior
 * del layout a partir de admin-nav, así que aquí solo hay título y acciones.
 */
export function PageHeader({ title, description, actions, children, className }: PageHeaderProps) {
  return (
    <header className={cn('mb-6 lg:mb-8', className)}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-balance text-adm-fg lg:text-2xl">
            {title}
          </h1>
          {description ? (
            <p className="mt-1.5 max-w-[65ch] text-sm leading-relaxed text-adm-fg-muted">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">{actions}</div> : null}
      </div>
      {children ? <div className="mt-5">{children}</div> : null}
    </header>
  )
}

type SectionHeadingProps = {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  id?: string
  className?: string
}

/** Título de sección fuera de las tarjetas (como "Usage" o "Alerts" en Vercel). */
export function SectionHeading({ title, description, actions, id, className }: SectionHeadingProps) {
  return (
    <div className={cn('mb-3 flex items-end justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 id={id} className="text-[15px] font-semibold text-adm-fg">
          {title}
        </h2>
        {description ? <p className="mt-0.5 text-[13px] text-adm-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}
