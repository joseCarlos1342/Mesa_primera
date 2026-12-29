"use client"

import { InviteOnly, RegistrationNotice } from '@/components/auth/invite-only'
import { useActionState, useContext, useEffect, useRef, useState, type FormEvent } from 'react'
import { registerPlayer } from '../../auth-actions'
import { AvatarSelector } from '@/components/auth/avatar-selector'
import { TurnstileWidget } from '@/components/auth/turnstile-widget'
import Link from 'next/link'
import { registerPlayerSchema } from '@/lib/validations'
import { useFieldErrors } from '@/components/auth/use-field-errors'
import { AuthShell, BetaWelcome } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { AuthAlert, AuthButton, AuthField, pasteNationalPhone, AuthFooter, authTextLink } from '@/components/auth/AuthForm'

export default function PlayerRegisterPage() {
  return useContext(RegistrationNotice) ?? <RegistrationForm />
}

function RegistrationForm() {
  const inviteOnly = useContext(InviteOnly)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [state, formAction, isPending] = useActionState(registerPlayer, null)
  const form = useRef<HTMLFormElement>(null)
  const [selectedAvatar, setSelectedAvatar] = useState('as-oros')

  // Local field errors
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [fullName, setFullName] = useState('')
  const [nickname, setNickname] = useState('')
  const [phone, setPhone] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [adult, setAdult] = useState(false)
  const [terms, setTerms] = useState(false)

  const { serverErrors, clearFieldErrors } = useFieldErrors(state?.fieldErrors)

  // Solo al recibir la respuesta. Editar una casilla no debe saltar a la siguiente.
  useEffect(() => {
    if (isPending || !state?.fieldErrors) return
    form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]:enabled')?.focus()
  }, [isPending, state?.fieldErrors])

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
    <AuthShell
      deal
      wide
      nav={{ href: '/login/player', label: 'Iniciar sesión', quiet: true }}
      steps={{ labels: REGISTER_STEPS, current: 1 }}
      title={
        <>
          Crea tu <span className="italic text-brand-gold-light">cuenta</span>
        </>
      }
      lead={<BetaWelcome>Te enviaremos un código por SMS para verificar tu celular.</BetaWelcome>}
      panelTitle={
        <>
          Tu lugar en <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
    >
      {/* Una respuesta con errores mantiene las casillas tal como las dejó el jugador. */}
      <form
        ref={form}
        action={formAction}
        onSubmit={handleSubmit}
        onReset={event => event.preventDefault()}
        className="space-y-7"
      >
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
          hint="10 dígitos, debe empezar por 3"
        />

        <AvatarSelector onBusy={setPhotoBusy} onSelect={setSelectedAvatar} selectedId={selectedAvatar} />
        {inviteOnly && (
          <AuthField
            label="Código de invitación"
            name="inviteCode"
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={isPending}
            value={inviteCode}
            onChange={event => {
              setInviteCode(event.target.value)
              clearFieldErrors('inviteCode')
            }}
            error={serverErrors.inviteCode}
          />
        )}
        <input type="hidden" name="avatarId" value={selectedAvatar} />

        <div className="space-y-3 text-base text-text-premium">
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" name="adult" required disabled={isPending} checked={adult}
              onChange={event => {
                setAdult(event.target.checked)
                clearFieldErrors('adult')
              }}
              className="size-5 shrink-0 accent-brand-gold"
              aria-invalid={!!serverErrors.adult} aria-describedby={serverErrors.adult ? 'adult-error' : undefined} />
            Confirmo que tengo 18 años o más.
          </label>
          {serverErrors.adult && <p role="alert" id="adult-error" className="text-[#f08a7e]">{serverErrors.adult}</p>}
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" name="terms" required disabled={isPending} checked={terms}
              onChange={event => {
                setTerms(event.target.checked)
                clearFieldErrors('terms')
              }}
              className="size-5 shrink-0 accent-brand-gold"
              aria-invalid={!!serverErrors.terms} aria-describedby={serverErrors.terms ? 'terms-error' : undefined} />
            <span>
              Acepto los <Link href="/terms" target="_blank" rel="noopener" className={authTextLink}>términos de la Beta 1</Link>.
              Las fichas son de prueba y no se pueden cambiar por dinero.
            </span>
          </label>
          {serverErrors.terms && <p role="alert" id="terms-error" className="text-[#f08a7e]">{serverErrors.terms}</p>}
        </div>

        {!isPending && <TurnstileWidget action="register" />}

        {state?.error && <AuthAlert>{state.error}</AuthAlert>}
        <AuthButton type="submit" pending={isPending || photoBusy}>
          {isPending ? 'Registrando…' : 'Reclamar mi lugar'}
        </AuthButton>
      </form>

      <AuthFooter>
        <p>
          ¿Ya tienes cuenta?{' '}
          <Link href="/login/player" className={authTextLink}>
            Entrar ahora
          </Link>
        </p>
      </AuthFooter>
    </AuthShell>
  )
}
