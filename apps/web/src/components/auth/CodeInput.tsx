'use client'

import { useId, useImperativeHandle, useRef, useState, type Ref, type ClipboardEvent, type FocusEvent, type KeyboardEvent } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { fieldToneClass, toneOf } from './AuthForm'
import { usePinVisibility } from './use-pin-visibility'

export type CodeInputHandle = { focus: (position?: number) => void }

interface CodeInputProps {
  readonly ref?: Ref<CodeInputHandle>
  readonly onComplete?: () => void
  /** Nombre del campo oculto que recibe la server action (`token`, `pin`, `pinConfirm`). */
  readonly name: string
  readonly label: string
  readonly length?: number
  /** Oculta los dígitos (clave). */
  readonly masked?: boolean
  /** Valor controlado; si se omite, el componente guarda su propio estado. */
  readonly value?: string
  readonly onChange?: (value: string) => void
  /** Se dispara cuando el foco sale de todas las casillas. */
  readonly onBlur?: () => void
  readonly error?: string | null
  readonly valid?: boolean
  /** Reserva una línea para el resultado de la confirmación sin mover el botón. */
  readonly successMessage?: string
  readonly hint?: string
  /** Autocompletar del SMS (`one-time-code`) en la primera casilla. */
  readonly oneTimeCode?: boolean
  readonly autoFocus?: boolean
  readonly disabled?: boolean
}

const onlyDigits = (raw: string) => raw.replace(/\D/g, '')

/** Seis casillas grandes para código SMS o clave, con pegado, autocompletar y teclado. */
export function CodeInput({
  ref,
  onComplete,
  name,
  label,
  length = 6,
  masked = false,
  value,
  onChange,
  onBlur,
  error,
  valid = false,
  successMessage,
  hint,
  oneTimeCode = false,
  autoFocus = false,
  disabled = false,
}: CodeInputProps) {
  const id = useId()
  const visibility = usePinVisibility(id, name === 'pinConfirm' ? 'confirmación' : 'clave', disabled)
  const labelId = `${id}-label`
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  // Un espacio conserva la posición al borrar en medio. Solo enviamos los dígitos.
  const [draft, setDraft] = useState('')
  const slots = value === undefined || value === onlyDigits(draft) ? draft : value.slice(0, length)
  const code = onlyDigits(slots)
  const boxes = useRef<Array<HTMLInputElement | null>>([])
  // Valor más reciente para el control de foco (el estado aún no se ha re-renderizado).
  const latest = useRef(slots)
  latest.current = slots
  const tone = toneOf(error, valid)

  function commit(next: string) {
    latest.current = next.trimEnd()
    setDraft(latest.current)
    onChange?.(onlyDigits(latest.current))
  }

  function erase(index: number) {
    commit(slots.slice(0, index) + ' ' + slots.slice(index + 1))
  }

  function focusBox(index: number) {
    const target = boxes.current[Math.min(Math.max(index, 0), length - 1)]
    target?.focus()
    target?.select()
  }

  useImperativeHandle(ref, () => ({
    focus: position => focusBox(position ?? slots.padEnd(length).indexOf(' ')),
  }))

  /** Escribe `digits` desde la casilla `index` (tecla, pegado o autocompletar del SMS). */
  function fillFrom(index: number, digits: string) {
    if (!digits) return
    const start = digits.length >= length ? 0 : Math.min(index, slots.length)
    const written = digits.slice(0, length - start)
    const next = slots.slice(0, start) + written + slots.slice(start + written.length)
    commit(next)
    focusBox(start + written.length)
    if (code.length < length && onlyDigits(next).length === length) onComplete?.()
  }

  function handleChange(index: number, raw: string) {
    // Algunas teclas de borrado en móvil emiten solo el cambio del valor.
    if (raw === '') {
      erase(index)
      return
    }
    const digits = onlyDigits(raw)
    if (!digits) return
    // El cursor puede estar a cualquier lado de la cifra anterior. El pegado usa handlePaste.
    const fresh = digits.length === 2 && slots[index] ? digits.replace(slots[index], '') : digits
    fillFrom(index, fresh)
  }

  function handleKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Backspace') {
      event.preventDefault()
      if (slots[index]?.trim()) {
        erase(index)
      } else if (index > 0) {
        erase(index - 1)
        focusBox(index - 1)
      }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      focusBox(index - 1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      focusBox(index + 1)
    }
  }

  function handlePaste(index: number, event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault()
    fillFrom(index, onlyDigits(event.clipboardData.getData('text')))
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onBlur?.()
  }

  return (
    <div className="space-y-2" onBlur={handleBlur}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p id={labelId} className="text-base font-semibold text-text-premium">
          {label}
        </p>
        {masked && visibility.toggle}
      </div>
      <div
        id={id}
        role="group"
        aria-labelledby={labelId}
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        className="grid grid-cols-6 gap-2 sm:gap-3"
        style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}
      >
        {Array.from({ length }, (_, index) => {
          const digit = slots[index]?.trim() ?? ''
          return (
            <input
              key={index}
              ref={(node) => {
                boxes.current[index] = node
              }}
              type={masked ? visibility.type : 'text'}
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={index === 0 && oneTimeCode ? 'one-time-code' : 'off'}
              // Tab puede salir de la fila. Las casillas posteriores a la
              // primera vacía devolverían el foco a esa misma casilla.
              tabIndex={index <= slots.length ? 0 : -1}
              aria-label={`Dígito ${index + 1} de ${length}`}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoFocus={autoFocus && index === 0}
              disabled={disabled}
              value={digit}
              onChange={(event) => handleChange(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(index, event)}
              onPaste={(event) => handlePaste(index, event)}
              onFocus={(event) => {
                // Al empezar a escribir, no saltar casillas sin rellenar.
                if (index > latest.current.length) focusBox(latest.current.length)
                else event.target.select()
              }}
              className={`h-16 w-full min-w-0 rounded-lg border bg-[#120806] text-center font-mono text-2xl tabular-nums text-text-premium caret-brand-gold outline-none transition-colors duration-200 focus:ring-2 disabled:opacity-60 sm:h-[4.5rem] sm:text-3xl ${
                digit && tone === 'default'
                  ? 'border-[#c5a059] focus:border-brand-gold focus:ring-brand-gold/35'
                  : fieldToneClass(tone)
              }`}
            />
          )
        })}
      </div>
      <input type="hidden" name={name} value={code} />
      {error ? (
        <p id={errorId} role="alert" className="text-base font-semibold text-[#f08a7e]">
          {error}
        </p>
      ) : successMessage ? (
        <p role="status" className="flex min-h-6 items-center gap-2 text-base font-semibold text-text-premium">
          {valid && (
            <>
              <CheckCircle2 aria-hidden="true" className="size-5 text-brand-gold-light" />
              {successMessage}
            </>
          )}
        </p>
      ) : (
        hint && (
          <p id={hintId} className="text-base text-[#bdb7a6]">
            {hint}
          </p>
        )
      )}
    </div>
  )
}
