'use client'

import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { AlertCircle, Check, CheckCircle2, Loader2, type LucideIcon } from 'lucide-react'

/* Auth del admin: tokens adm-* de DESIGN-admin.md. Sigue el modo claro/oscuro del
   dispositivo (data-theme="system"). Ningún dorado, paño ni carta del mundo player. */

/** Pinta html/body con el fondo del tema activo para que el rebote del scroll no muestre otro color. */
function useCanvasBackground(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const { documentElement: html, body } = document
    const previous = [html.style.backgroundColor, body.style.backgroundColor] as const
    const paint = () => {
      const color = getComputedStyle(node).backgroundColor
      html.style.backgroundColor = color
      body.style.backgroundColor = color
    }
    paint()
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    media?.addEventListener?.('change', paint)
    return () => {
      media?.removeEventListener?.('change', paint)
      html.style.backgroundColor = previous[0]
      body.style.backgroundColor = previous[1]
    }
  }, [ref])
}

interface AdminAuthShellProps {
  readonly icon: LucideIcon
  readonly title: string
  readonly description?: ReactNode
  readonly children: ReactNode
}

export function AdminAuthShell({ icon: Icon, title, description, children }: AdminAuthShellProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  useCanvasBackground(rootRef)
  return (
    <div ref={rootRef} data-theme="system" className="admin-layout flex min-h-dvh flex-col font-sans">
      <header className="flex h-14 items-center border-b border-adm-line px-4 sm:px-6">
        <p className="flex items-center gap-2 text-[14px] font-semibold text-adm-fg">
          <span aria-hidden className="flex size-6 items-center justify-center rounded-[6px] bg-adm-inverse font-mono text-[11px] text-adm-inverse-fg">4A</span>
          Mesa Primera
          <span className="rounded-full border border-adm-line-strong px-1.5 py-px text-[11px] font-medium text-adm-fg-muted">Admin</span>
        </p>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 py-10 sm:items-center sm:px-6 sm:py-16">
        <div className="w-full max-w-[400px] rounded-xl border border-adm-line bg-adm-surface p-6 sm:p-8">
          <div className="mb-6 flex flex-col items-start gap-4">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-adm-line-strong">
              <Icon className="size-5 text-adm-fg" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-adm-fg">{title}</h1>
              {description && <div className="mt-1.5 text-sm leading-relaxed text-adm-fg-muted">{description}</div>}
            </div>
          </div>
          {children}
        </div>
      </main>
    </div>
  )
}

/* ── Campo ─────────────────────────────────────────────────────────────── */

export function adminInputClass(error?: string | null, valid?: boolean): string {
  const tone = error
    ? 'border-adm-danger focus:border-adm-danger focus:ring-adm-danger/25'
    : valid
      ? 'border-adm-success/70 focus:border-adm-success focus:ring-adm-success/25'
      : 'border-adm-line-strong hover:border-adm-fg-subtle focus:border-adm-accent focus:ring-adm-accent/25'
  return `h-11 w-full min-w-0 rounded-[6px] border bg-adm-surface px-3 text-base text-adm-fg placeholder:text-adm-fg-subtle outline-none transition-colors focus:ring-2 sm:text-sm ${tone}`
}

interface AdminFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string
  readonly error?: string | null
  readonly valid?: boolean
}

export function AdminField({ label, error, valid = false, id, className = '', ...inputProps }: AdminFieldProps) {
  const autoId = useId()
  const inputId = id ?? `admin-field-${autoId}`
  const errorId = `${inputId}-error`
  return (
    <div className="space-y-2">
      <label htmlFor={inputId} className="block text-[13px] font-medium text-adm-fg">
        {label}
      </label>
      <div className="relative">
        <input
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={`${adminInputClass(error, valid)} ${valid ? 'pr-11' : ''} ${className}`}
          {...inputProps}
        />
        {valid && !error && (
          <Check
            data-testid="field-valid"
            className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-adm-success"
            aria-hidden="true"
          />
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-[13px] text-adm-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/* ── Botón ─────────────────────────────────────────────────────────────── */

interface AdminButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: 'primary' | 'secondary'
  readonly pending?: boolean
}

export function AdminButton({
  variant = 'primary',
  pending = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...props
}: AdminButtonProps) {
  const look =
    variant === 'primary'
      ? 'bg-adm-inverse text-adm-inverse-fg hover:bg-adm-inverse/85'
      : 'border border-adm-line-strong bg-adm-surface text-adm-fg hover:bg-adm-hover'
  return (
    <button
      type={type}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-[6px] px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${look} ${className}`}
      {...props}
    >
      {pending && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
      {children}
    </button>
  )
}

/* ── Alertas ───────────────────────────────────────────────────────────── */

export function AdminAlert({ tone = 'error', children }: { readonly tone?: 'error' | 'success'; readonly children: ReactNode }) {
  const isError = tone === 'error'
  const Icon = isError ? AlertCircle : CheckCircle2
  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={`mb-6 flex items-start gap-3 rounded-[6px] border px-3 py-2.5 text-[13px] text-adm-fg ${
        isError ? 'border-adm-danger/30 bg-adm-danger/10' : 'border-adm-success/30 bg-adm-success/10'
      }`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${isError ? 'text-adm-danger' : 'text-adm-success'}`} aria-hidden="true" />
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  )
}

/** Enlace de texto del auth admin. */
export const adminTextLink =
  'rounded-sm font-medium text-adm-accent underline decoration-adm-accent/40 underline-offset-4 transition-colors hover:decoration-adm-accent'
