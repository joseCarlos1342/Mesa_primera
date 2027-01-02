import type { AdminRecoveryIncident } from '@/app/actions/admin-recovery'

type ClosureReference = Pick<AdminRecoveryIncident, 'display_reference' | 'gameReference' | 'gameId'>

export function RecoveryClosureNotice({ incident }: { incident: ClosureReference }) {
  const reference = incident.display_reference ?? incident.gameReference ?? incident.gameId

  return (
    <div className="space-y-1 border-t border-adm-line bg-adm-surface-2 px-4 py-3 text-sm">
      <p className="font-semibold text-adm-warning">Cierre bloqueado</p>
      <p className="text-adm-fg-muted">
        Falta verificar la conciliación financiera. Mantén el caso en revisión y envía a soporte la referencia{' '}
        <code className="select-all break-all font-mono text-adm-fg">{reference}</code>.
      </p>
    </div>
  )
}
