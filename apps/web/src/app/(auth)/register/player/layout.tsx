import { InviteMode } from '@/components/auth/invite-only'
import { BetaNotice, betaNotice } from '@/components/landing/beta-notice'
import { BetaRefresh } from '@/components/landing/beta-refresh'
import { betaCampaignClock } from '@/lib/security/beta-campaign'
import { getBetaRegistrationMode } from '@/lib/security/beta-registration'
import { Metadata } from "next";

export const dynamic = 'force-dynamic'

const description = "Consulta la disponibilidad del registro de la Beta 1 gratuita de Mesa Primera, con fichas de prueba sin valor en dinero.";

export const metadata: Metadata = {
  title: "Registro de la Beta 1",
  description,
  alternates: {
    canonical: "https://primerariveradalos4ases.com/register/player",
  },
  keywords: [
    "registrarse primera riverada",
    "crear cuenta los 4 ases",
    "unirse club de cartas neiva",
    "registro primera riverada",
    "jugar cartas online registro",
  ],
  openGraph: {
    title: "Registro de la Beta 1 — Primera Riverada los 4 Ases",
    description,
    url: "https://primerariveradalos4ases.com/register/player",
    type: "website",
    locale: "es_CO",
    images: [{ url: "/og-image", width: 1200, height: 630, alt: "Crear Cuenta — Primera Riverada los 4 Ases" }],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

const breadcrumbJsonLd = {
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  "itemListElement": [
    {
      "@type": "ListItem",
      "position": 1,
      "name": "Inicio",
      "item": "https://primerariveradalos4ases.com/",
    },
    {
      "@type": "ListItem",
      "position": 2,
      "name": "Crear Cuenta",
      "item": "https://primerariveradalos4ases.com/register/player",
    },
  ],
};

export default async function RegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const clock = await betaCampaignClock()
  const mode = getBetaRegistrationMode()
  const notice = betaNotice(clock) ? <BetaNotice clock={clock} />
    : mode === 'closed' ? <BetaNotice clock={{ phase: 'registration_closed' }} /> : null
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(breadcrumbJsonLd),
        }}
      />
      {clock.phase === 'open' && <BetaRefresh nextMs={clock.nextMs} />}
      <InviteMode enabled={mode === 'invite_only'} notice={notice}>
        {children}
      </InviteMode>
    </>
  );
}
