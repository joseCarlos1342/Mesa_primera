import { BETA_DESCRIPTION } from '@/components/landing/public-content'
import type { Metadata } from 'next'
import { LandingContent } from '@/components/landing/LandingContent'
import { BetaNotice, betaNotice } from '@/components/landing/beta-notice'
import { BetaRefresh } from '@/components/landing/beta-refresh'
import { betaCampaignClock } from '@/lib/security/beta-campaign'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const notice = betaNotice(await betaCampaignClock())
  const title = notice ? notice.title + ' | Primera Riverada los 4 Ases' : 'Primera Riverada los 4 Ases | Club en Neiva'
  const description = notice ? notice.title + '. ' + notice.text : BETA_DESCRIPTION
  return {
    title,
    description,
    alternates: { canonical: 'https://primerariveradalos4ases.com/' },
    openGraph: {
      title,
      description,
      url: 'https://primerariveradalos4ases.com/',
      siteName: 'Primera Riverada los 4 Ases',
      type: 'website',
      locale: 'es_CO',
      images: [{ url: '/og-image', width: 1200, height: 630, alt: 'Primera Riverada los 4 Ases, club de cartas en Neiva' }],
    },
    twitter: {
      card: 'summary_large_image',
      site: '@primerariverada',
      title,
      description,
      images: ['/og-image'],
    },
  }
}

export default async function LandingPage() {
  const clock = await betaCampaignClock()
  if (betaNotice(clock)) return <BetaNotice clock={clock} />
  return <>
    {'nextMs' in clock && <BetaRefresh nextMs={clock.nextMs} />}
    <LandingContent />
  </>
}
