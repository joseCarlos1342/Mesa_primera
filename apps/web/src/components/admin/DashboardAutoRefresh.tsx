'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

const REFRESH_INTERVAL_MS = 30_000; // 30 seconds

/**
 * Client component that triggers periodic server-component refresh
 * for the admin dashboard. Shows time since last fetch.
 */
export function DashboardAutoRefresh({ fetchedAt }: { fetchedAt: string }) {
  const router = useRouter();
  const [secondsAgo, setSecondsAgo] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    // Update "seconds ago" counter every second
    const tick = setInterval(() => {
      const diff = Math.floor((Date.now() - new Date(fetchedAt).getTime()) / 1000);
      setSecondsAgo(diff);
    }, 1000);

    // Auto-refresh the page at a fixed interval
    intervalRef.current = setInterval(() => {
      router.refresh();
    }, REFRESH_INTERVAL_MS);

    return () => {
      clearInterval(tick);
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchedAt, router]);

  const fresh = secondsAgo < 35;
  const label = secondsAgo < 5 ? 'Actualizado' : `Hace ${secondsAgo} s`;

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12px] text-adm-fg-muted"
      title={`Última carga: ${new Date(fetchedAt).toLocaleTimeString('es-CO')}`}
    >
      <span
        aria-hidden
        className={`inline-block size-1.5 rounded-full ${fresh ? 'bg-adm-success' : 'bg-adm-warning animate-pulse'}`}
      />
      <span className="font-mono tabular-nums">{label}</span>
    </span>
  );
}
