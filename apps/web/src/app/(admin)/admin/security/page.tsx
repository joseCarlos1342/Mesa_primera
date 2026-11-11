import { getAdminSecuritySnapshot } from '@/app/actions/admin-security'
import { Badge } from '@/components/admin/ui/badge'
import { PageHeader } from '@/components/admin/ui/page-header'
import { AdminSecurityPanel } from './AdminSecurityPanel'

export default async function AdminSecurityPage() {
  const snapshot = await getAdminSecuritySnapshot()

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Seguridad"
        description="Cambio de correo, recuperación de contraseña, rotación de TOTP y revocación de sesiones."
        actions={
          <Badge tone={snapshot.hasTotpFactor ? 'success' : 'warning'} dot>
            {snapshot.hasTotpFactor ? 'TOTP verificado' : 'TOTP pendiente'} · {snapshot.currentAal?.toUpperCase() ?? 'AAL1'}
          </Badge>
        }
      />
      <AdminSecurityPanel snapshot={snapshot} />
    </div>
  )
}
