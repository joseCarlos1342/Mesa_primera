import { Metadata } from "next";

const description = "Entra a la Beta 1 gratuita de Mesa Primera y practica con fichas de prueba sin valor en dinero. Usa tu celular y tu clave de 6 dígitos.";

export const metadata: Metadata = {
  title: "Iniciar sesión en la Beta 1",
  description,
  alternates: {
    canonical: "https://primerariveradalos4ases.com/login/player",
  },
  keywords: [
    "iniciar sesión primera riverada",
    "login los 4 ases",
    "entrar primera riverada",
    "acceder club de cartas neiva",
    "jugar cartas online login",
  ],
  openGraph: {
    title: "Iniciar Sesión — Primera Riverada los 4 Ases",
    description,
    url: "https://primerariveradalos4ases.com/login/player",
    type: "website",
    locale: "es_CO",
    images: [{ url: "/og-image", width: 1200, height: 630, alt: "Iniciar Sesión — Primera Riverada los 4 Ases" }],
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
      "name": "Iniciar Sesión",
      "item": "https://primerariveradalos4ases.com/login/player",
    },
  ],
};

export default function LoginLayout({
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
      {children}
    </>
  );
}
