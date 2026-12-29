'use client'

import { useActionState, useRef, useState, type FormEvent } from 'react'
import { setPlayerPin } from '@/app/(auth)/auth-actions'
import { flattenZodErrors, setPinSchema } from '@/lib/validations'
import { AuthAlert, AuthButton } from './AuthForm'
import { CodeInput, type CodeInputHandle } from './CodeInput'
import { useFieldErrors } from './use-field-errors'

export function PlayerPinForm({ flow }: { flow: 'register' | 'recovery' }) {
  const registering = flow === 'register'
  const [state, action, pending] = useActionState(setPlayerPin, null)
  const { serverErrors, clearFieldErrors } = useFieldErrors(state?.fieldErrors)
  const [pin, setPin] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [checkPin, setCheckPin] = useState(false)
  const [checkConfirm, setCheckConfirm] = useState(false)
  const first = useRef<CodeInputHandle>(null)
  const second = useRef<CodeInputHandle>(null)

  const result = setPinSchema.safeParse({ pin, pinConfirm })
  const errors = result.success ? {} : flattenZodErrors(result.error)
  const pinError = serverErrors.pin || (checkPin ? errors.pin : undefined)
  const compare = pin.length === 6 && pinConfirm.length === 6
  const confirmError = serverErrors.pinConfirm ||
    (compare || (checkConfirm && pinConfirm.length < 6) ? errors.pinConfirm : undefined)
  const matches = result.success && !pinError && !confirmError

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (result.success) return
    event.preventDefault()
    if (errors.pin) {
      setCheckPin(true)
      first.current?.focus()
    } else {
      setCheckConfirm(true)
      // Con ambas filas completas, selecciona la primera diferencia. Si falta
      // una cifra, la propia fila conserva la posición de la casilla vacía.
      const mismatch = compare ? [...pin].findIndex((digit, index) => digit !== pinConfirm[index]) : undefined
      second.current?.focus(mismatch)
    }
  }

  const submit = registering ? 'Guardar mi clave' : 'Guardar clave'
  const saving = registering ? 'Configurando…' : 'Guardando…'
  return (
    <form action={action} onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
      <input type="hidden" name="flow" value={flow} />
      {state?.error && <AuthAlert>{state.error}</AuthAlert>}
      <CodeInput
        ref={first}
        name="pin"
        label={registering ? 'Clave de 6 dígitos' : 'Nueva clave de 6 dígitos'}
        masked
        autoFocus
        disabled={pending}
        value={pin}
        onChange={digits => {
          clearFieldErrors('pin', 'pinConfirm')
          setCheckPin(false)
          setPin(digits)
        }}
        onComplete={() => { if (!pinConfirm) second.current?.focus() }}
        onBlur={() => { if (pin) setCheckPin(true) }}
        error={pinError}
        valid={pin.length === 6 && !pinError}
      />
      <CodeInput
        ref={second}
        name="pinConfirm"
        label={registering ? 'Repite tu clave' : 'Repite tu nueva clave'}
        masked
        disabled={pending}
        value={pinConfirm}
        onChange={digits => {
          clearFieldErrors('pinConfirm')
          setCheckConfirm(false)
          setPinConfirm(digits)
        }}
        onBlur={() => { if (pinConfirm) setCheckConfirm(true) }}
        error={confirmError}
        valid={matches}
        successMessage="Las claves coinciden"
      />
      <AuthButton type="submit" pending={pending}>
        {pending ? saving : submit}
      </AuthButton>
    </form>
  )
}
