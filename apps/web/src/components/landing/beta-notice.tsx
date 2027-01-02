import Link from 'next/link'
import { AuthShell } from '@/components/auth/AuthShell'
import { playerButton, playerTextLink } from '@/components/player/PlayerUI'
import type { BetaClock } from '@/lib/security/beta-campaign'
import { BetaRefresh, RetryBeta } from './beta-refresh'

const notices = {
  registration_closed: {
    title: 'El registro está en pausa',
    text: 'Por ahora no se pueden crear cuentas. Si ya tienes una, puedes iniciar sesión.',
  },
  ended: {
    title: 'La Beta 1 terminó',
    text: 'Cerramos el registro y las partidas nuevas. Las manos que ya empezaron pueden terminar. Las fichas de prueba no tienen valor en dinero.',
  },
  paused: {
    title: 'La Beta 1 está en pausa',
    text: 'Por ahora no se pueden crear cuentas ni empezar partidas. Vuelve a consultar más tarde.',
  },
  upcoming: {
    title: 'La Beta 1 aún no empezó',
    text: 'Cuando abramos las mesas podrás crear una cuenta para jugar con fichas de prueba.',
  },
  unavailable: {
    title: 'No pudimos comprobar el estado de la Beta 1',
    text: 'Inténtalo de nuevo en unos momentos.',
  },
}

type Availability = BetaClock | { phase: 'registration_closed' }

export function betaNotice(clock: Availability) {
  if (clock.phase === 'open' || clock.phase === 'preview') return null
  return notices[clock.phase]
}

export function BetaNotice({ clock }: { readonly clock: Availability }) {
  const notice = betaNotice(clock)
  if (!notice) return null
  const ended = clock.phase === 'ended'
  const registrationClosed = clock.phase === 'registration_closed'
  return (
    <AuthShell
      nav={null}
      title={notice.title}
      panelTitle={ended ? <>Gracias por <em className="text-brand-gold-light">jugar</em></> : 'Primera Riverada'}
      panelText="Primera Riverada los 4 Ases, tu club de cartas en Neiva."
      lead={notice.text}
    >
      {'nextMs' in clock && <BetaRefresh nextMs={clock.nextMs} />}
      <div className="flex flex-col items-start gap-3">
        {ended && <Link href="/rules" className={playerButton.primary}>Consultar las reglas</Link>}
        {!ended && !registrationClosed && <RetryBeta />}
        {(registrationClosed || clock.phase === 'paused' || ended) && (
          <Link href="/login/player" className={registrationClosed ? playerButton.primary : playerTextLink}>
            Iniciar sesión
          </Link>
        )}
      </div>
      <nav aria-label="Información del club" className="mt-5 flex flex-wrap gap-x-6">
        <Link href="/privacy" className={playerTextLink}>Privacidad</Link>
        <Link href="/terms" className={playerTextLink}>Términos</Link>
      </nav>
    </AuthShell>
  )
}
