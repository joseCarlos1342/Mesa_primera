import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('min-w-0 overflow-hidden rounded-xl border border-adm-line bg-adm-surface', className)}
      {...props}
    />
  )
}

type CardHeaderProps = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
}

export function CardHeader({ title, description, actions, className, ...props }: CardHeaderProps) {
  return (
    <div className={cn('flex items-start justify-between gap-3 px-4 pt-4 lg:px-5 lg:pt-5', className)} {...props}>
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold leading-snug text-adm-fg">{title}</h3>
        {description ? <p className="mt-1 text-[13px] leading-relaxed text-adm-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-4 lg:p-5', className)} {...props} />
}

type CardFooterProps = HTMLAttributes<HTMLDivElement> & { hint?: ReactNode }

/** Pie de tarjeta de ajustes: pista a la izquierda, acciones a la derecha. */
export function CardFooter({ hint, className, children, ...props }: CardFooterProps) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 border-t border-adm-line bg-adm-surface-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between lg:px-5',
        className,
      )}
      {...props}
    >
      {hint ? <p className="text-[13px] text-adm-fg-muted">{hint}</p> : <span aria-hidden />}
      {children ? <div className="flex items-center justify-end gap-2">{children}</div> : null}
    </div>
  )
}
