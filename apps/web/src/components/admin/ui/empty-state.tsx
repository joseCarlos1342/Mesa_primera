import { Inbox } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

type EmptyStateProps = {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  action?: ReactNode
  tone?: 'neutral' | 'danger'
  className?: string
}

export function EmptyState({ title, description, icon, action, tone = 'neutral', className }: EmptyStateProps) {
  return (
    <div role={tone === 'danger' ? 'alert' : undefined} className={cn('flex flex-col items-center px-6 py-12 text-center', className)}>
      <span
        className={cn(
          'mb-4 flex size-10 items-center justify-center rounded-full border [&_svg]:size-5',
          tone === 'danger' ? 'border-adm-danger/30 text-adm-danger' : 'border-adm-line-strong text-adm-fg-muted',
        )}
        aria-hidden
      >
        {icon ?? <Inbox />}
      </span>
      <p className="text-sm font-semibold text-adm-fg">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-adm-fg-muted">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  )
}

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('animate-pulse rounded-md bg-adm-hover', className)} {...props} />
}
