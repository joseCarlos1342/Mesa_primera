'use client'

import { useActionState, useRef, useState, type FormEvent } from 'react'
import { verifyOtp, type ResendOtpFlow } from '@/app/(auth)/auth-actions'
import { otpTokenSchema } from '@/lib/validations'
import { AuthAlert, AuthButton, AuthFooter } from './AuthForm'
import { CodeInput, type CodeInputHandle } from './CodeInput'
import { OtpResendControl } from './OtpResendControl'
import { useFieldErrors } from './use-field-errors'

interface PlayerOtpFormProps {
  phone: string
  flow: ResendOtpFlow
  changePhoneHref: string
}

export function PlayerOtpForm({ phone, flow, changePhoneHref }: PlayerOtpFormProps) {
  const [response, action, pending] = useActionState(verifyOtp, null)
  // Otro intento puede devolver el mismo texto. Descarta solo la respuesta del código anterior.
  const [previousResponse, setPreviousResponse] = useState<typeof response>(null)
  const state = response === previousResponse ? null : response
  const { serverErrors, clearFieldErrors } = useFieldErrors(state?.fieldErrors)
  const code = useRef<CodeInputHandle>(null)
  const [error, setError] = useState<string>()
  const [challenge, setChallenge] = useState(0)
  const [resending, setResending] = useState(false)

  function clearCodeError() {
    clearFieldErrors('token')
    setError(undefined)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (resending) {
      event.preventDefault()
      return
    }
    const result = otpTokenSchema.safeParse(new FormData(event.currentTarget).get('token'))
    if (result.success) return
    event.preventDefault()
    setError(result.error.issues[0].message)
    code.current?.focus()
  }

  const waiting = flow === 'login' || flow === 'login-set-pin' ? 'Autenticando…' : 'Verificando…'
  const submit = flow === 'device-verify' ? 'Confirmar dispositivo' : 'Confirmar código'

  return (
    <>
      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}
      <form action={action} onSubmit={handleSubmit} className="space-y-7">
        <input type="hidden" name="phone" value={phone} />
        <input type="hidden" name="flow" value={flow} />
        <CodeInput
          key={challenge}
          ref={code}
          name="token"
          label="Código del SMS"
          oneTimeCode
          autoFocus
          disabled={pending || resending}
          error={serverErrors.token ?? error}
          onChange={clearCodeError}
        />
        <AuthButton type="submit" pending={pending} disabled={resending}>
          {pending ? waiting : submit}
        </AuthButton>
      </form>
      <AuthFooter>
        {flow === 'device-verify' && (
          <p className="mb-3">Este dispositivo será recordado por 30 días. No necesitarás verificar nuevamente desde aquí.</p>
        )}
        <OtpResendControl
          phone={phone}
          flow={flow}
          changePhoneHref={changePhoneHref}
          verifying={pending}
          onSendingChange={setResending}
          onResent={() => {
            setPreviousResponse(response)
            setError(undefined)
            setChallenge(previous => previous + 1)
          }}
        />
      </AuthFooter>
    </>
  )
}
