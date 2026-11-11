import { ChevronDown } from 'lucide-react'
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

const control =
  'w-full min-w-0 rounded-[6px] border border-adm-line-strong bg-adm-surface text-sm text-adm-fg placeholder:text-adm-fg-subtle transition-colors duration-150 hover:border-adm-fg-subtle focus-visible:border-adm-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-adm-accent/25 disabled:cursor-not-allowed disabled:bg-adm-surface-2 disabled:opacity-60 aria-invalid:border-adm-danger'

export const controlClasses = control

type FieldProps = {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
  className?: string
  children: (ids: { id: string; describedBy?: string; invalid: boolean }) => ReactNode
}

/** Etiqueta + control + pista/error con ids enlazados para lectores de pantalla. */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId()
  const messageId = `${id}-msg`
  const message = error ?? hint
  return (
    <div className={cn('min-w-0 space-y-1.5', className)}>
      {label ? (
        <label htmlFor={id} className="block text-[13px] font-medium text-adm-fg">
          {label}
        </label>
      ) : null}
      {children({ id, describedBy: message ? messageId : undefined, invalid: Boolean(error) })}
      {message ? (
        <p id={messageId} className={cn('text-[12px]', error ? 'text-adm-danger' : 'text-adm-fg-muted')}>
          {message}
        </p>
      ) : null}
    </div>
  )
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { leading?: ReactNode }>(
  function Input({ className, leading, ...props }, ref) {
    if (!leading) return <input ref={ref} className={cn(control, 'h-10 px-3', className)} {...props} />
    return (
      <div className="relative min-w-0">
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-adm-fg-subtle [&_svg]:size-4" aria-hidden>
          {leading}
        </span>
        <input ref={ref} className={cn(control, 'h-10 pl-9 pr-3', className)} {...props} />
      </div>
    )
  },
)

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return <textarea ref={ref} className={cn(control, 'min-h-24 px-3 py-2 leading-relaxed', className)} {...props} />
  },
)

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <div className="relative min-w-0">
        <select ref={ref} className={cn(control, 'h-10 appearance-none pl-3 pr-9', className)} {...props}>
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-adm-fg-subtle" aria-hidden />
      </div>
    )
  },
)
