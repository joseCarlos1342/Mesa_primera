'use client';

import { AlertTriangle } from 'lucide-react';

/**
 * Aviso cuando el dashboard tiene fuentes de datos degradadas.
 * Cada aviso indica una fuente concreta que falló.
 */
export function DashboardWarnings({ warnings = [] }: { warnings?: string[] }) {
  if (!warnings.length) return null;

  return (
    <div role="status" className="rounded-xl border border-adm-warning/30 bg-adm-warning/10 px-4 py-3">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-adm-warning" aria-hidden />
        <span className="text-[13px] font-medium text-adm-fg">
          {warnings.length} fuente{warnings.length > 1 ? 's' : ''} degradada{warnings.length > 1 ? 's' : ''}
        </span>
      </div>
      <ul className="mt-1.5 space-y-0.5 pl-6">
        {warnings.map((w, i) => (
          <li key={i} className="break-words font-mono text-[12px] text-adm-fg-muted">
            {w}
          </li>
        ))}
      </ul>
    </div>
  );
}
