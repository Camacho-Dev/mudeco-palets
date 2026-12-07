import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, Inter } from "next/font/google";
import { StoreHeader } from "@/components/store/store-header";
import { StoreFooter } from "@/components/store/store-footer";
import { WhatsappFloating } from "@/components/store/whatsapp-floating";
import { NewUserWelcome } from "@/components/store/new-user-welcome";
import { NetworkStatusBanner } from "@/components/network-status-banner";
import { StoreProviders } from "@/components/store/store-providers";
import { CartProvider } from "@/components/store/cart-context";
import { StoreConfigProvider } from "@/components/store/store-config";
import { getStoreCompany } from "@/lib/store";
import { auth } from "@/lib/auth";
import { siteUrl } from "@/lib/store-info";
import "@/components/store/store.css";

// Revalidación dinámica instantánea de la tienda
export const viewport: Viewport = { themeColor: "#0f0f0f", viewportFit: "cover" };


const storeDisplay = Cormorant_Garamond({
  variable: "--font-store-display",
  subsets: ["latin"],
});

const storeBody = Inter({
  variable: "--font-store-body",
  subsets: ["latin"],
});

const base = siteUrl();

export const metadata: Metadata = {
  metadataBase: new URL(base),
  title: {
    default: "Mudeco Palets — Muebles de madera recuperada",
    template: "%s · Mudeco Palets",
  },
  description:
    "Diseño, creatividad y sostenibilidad. Muebles únicos hechos con madera recuperada en República Dominicana. Catálogo exclusivo y cotizaciones a medida.",
  openGraph: {
    type: "website",
    locale: "es_DO",
    siteName: "Mudeco Palets",
    title: "Mudeco Palets — Muebles de madera recuperada",
    description:
      "Muebles de madera recuperada. Catálogo exclusivo y proyectos a medida.",
    url: base,
    images: [
      {
        url: "/brand/store-hero.jpg",
        width: 1200,
        height: 630,
        alt: "Mudeco Palets",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Mudeco Palets",
    description:
      "Muebles de madera recuperada en República Dominicana.",
    images: ["/brand/store-hero.jpg"],
  },
};

export default async function StoreLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [company, session] = await Promise.all([
    getStoreCompany(),
    auth().catch(() => null),
  ]);
  const orgJsonLd = {
    "@context": "https://schema.org",
    "@type": "FurnitureStore",
    name: company.name,
    description:
      "Taller artesanal de muebles en madera recuperada y diseños a medida en República Dominicana.",
    url: base,
    telephone: company.phone,
    email: company.email,
    priceRange: "RD$",
    address: {
      "@type": "PostalAddress",
      streetAddress: company.address,
      addressLocality: "Santo Domingo Oeste",
      addressCountry: "DO",
    },
    image: `${base}/brand/store-hero.jpg`,
  };

  return (
    <StoreProviders session={session}>
      <StoreConfigProvider config={company.madeToOrder} phone={company.phone}>
      <CartProvider>
        <div
          className={`${storeDisplay.variable} ${storeBody.variable} store-shell flex min-h-dvh flex-col`}
        >
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify(orgJsonLd).replace(/</g, "\\u003c"),
            }}
          />
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[200] focus:rounded-full focus:bg-brand-gold focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-[#0f0d0a] focus:shadow-lg"
          >
            Saltar al contenido principal
          </a>
          <StoreHeader />
          <NetworkStatusBanner />
          <main id="main-content" tabIndex={-1} className="flex-1 outline-none">{children}</main>
          <StoreFooter company={company} />
          <WhatsappFloating phone={company.phone} />
          <NewUserWelcome />
        </div>
      </CartProvider>
      </StoreConfigProvider>
    </StoreProviders>
  );
}
