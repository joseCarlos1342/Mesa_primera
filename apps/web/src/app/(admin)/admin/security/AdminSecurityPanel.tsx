'use client'

import { startTransition, useActionState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/admin/ui/badge'
import { Button } from '@/components/admin/ui/button'
import { Card, CardBody, CardFooter, CardHeader } from '@/components/admin/ui/card'
import { Input } from '@/components/admin/ui/field'
import {
  requestAdminEmailChange,
  requestAdminPasswordReset,
  resetAdminTotpFactor,
  rotateAdminRecoveryCodes,
  revokeOtherAdminSessions,
  signOutAllAdminSessions,
  type AdminSecurityActionState,
  type AdminSecuritySnapshot,
} from '@/app/actions/admin-security'

type Props = {
  snapshot: AdminSecuritySnapshot
}

function ActionNotice({ state }: { state: AdminSecurityActionState | null }) {
  if (!state) {
    return null
  }

  if (state.error) {
    return <p role="alert" className="rounded-[6px] border border-adm-danger/30 bg-adm-danger/10 px-3 py-2.5 text-[13px] text-adm-fg">{state.error}</p>
  }

  if (state.success) {
    return <p role="status" className="rounded-[6px] border border-adm-success/30 bg-adm-success/10 px-3 py-2.5 text-[13px] text-adm-fg">{state.success}</p>
  }

  return null
}

function FieldError({ message }: { message?: string }) {
  if (!message) {
    return null
  }

  return <p className="text-[12px] text-adm-danger">{message}</p>
}

function TotpField({ id, error }: { id: string; error?: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[13px] font-medium text-adm-fg">Código TOTP actual</label>
      <Input
        id={id}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        required
        placeholder="000000"
        className="max-w-48 font-mono tracking-[0.3em]"
      />
      <FieldError message={error} />
    </div>
  )
}

function Fact({ children }: { children: React.ReactNode }) {
  return <div className="rounded-[6px] border border-adm-line bg-adm-surface-2 px-3 py-2.5 text-[13px] text-adm-fg-muted">{children}</div>
}

export function AdminSecurityPanel({ snapshot }: Props) {
  const router = useRouter()
  const [emailState, emailAction, emailPending] = useActionState(requestAdminEmailChange, null)
  const [passwordState, passwordAction, passwordPending] = useActionState(requestAdminPasswordReset, null)
  const [totpState, totpAction, totpPending] = useActionState(resetAdminTotpFactor, null)
  const [recoveryState, recoveryAction, recoveryPending] = useActionState(rotateAdminRecoveryCodes, null)
  const [revokeState, revokeAction, revokePending] = useActionState(revokeOtherAdminSessions, null)
  const [globalState, globalAction, globalPending] = useActionState(signOutAllAdminSessions, null)

  useEffect(() => {
    const redirectTo = totpState?.redirectTo ?? globalState?.redirectTo

    if (!redirectTo) {
      return
    }

    startTransition(() => {
      router.push(redirectTo)
    })
  }, [globalState?.redirectTo, router, totpState?.redirectTo])

  return (
    <div className="space-y-4">
      <Card>
        <form action={emailAction}>
          <CardHeader title="Cambio endurecido de email" description="Se exige un código TOTP válido antes de abrir el flujo de confirmación por correo." />
          <CardBody className="space-y-4">
            <Fact>Correo actual: <span className="font-medium text-adm-fg">{snapshot.email}</span></Fact>
            <div className="space-y-1.5">
              <label htmlFor="security-new-email" className="block text-[13px] font-medium text-adm-fg">Nuevo correo</label>
              <Input id="security-new-email" name="email" type="email" required defaultValue={snapshot.email} className="max-w-md" />
              <FieldError message={emailState?.fieldErrors?.email} />
            </div>
            <TotpField id="security-email-code" error={emailState?.fieldErrors?.code} />
            <ActionNotice state={emailState} />
          </CardBody>
          <CardFooter hint="Recibirás un enlace de confirmación en el correo nuevo.">
            <Button type="submit" variant="primary" loading={emailPending}>
              {emailPending ? 'Validando...' : 'Solicitar cambio'}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <form action={passwordAction}>
          <CardHeader title="Recuperación controlada" description="Envía un enlace seguro al correo administrativo actual para rotar la contraseña sin exponer un cambio directo desde esta pantalla." />
          <CardBody className="space-y-4">
            <input type="hidden" name="email" value={snapshot.email} />
            <Fact>El enlace se enviará a <span className="font-medium text-adm-fg">{snapshot.email}</span></Fact>
            <ActionNotice state={passwordState} />
          </CardBody>
          <CardFooter hint="El enlace caduca y solo sirve una vez.">
            <Button type="submit" variant="primary" loading={passwordPending}>
              {passwordPending ? 'Enviando...' : 'Enviar enlace'}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <form action={totpAction}>
          <CardHeader
            title="Restablecer factor"
            description="El factor actual solo se elimina después de validar el código vigente. Luego se fuerza un nuevo enrolamiento."
            actions={snapshot.hasTotpFactor ? <Badge tone="success" dot>Activo</Badge> : <Badge tone="warning" dot>Pendiente</Badge>}
          />
          <CardBody className="space-y-4">
            <Fact>
              <span className="inline-flex items-center gap-2">
                {snapshot.hasTotpFactor ? <ShieldCheck className="size-4 text-adm-success" /> : <ShieldAlert className="size-4 text-adm-warning" />}
                {snapshot.hasTotpFactor ? 'Factor TOTP activo y verificado.' : 'No hay factor TOTP verificado.'}
              </span>
            </Fact>
            <TotpField id="security-totp-code" error={totpState?.fieldErrors?.code} />
            <ActionNotice state={totpState} />
          </CardBody>
          <CardFooter hint="Tendrás que escanear un QR nuevo con tu app.">
            <Button type="submit" variant="danger" loading={totpPending}>
              {totpPending ? 'Revocando...' : 'Eliminar y volver a configurar'}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <form action={recoveryAction}>
          <CardHeader title="Respaldo de MFA" description="Genera códigos de un solo uso para recuperar el acceso si pierdes la app autenticadora. Rotarlos invalida el lote anterior." />
          <CardBody className="space-y-4">
            <Fact>Códigos activos: <span className="font-mono font-medium text-adm-fg">{snapshot.activeRecoveryCodes}</span></Fact>
            <TotpField id="security-recovery-code" error={recoveryState?.fieldErrors?.code} />
            <ActionNotice state={recoveryState} />
            {recoveryState?.recoveryCodes?.length ? (
              <div className="rounded-[6px] border border-adm-warning/30 bg-adm-warning/5 p-3">
                <p className="text-[13px] font-medium text-adm-fg">Guárdalos fuera del panel</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {recoveryState.recoveryCodes.map((recoveryCode) => (
                    <div key={recoveryCode} className="select-all rounded-[6px] border border-adm-line bg-adm-surface px-3 py-2 font-mono text-[13px] text-adm-fg">
                      {recoveryCode}
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-[12px] text-adm-fg-muted">
                  Cada código sirve una sola vez. Si alguien ve este lote, regénéralo inmediatamente.
                </p>
              </div>
            ) : null}
          </CardBody>
          <CardFooter hint="Los códigos solo se muestran una vez.">
            <Button type="submit" loading={recoveryPending}>
              {recoveryPending ? 'Regenerando...' : 'Regenerar códigos'}
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader title="Cierre remoto" description="Revoca otras sesiones abiertas o fuerza cierre global si sospechas compromiso del dispositivo." />
        <CardBody className="grid gap-3 sm:grid-cols-2">
          <form action={revokeAction} className="space-y-3 rounded-[6px] border border-adm-line p-3">
            <div>
              <h3 className="text-[14px] font-medium text-adm-fg">Otras sesiones</h3>
              <p className="mt-1 text-[13px] text-adm-fg-muted">Mantiene esta sesión activa y cierra el resto.</p>
            </div>
            <Button type="submit" size="sm" loading={revokePending}>
              {revokePending ? 'Cerrando...' : 'Revocar otras'}
            </Button>
            <ActionNotice state={revokeState} />
          </form>
          <form action={globalAction} className="space-y-3 rounded-[6px] border border-adm-danger/30 p-3">
            <div>
              <h3 className="text-[14px] font-medium text-adm-fg">Cierre total</h3>
              <p className="mt-1 text-[13px] text-adm-fg-muted">Revoca todo y devuelve el acceso al login administrativo.</p>
            </div>
            <Button type="submit" size="sm" variant="danger" loading={globalPending}>
              {globalPending ? 'Revocando...' : 'Cerrar todo'}
            </Button>
            <ActionNotice state={globalState} />
          </form>
        </CardBody>
      </Card>
    </div>
  )
}
