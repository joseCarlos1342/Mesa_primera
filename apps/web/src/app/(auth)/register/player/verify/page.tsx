"use client"

import { useActionState } from 'react'
import { verifyOtp } from '../../../auth-actions'
import { AuthShell } from '@/components/auth/AuthShell'
import { REGISTER_STEPS } from '@/components/auth/AuthStepper'
import { CodeInput } from '@/components/auth/CodeInput'
import { AuthAlert, AuthButton, AuthFooter } from '@/components/auth/AuthForm'
import { OtpResendControl } from '@/components/auth/OtpResendControl'

export default function RegisterVerifyPage() {
  const [state, formAction, isPending] = useActionState(verifyOtp, null)

  return (
    <AuthShell
      steps={{ labels: REGISTER_STEPS, current: 2 }}
      title={
        <>
          Confirma tu <span className="italic text-brand-gold-light">número</span>
        </>
      }
      lead={
        <p>
          Enviamos un código de 6 dígitos al celular que ingresaste.
        </p>
      }
    >
      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}

      <form action={formAction} className="space-y-7">
        <input type="hidden" name="flow" value="register" />

        <CodeInput name="token" label="Código del SMS" oneTimeCode autoFocus error={state?.fieldErrors?.token} />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Verificando…' : 'Confirmar código'}
        </AuthButton>
      </form>

      <AuthFooter>
        <OtpResendControl flow="register" changePhoneHref="/register/player" />
      </AuthFooter>
    </AuthShell>
  )
}
