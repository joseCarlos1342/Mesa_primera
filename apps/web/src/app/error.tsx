'use client'

import { PlayerErrorPanel } from '@/components/errors/PlayerErrorPanel'

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  return <PlayerErrorPanel error={error} retry={retry} />
}
