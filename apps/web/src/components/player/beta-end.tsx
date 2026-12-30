import 'server-only'

import Link from 'next/link'
import { betaCampaignClock } from '@/lib/security/beta-campaign'
import { createClient } from '@/utils/supabase/server'
import { BalancePanel } from './BalancePanel'
import { PageHeader, playerButton } from './PlayerUI'

// Solo lectura con la sesión del jugador. No vuelve a solicitar la bienvenida.
async function readClosingBalance(): Promise<number | null> {
  try {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) return null
    const wallet = await supabase.from('wallets').select('currency,balance_cents')
      .eq('user_id', user.id).maybeSingle()
    const data = wallet.data
    if (wallet.error || data?.currency !== 'DEMO' || !Number.isSafeInteger(data.balance_cents)
      || data.balance_cents < 0) return null
    return data.balance_cents
  } catch {
    return null
  }
}

export async function betaEndPanel() {
  const clock = await betaCampaignClock()
  if (clock.phase !== 'ended') return null
  const balance = await readClosingBalance()
  return (
    <div className="max-w-xl">
      <PageHeader
        title="La Beta 1 terminó"
        lead="Gracias por jugar. Las manos que ya empezaron pueden terminar. Puedes consultar tus partidas y movimientos."
      />
      <BalancePanel
        cents={balance}
        note={balance === null
          ? 'No pudimos confirmar tus fichas. Vuelve a consultar en unos momentos.'
          : 'Las fichas de prueba no tienen valor en dinero.'}
      >
        <Link href="/replays" className={`${playerButton.primary} w-full`}>Ver mis partidas</Link>
        <Link href="/wallet/history" className={`${playerButton.secondary} mt-3 w-full`}>Ver mis movimientos</Link>
      </BalancePanel>
    </div>
  )
}
