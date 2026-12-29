'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { registerPlayerSchema } from '@/lib/validations'
import { AuthField, pasteNationalPhone } from '@/components/auth/AuthForm'
import { useFieldErrors } from '@/components/auth/use-field-errors'

interface RegistrationFormProps {
  formAction: (data: FormData) => void
  isPending: boolean
  initialName?: string
  fieldErrors?: Record<string, string>
  children: ReactNode
}

export function RegistrationForm({
  formAction, isPending, initialName = '', fieldErrors, children,
}: RegistrationFormProps) {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [editedName, setFullName] = useState<string>()
  const fullName = editedName ?? initialName
  const [nickname, setNickname] = useState('')
  const [phone, setPhone] = useState('')

  const { serverErrors, clearFieldErrors } = useFieldErrors(fieldErrors)

  function touch(field: string) {
    setTouched(prev => ({ ...prev, [field]: true }))
  }

  function setError(field: string, msg: string | null) {
    setErrors(prev => {
      if (msg === null) {
        const next = { ...prev }
        delete next[field]
        return next
      }
      return { ...prev, [field]: msg }
    })
  }

  const fields = registerPlayerSchema.shape
  function validateField(field: keyof typeof fields, value: string) {
    touch(field)
    const result = fields[field].safeParse(value.trim())
    setError(field, result.success ? null : result.error.issues[0].message)
    return result.success
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const values = { fullName, nickname, phone }
    for (const field of ['fullName', 'nickname', 'phone'] as const) {
      if (validateField(field, values[field])) continue
      event.preventDefault()
      event.currentTarget.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus()
      return
    }
  }

  function updatePhone(digits: string) {
    setPhone(digits)
    clearFieldErrors('phone')
    if (touched.phone) validateField('phone', digits)
  }

  function displayError(field: string) {
    return serverErrors[field] ?? errors[field]
  }

  function isValid(field: string) {
    return touched[field] && !displayError(field)
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-7">
      <div className="grid grid-cols-1 gap-7 md:grid-cols-2 md:gap-5">
        <AuthField
          label="Nombre real"
          name="fullName"
          type="text"
          autoComplete="name"
          required
          maxLength={80}
          placeholder="Jose Carlos"
          value={fullName}
          disabled={isPending}
          onChange={e => {
            setFullName(e.target.value)
            clearFieldErrors('fullName')
            if (touched.fullName) validateField('fullName', e.target.value)
          }}
          onBlur={e => validateField('fullName', e.target.value)}
          error={displayError('fullName')}
          valid={isValid('fullName')}
          hint="Solo letras, espacios y guiones"
        />

        <AuthField
          label="Apodo"
          labelAside={
            <span
              className={`font-mono text-sm tabular-nums ${nickname.length > 18 ? 'text-brand-gold-light' : 'text-[#8a8478]'}`}
            >
              {nickname.length}/20
            </span>
          }
          name="nickname"
          type="text"
          autoComplete="nickname"
          required
          maxLength={20}
          placeholder="AsDelDestino"
          value={nickname}
          disabled={isPending}
          onChange={e => {
            setNickname(e.target.value)
            clearFieldErrors('nickname')
            if (touched.nickname) validateField('nickname', e.target.value)
          }}
          onBlur={e => validateField('nickname', e.target.value)}
          error={displayError('nickname')}
          valid={isValid('nickname')}
          hint="Letras, números y _ (sin espacios)"
        />
      </div>

      <AuthField
        label="Número de celular"
        name="phone"
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        maxLength={10}
        required
        placeholder="3001234567"
        prefix="+57"
        mono
        value={phone}
        disabled={isPending}
        onChange={e => updatePhone(e.target.value.replace(/\D/g, ''))}
        onPaste={event => pasteNationalPhone(event, updatePhone)}
        onBlur={e => validateField('phone', e.target.value)}
        error={displayError('phone')}
        valid={isValid('phone')}
        hint="10 dígitos, debe empezar por 3. Recibirás un código de verificación."
      />
      {children}
    </form>
  )
}
