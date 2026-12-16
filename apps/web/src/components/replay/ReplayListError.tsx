'use client'

import { useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { PlayerReplaysResult } from '@/app/actions/replays'
import { AuthAlert } from '@/components/auth/AuthForm'
import { playerButton } from '@/components/player/PlayerUI'

type Props = Pick<Extract<PlayerReplaysResult<never>, { ok: false }>, 'code'> & {
  roomId?: string
}

export function ReplayListError({ code, roomId }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const button = `${playerButton.secondary} mt-4 w-full`

  if (code === 'unavailable') {
    return (
      <AuthAlert>
        <p className="font-semibold">
          {roomId ? 'No pudimos cargar las partidas de esta mesa.' : 'No pudimos cargar tus mesas jugadas.'}
        </p>
        <p className="mt-1">Puede ser un problema temporal. Vuelve a intentarlo con los mismos filtros.</p>
        <button type="button" className={button} disabled={pending}
          onClick={() => startTransition(() => router.refresh())}>
          {pending ? 'Cargando…' : 'Reintentar'}
        </button>
      </AuthAlert>
    )
  }

  const login = code === 'unauthenticated'
  const cleanHref = roomId ? `/replays/mesa/${encodeURIComponent(roomId)}` : '/replays'
  return (
    <AuthAlert>
      <p className="font-semibold">{login ? 'Tu sesión no está activa.' : 'El periodo o las fechas no son válidos.'}</p>
      <p className="mt-1">{login ? 'Inicia sesión para ver tus repeticiones.' : 'Elige un periodo válido para continuar.'}</p>
      <Link href={login ? '/login/player' : cleanHref} className={button}>
        {login ? 'Iniciar sesión' : 'Elegir otras fechas'}
      </Link>
    </AuthAlert>
  )
}
