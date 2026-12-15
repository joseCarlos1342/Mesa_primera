"use client"

import { useActionState } from 'react'
import { verifyOtp } from '../../../auth-actions'
import { AuthShell } from '@/components/auth/AuthShell'
import { CodeInput } from '@/components/auth/CodeInput'
import { AuthAlert, AuthButton, AuthFooter } from '@/components/auth/AuthForm'
import { OtpResendControl } from '@/components/auth/OtpResendControl'

export default function DeviceVerifyPage() {
  const [state, formAction, isPending] = useActionState(verifyOtp, null)

  return (
    <AuthShell
      title={
        <>
          Verifica tu <span className="italic text-brand-gold-light">identidad</span>
        </>
      }
      lead={
        <p>
          Detectamos un inicio de sesión desde un dispositivo nuevo. Enviamos un código de seguridad al celular que ingresaste.
        </p>
      }
    >
      {state?.error && <AuthAlert className="mb-6">{state.error}</AuthAlert>}

      <form action={formAction} className="space-y-7">
        <input type="hidden" name="flow" value="device-verify" />

        <CodeInput name="token" label="Código del SMS" oneTimeCode autoFocus error={state?.fieldErrors?.token} />

        <AuthButton type="submit" pending={isPending}>
          {isPending ? 'Verificando…' : 'Confirmar dispositivo'}
        </AuthButton>
      </form>

      <AuthFooter>
        <p className="mb-3">Este dispositivo será recordado por 30 días. No necesitarás verificar nuevamente desde aquí.</p>
        <OtpResendControl flow="device-verify" changePhoneHref="/login/player" />
      </AuthFooter>
    </AuthShell>
  )
}
