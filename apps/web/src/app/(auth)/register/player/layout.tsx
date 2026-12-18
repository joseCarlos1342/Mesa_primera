import { InviteMode } from '@/components/auth/invite-only'
import { getBetaRegistrationMode } from '@/lib/security/beta-registration'
import { Metadata } from "next";

const description = "Crea tu cuenta para la Beta 1 gratuita de Mesa Primera. Verifica tu celular y juega con fichas de prueba sin valor en dinero.";

export const metadata: Metadata = {
  title: "Crear cuenta en la Beta 1",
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
    title: "Crear Cuenta — Primera Riverada los 4 Ases",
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

export default function RegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(breadcrumbJsonLd),
        }}
      />
      <InviteMode enabled={getBetaRegistrationMode() === 'invite_only'}>{children}</InviteMode>
    </>
  );
}
