"use client"

import { useActionState } from 'react'
import { verifyOtp } from '../../../auth-actions'
import { AuthShell } from '@/components/auth/AuthShell'
import { CodeInput } from '@/components/auth/CodeInput'
import { AuthAlert, AuthButton, AuthFooter } from '@/components/auth/AuthForm'
import { OtpResendControl } from '@/components/auth/OtpResendControl'

export default function VerifyPage() {
  const [state, formAction, isPending] = useActionState(verifyOtp, null)

  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">código</span>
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
        <input type="hidden" name="flow" value="login-set-pin" />

        <CodeInput name="token" label="Código del SMS" oneTimeCode autoFocus error={state?.fieldErrors?.token} />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Autenticando…' : 'Confirmar código'}
        </AuthButton>
      </form>

      <AuthFooter>
        <OtpResendControl
          flow="login-set-pin"
          changePhoneHref="/login/player"
        />
      </AuthFooter>
    </AuthShell>
  )
}
