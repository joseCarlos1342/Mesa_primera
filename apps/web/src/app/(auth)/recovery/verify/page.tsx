"use client"

import { useActionState } from 'react'
import { verifyOtp } from '../../auth-actions'
import { AuthShell } from '@/components/auth/AuthShell'
import { RECOVERY_STEPS } from '@/components/auth/AuthStepper'
import { CodeInput } from '@/components/auth/CodeInput'
import { AuthAlert, AuthButton, AuthFooter } from '@/components/auth/AuthForm'
import { OtpResendControl } from '@/components/auth/OtpResendControl'

export default function RecoveryVerifyPage() {
  const [state, formAction, isPending] = useActionState(verifyOtp, null)

  return (
    <AuthShell
      steps={{ labels: RECOVERY_STEPS, current: 2 }}
      title={
        <>
          Confirma tu <span className="italic text-brand-gold-light">identidad</span>
        </>
      }
      lead={
        <p>
          Enviamos un código al celular que ingresaste.
        </p>
      }
      panelTitle={
        <>
          Vuelve a <span className="italic text-brand-gold-light">la mesa</span>
        </>
      }
      panelText="Recupera tu clave con un código SMS y sigue jugando con tu misma cuenta."
    >
      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}

      <form action={formAction} className="space-y-7">
        <input type="hidden" name="flow" value="recovery" />

        <CodeInput name="token" label="Código del SMS" oneTimeCode autoFocus error={state?.fieldErrors?.token} />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Verificando…' : 'Confirmar código'}
        </AuthButton>
      </form>

      <AuthFooter>
        <OtpResendControl flow="recovery" changePhoneHref="/recovery" />
      </AuthFooter>
    </AuthShell>
  )
}
